"""A per-turn process on the login node. Only the CLI persists the transcript."""
import json
import os
import re
import select
import signal
import socket
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

MODELS = {"", "claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5",
          "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"}
EFFORTS = ("low", "medium", "high", "xhigh", "max")
MODES = ("manual", "acceptEdits", "auto", "plan", "dontAsk")
CATALOG = {}
CHAT_DIR = Path(tempfile.gettempdir()) / ("remotedesk-" + str(os.getuid()))


def model_list(items):
    result = {}
    for m in items:
        if not isinstance(m, dict):
            continue
        name = m.get("value", "")
        if not isinstance(name, str) or not re.fullmatch(r"default|opus|sonnet|haiku|fable|claude-[a-z0-9.-]+", name):
            continue
        key = "" if name == "default" else name
        label = str(m.get("displayName") or name)[:60]
        if not key:
            default = str(m.get("description", "")).split("·")[0].strip()
            label = "默认 · " + default if re.fullmatch(r"[A-Za-z]+ \d+(\.\d+)?", default) else "默认模型"
        levels = m.get("supportedEffortLevels") or []
        result[key] = dict(id=key, name=label, efforts=[e for e in EFFORTS if e in levels],
                           auto=m.get("supportsAutoMode") is True)
    return result


def file_rule(cwd, tool, name):
    # The CLI interprets rule content as a glob. Only offer literal project files.
    if tool not in ("Edit", "Write", "Read") or not isinstance(name, str) or not name:
        return None
    path = Path(cwd) / name
    if (not re.fullmatch(r"/[\w./-]{1,800}", str(path)) or
            any(part.startswith(".") for part in path.parts) or
            str(path).lower().endswith((".pem", ".key", ".env", ".p12", ".pfx"))):
        return None
    try:
        rel = path.relative_to(cwd)
        if not rel.parts or path.resolve(strict=True) != path or not path.is_file():
            return None
    except (OSError, RuntimeError, ValueError):
        return None
    return dict(tool="Read" if tool == "Read" else "Edit", path=str(path))


def public_domain(host):
    # Literal host only. Never turn an arbitrary URL or a wildcard into a CLI rule.
    return (isinstance(host, str) and len(host) <= 253 and
            re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host)
            and not host.endswith((".local", ".localhost", ".internal")))


def web_rule(tool, args):
    if tool == "WebSearch" and isinstance(args.get("query"), str) and args["query"].strip():
        return {"tool": tool}
    if tool == "WebFetch":
        url = args.get("url")
        if not isinstance(url, str) or re.search(r"[\s\\\x00-\x1f\x7f]", url):
            return None
        try:
            parts = urlsplit(url)
            if (parts.scheme in ("https", "http") and parts.netloc.isascii()
                    and public_domain(parts.hostname) and parts.netloc.lower() == parts.hostname):
                return {"tool": tool, "domain": parts.hostname}
        except ValueError:
            return None
    return None


def approval_rule(cwd, mode, tool, args):
    if mode in ("manual", "acceptEdits", "plan"):
        web = web_rule(tool, args)
        if web:
            return web
    return file_rule(cwd, tool, args.get("file_path")) if mode == "manual" else None


def web_flag(rule):
    if rule == {"tool":"WebSearch"}:
        return "WebSearch"
    if (isinstance(rule, dict) and set(rule) == {"tool","domain"} and
            rule["tool"] == "WebFetch" and public_domain(rule["domain"])):
        return "WebFetch(domain:" + rule["domain"] + ")"
    return None


def turn_options(cwd, model, effort, mode, grants, resume=True):
    if not isinstance(model, str) or model not in MODELS and model not in CATALOG:
        raise ValueError("模型不可用，请刷新模型列表")
    info = CATALOG.get(model)
    if effort != "" and (effort not in EFFORTS or info and effort not in info["efforts"]):
        raise ValueError("这个模型不支持所选思考强度")
    if mode not in MODES or (mode == "auto" and info and not info["auto"]):
        raise ValueError("这个模型不支持所选权限模式")
    if not isinstance(grants, list) or len(grants) > 96:
        raise ValueError("会话授权无效")
    args = ["--permission-mode",mode]
    if model:
        args += ["--model",model]
    if effort:
        args += ["--effort",effort]
    files = 0
    for rule in grants:
        flag = web_flag(rule)
        if flag:
            if mode not in ("manual", "acceptEdits", "plan"):
                raise ValueError("该模式不支持网络授权")
            args += ["--allowedTools", flag]
            continue
        files += 1
        if (not resume or mode != "manual" or files > 32 or not isinstance(rule,dict)
                or file_rule(cwd,rule.get("tool"),rule.get("path")) != rule):
            raise ValueError("文件路径已变化，请在权限菜单清除授权后重试")
        args += ["--allowedTools",rule["tool"]+"(/"+rule["path"]+")"]
    return args


def token_counts(usage):
    if not isinstance(usage, dict):
        return {}
    return {name:usage[key] for key,name in (("input_tokens","input"),("output_tokens","output"),
            ("cache_creation_input_tokens","write"),("cache_read_input_tokens","read"))
            if type(usage.get(key)) is int and usage[key] >= 0}


def chat_dir():
    CHAT_DIR.mkdir(mode=0o700, exist_ok=True)
    meta = CHAT_DIR.lstat()
    if CHAT_DIR.is_symlink() or meta.st_uid != os.getuid() or meta.st_mode & 0o077:
        raise ValueError("节点临时目录权限不安全，已停止")
    return CHAT_DIR


def pack(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def read_packet(conn, limit):
    with conn.makefile("rb") as fp:
        line = fp.readline(limit + 1)
    if not line or len(line) > limit:
        raise ValueError("会话状态读取失败，请刷新")
    return json.loads(line)


def channel(sid, data):
    with socket.socket(socket.AF_UNIX) as peer:
        peer.settimeout(2)
        peer.connect(str(chat_dir()/sid))
        peer.sendall(pack(data))
        response = read_packet(peer, 8_000_000)
        if "failure" in response:
            raise ValueError(response["failure"])
        return response


def active_chats():
    result = {}
    for f in chat_dir().iterdir():
        if re.fullmatch(r"[0-9a-f-]{36}", f.name) and f.is_socket():
            try:
                s = channel(f.name, {"op": "summary"})
                if s["status"] in ("busy", "approval"):
                    result[f.name] = s
            except (OSError, ValueError, KeyError):
                continue
    return result


def launch_chat(binary, cwd, sid, text, model, resume, turn, effort="", mode="manual", grants=None):
    if not isinstance(text, str) or not text.strip() or len(text.encode()) > 100000:
        raise ValueError("请检查模型或消息长度（上限 100 KB）")
    flags = turn_options(cwd, model, effort, mode, grants or [], resume)
    if not re.fullmatch(r"[0-9a-f-]{36}", sid) or not re.fullmatch(r"[0-9a-f-]{36}", turn):
        raise ValueError("会话标识无效")
    addr = chat_dir()/sid
    if addr.is_socket():
        try:
            prior = channel(sid, {"op": "summary"})
        except ConnectionRefusedError:
            addr.unlink(missing_ok=True)
        else:
            if prior["turn"] == turn:
                return prior
            if prior["status"] in ("busy", "approval"):
                raise ValueError("这个会话正在运行，请刷新查看")
            channel(sid, {"op": "release", "turn": prior["turn"]})
            for _ in range(25):
                if not addr.exists():
                    break
                time.sleep(.02)
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(str(addr))
        server.listen(6)
        job = Turn(sid, turn, text, cwd, model, effort, mode)
        pid = os.fork()
        if pid:
            return job.summary()
        try:
            os.setsid()
            with open(os.devnull, "r+b") as null:
                for fd in (0, 1, 2):
                    os.dup2(null.fileno(), fd)
            os.umask(0o077)
            job.serve(server, binary, resume, flags)
        finally:
            addr.unlink(missing_ok=True)
            os._exit(0)


class Turn:
    def __init__(self, sid, turn, text, cwd, model, effort="", mode="manual"):
        self.sid, self.turn, self.text, self.cwd = sid, turn, text, cwd
        self.model = model
        self.effort, self.mode = effort, mode
        self.metrics = {}
        self.status = "busy"
        self.started = time.time()
        self.pending = {}
        self.events = []
        self.partial = ""
        self.answer = ""
        self.error = ""
        self.rev = 1
        self.process = None
        self.running = True
        self.initialized = False
        self.finished = None

    def summary(self):
        return dict(sid=self.sid, turn=self.turn, cwd=self.cwd, time=self.started,
                    title=self.text.strip()[:70], status=self.status, model=self.model,
                    effort=self.effort, mode=self.mode, metrics=self.metrics)

    def report_mode(self, mode):
        if mode == "default":
            mode = "manual"
        if mode in MODES:
            self.mode = mode

    def send(self, data):
        self.process.stdin.write(pack(data))
        self.process.stdin.flush()

    def respond(self, request_id, result):
        self.send({"type":"control_response", "response":{"subtype":"success",
                   "request_id":request_id, "response":result}})

    def finish(self, status, error=""):
        if self.finished is not None:
            return
        self.finished = time.monotonic()
        self.status, self.error = status, error[:1200]
        self.pending.clear()
        self.rev += 1

    def handle(self, m):
        if self.finished is not None:
            return
        kind = m.get("type")
        if kind == "control_response" and m.get("response",{}).get("request_id") == "init":
            if self.initialized:
                return
            if m["response"].get("subtype") != "success":
                return self.finish("error", "Claude Code 初始化失败，请检查版本与登录")
            self.initialized = True
            self.report_mode((m["response"].get("response") or {}).get("current_permission_mode"))
            self.send({"type":"user", "session_id":self.sid, "parent_tool_use_id":None,
                       "message":{"role":"user","content":self.text}})
        elif kind == "control_request":
            request, rid = m["request"], m["request_id"]
            if request.get("subtype") != "can_use_tool":
                self.send({"type":"control_response","response":{"subtype":"error",
                    "request_id":rid,"error":"Unsupported request"}})
                return
            args = request.get("input",{})
            if not isinstance(args,dict) or len(pack(args)) > 120000:
                self.respond(rid, {"behavior":"deny","message":"操作过大，无法完整显示，请分段提交。"})
                return
            tool = request.get("tool_name","")
            suppressed = request.get("suppress_always_allow_rule") or request.get("suppressAlwaysAllowRule")
            scope = None if suppressed else approval_rule(self.cwd, self.mode, tool, args)
            self.pending[rid] = dict(id=rid, tool=tool, args=args, scope=scope, scoped=True)
            self.status = "approval"
        elif kind == "control_cancel_request":
            self.pending.pop(m.get("request_id"), None)
            self.status = "approval" if self.pending else "busy"
        elif kind == "system" and m.get("subtype") == "init":
            self.model = m.get("model", self.model)
            self.report_mode(m.get("permissionMode"))
        elif kind == "system" and m.get("subtype") == "status" and "permissionMode" in m:
            self.report_mode(m["permissionMode"])
        elif kind == "stream_event" and not m.get("parent_tool_use_id"):
            delta = m.get("event",{}).get("delta",{})
            if delta.get("type") != "text_delta":
                return
            self.partial += delta.get("text","")
        elif kind == "assistant" and not m.get("parent_tool_use_id"):
            msg = m.get("message", {})
            counts = token_counts(msg.get("usage"))
            if "input" in counts:
                self.metrics.update(context=sum(counts.values()), actual=msg.get("model") or self.model)
            for part in m.get("message",{}).get("content",[]):
                if part.get("type") == "text":
                    self.answer += part["text"] + "\n\n"
                    self.partial = ""
                elif part.get("type") == "tool_use":
                    self.events.append({"tool":part.get("name"), "id":part.get("id")})
        elif kind == "result":
            counts = token_counts(m.get("usage"))
            if counts:
                self.metrics["turn"] = counts
            actual = self.metrics.get("actual") or self.model
            model_usage = m.get("modelUsage") or {}
            limit = (model_usage.get(actual) or {}).get("contextWindow")
            if type(limit) is int and limit > 0:
                self.metrics["limit"] = limit
            if m.get("is_error") or m.get("subtype") != "success":
                self.finish("error",str(m.get("result") or "运行未完成，请查看终端"))
            else:
                if not self.answer.strip():
                    self.answer = str(m.get("result") or self.partial)
                self.partial = ""
                self.finish("done")
        else:
            return
        self.rev += 1

    def action(self, data):
        op = data.get("op")
        if op == "summary":
            return self.summary()
        if data.get("turn") != self.turn:
            return {"failure":"会话已切换，操作未执行"}
        if op == "release" and self.finished is not None:
            self.running = False
            return {}
        approved = None
        if op == "decision":
            rid = data.get("request")
            item = self.pending.get(rid)
            if not item or type(data.get("allow")) is not bool:
                return {"failure":"该审批请求已过期"}
            result = {"behavior":"deny","message":"用户拒绝了本次请求"}
            if data["allow"]:
                result = {"behavior":"allow","updatedInput":item["args"]}
                if data.get("remember") is True:
                    approved = approval_rule(self.cwd, self.mode, item["tool"], item["args"])
                    if not approved or item["scope"] != approved:
                        return {"failure":"当前操作不支持会话授权"}
                    rule = dict(toolName=approved["tool"])
                    if "path" in approved:
                        rule["ruleContent"] = "/" + approved["path"]
                    elif "domain" in approved:
                        rule["ruleContent"] = "domain:" + approved["domain"]
                    result["updatedPermissions"] = [dict(type="addRules",behavior="allow",
                        destination="session",rules=[rule])]
            self.respond(rid,result)
            del self.pending[rid]
            # Parallel searches may already be awaiting decisions before the CLI installs the rule.
            if approved and web_flag(approved):
                for other, queued in list(self.pending.items()):
                    if queued["scope"] == approved:
                        self.respond(other, {"behavior":"allow","updatedInput":queued["args"]})
                        del self.pending[other]
            self.status = "approval" if self.pending else "busy"
            self.rev += 1
        elif op == "stop" and self.finished is None:
            self.finish("stopped")
            self.end_process()
        elif op != "state":
            return {"failure":"操作已结束，请刷新"}
        if data.get("rev") == self.rev:
            return {"unchanged":True}
        first = next(iter(self.pending.values()), None)
        if first and web_flag(first["scope"]):
            first = dict(first, matching=sum(i["scope"] == first["scope"] for i in self.pending.values()))
        return dict(self.summary(), rev=self.rev, prompt=self.text, approved=approved,
                    answer=(self.answer+self.partial).strip(), error=self.error,
                    events=self.events[-40:], approval=first)

    def end_process(self):
        if self.process is None or self.process.poll() is not None:
            return
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(self.process.pid, sig)
                self.process.wait(timeout=1)
                break
            except ProcessLookupError:
                break
            except subprocess.TimeoutExpired:
                continue

    def serve(self, server, binary, resume, flags):
        cmd = [binary, "-p", "--verbose", "--output-format","stream-json",
               "--input-format","stream-json","--include-partial-messages",
               "--permission-prompt-tool","stdio",
               "--resume" if resume else "--session-id", self.sid, *flags]
        try:
            self.process = subprocess.Popen(cmd, cwd=self.cwd, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
            self.send({"type":"control_request","request_id":"init","request":{"subtype":"initialize","hooks":{}}})
        except OSError:
            self.finish("error","无法启动 Claude Code，请检查远程安装")
        buf = b""
        try:
            while self.running:
                watch = [server]
                if self.finished is not None:
                    if time.monotonic()-self.finished > 90:
                        break
                    self.end_process()
                else:
                    if time.time()-self.started > (7200 if self.initialized else 50):
                        self.finish("error","本轮超时，未重发")
                        continue
                    watch.append(self.process.stdout)
                ready = select.select(watch,[],[],.5)[0]
                if server in ready:
                    conn,_ = server.accept()
                    with conn:
                        try:
                            conn.settimeout(1)
                            conn.sendall(pack(self.action(read_packet(conn,4096))))
                        except (ValueError,OSError):
                            pass
                if self.finished is None and self.process.stdout in ready:
                    chunk = os.read(self.process.stdout.fileno(),65536)
                    if not chunk:
                        self.finish("error","Claude Code 在返回结果前退出。可在终端中核对登录和权限。")
                        continue
                    buf += chunk
                    while b"\n" in buf:
                        raw,buf=buf.split(b"\n",1)
                        try:
                            self.handle(json.loads(raw))
                        except (ValueError,KeyError,TypeError,AttributeError,OSError):
                            self.finish("error","无法读取 Claude Code 输出，本轮已停止")
                if self.finished is not None and self.process and self.process.stdin and not self.process.stdin.closed:
                    try:
                        self.process.stdin.close()
                        self.process.wait(timeout=.8)
                    except (OSError,subprocess.TimeoutExpired):
                        pass
        finally:
            self.end_process()
