"""RemoteDesk side: stateless history reads and a PTY attached to a private tmux socket."""
import base64
import fcntl
import json
import os
from pathlib import Path

if "launch_chat" not in globals():
    from chat_worker import launch_chat, active_chats, channel, token_counts, CATALOG, model_list, pack
import pty
import re
import select
import shutil
import socket
import struct
import subprocess
import sys
import termios
import time
import uuid

HOME = Path.home()
ROOT = Path(os.getenv("CLAUDE_CONFIG_DIR") or HOME / ".claude") / "projects"
NODE = socket.gethostname().split(".")[0]
CLI = shutil.which("claude")
MUX = ["tmux", "-L", "remotedesk", "-f", "/dev/null"]
SID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
PAGE = 384 * 1024
index = {}
active = None


def emit(**event):
    print("HD1:" + json.dumps(event, ensure_ascii=True, separators=(",", ":")), flush=True)


def usage_limits(data):
    limits = data.get("rate_limits") or {}
    result = {}
    for key in ("five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"):
        entry = limits.get(key)
        if not isinstance(entry,dict):
            continue
        percent = entry.get("utilization")
        if type(percent) not in (int,float) or not 0 <= percent <= 100:
            continue
        reset = entry.get("resets_at")
        result[key] = dict(used=percent, reset=reset if isinstance(reset,(str,int,float)) else "")
    return result


class Capabilities:
    """Read CLI metadata without a user message, alongside the live PTY and chat."""
    def __init__(self, request_id):
        self.id = request_id
        self.deadline = time.monotonic()+18
        self.buf = b""
        self.result = {}
        self.p = subprocess.Popen([CLI, "-p", "--no-session-persistence", "--input-format",
            "stream-json", "--output-format", "stream-json", "--verbose", "--permission-mode",
            "manual","--permission-prompt-tool","stdio"], cwd=HOME, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            for key, request in (("init",dict(subtype="initialize", hooks={})),
                                 ("usage",dict(subtype="get_usage"))):
                self.p.stdin.write(pack(dict(type="control_request", request_id=key,request=request)))
            self.p.stdin.close()
        except OSError:
            self.close()
            raise

    def read(self):
        chunk = os.read(self.p.stdout.fileno(),65536)
        self.buf += chunk
        if not chunk or len(self.buf) > 4000000:
            return True
        while b"\n" in self.buf:
            line,self.buf = self.buf.split(b"\n",1)
            try:
                response = json.loads(line).get("response",{})
                if response.get("subtype") != "success":
                    continue
                data = response.get("response") or {}
                if response.get("request_id") == "init":
                    choices = model_list(data.get("models",[]))
                    if "" in choices:
                        CATALOG.clear()
                        CATALOG.update(choices)
                        self.result["models"] = list(choices.values())
                elif response.get("request_id") == "usage":
                    self.result["limits"] = usage_limits(data)
            except (TypeError,ValueError,AttributeError):
                continue
        return False

    def close(self):
        self.p.stdout.close()
        if self.p.poll() is None:
            self.p.terminate()
            try:
                self.p.wait(timeout=.3)
            except subprocess.TimeoutExpired:
                self.p.kill()
                self.p.wait()

# Read a bounded slice of the transcript.
def records(path, until=None, size=PAGE):
    # Use only complete lines. Move the boundary to a newline for older pages.
    with path.open("rb") as fp:
        stat = os.fstat(fp.fileno())
        end = min(stat.st_size, until) if until is not None else stat.st_size
        start = max(0, end - size)
        fp.seek(max(0, start - 1))
        if start and fp.read(1) != b"\n":
            fp.readline(end - start)
        cursor = fp.tell()
        items = []
        for raw in fp.read(end - cursor).split(b"\n")[:-1]:
            if not raw:
                continue
            try:
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    items.append(obj)
            except (ValueError, UnicodeError):
                continue
        # A single very large tool record can exceed the page size.
        return items, cursor if cursor < end else start, str(stat.st_ino)


def visible(row):
    role = row.get("type")
    if role not in ("user", "assistant") or any(row.get(k) for k in
            ("isMeta", "isSidechain", "isCompactSummary", "isVisibleInTranscriptOnly")):
        return ""
    msg = row.get("message") or {}
    if not isinstance(msg, dict) or msg.get("role") != role:
        return ""
    text = msg.get("content")
    if isinstance(text, list):
        text = "\n".join(b.get("text", "") for b in text
                         if isinstance(b, dict) and b.get("type") == "text")
    if not isinstance(text, str) or text.startswith(("<local-command", "<command-", "<system-reminder", "<task-notification")):
        return ""
    return text.strip()


def tmux(*args):
    return subprocess.run(MUX + list(args), stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, timeout=5)


def running():
    proc = tmux("list-sessions", "-F", "#{session_name}\t#{session_created}\t#{session_path}")
    sessions = {}
    for line in proc.stdout.splitlines():
        fields = line.split("\t", 2)
        if len(fields) == 3 and fields[0].startswith("hd-") and SID.fullmatch(fields[0][3:]):
            sessions[fields[0][3:]] = (int(fields[1]), fields[2])
    return sessions


def valid_file(f):
    return (not f.is_symlink() and not f.parent.is_symlink() and f.is_file()
            and f.stat().st_uid == os.getuid() and f.resolve().parent.parent == ROOT.resolve())


def scan():
    live = running()
    found = {}
    skipped = 0
    for f in ROOT.glob("*/*.jsonl"):
        if not SID.fullmatch(f.stem):
            continue
        try:
            if not valid_file(f):
                continue
            st = f.stat()
            head = records(f, 65536, 65536)[0]
            if not any(x.get("cwd") for x in head):
                head = records(f, PAGE)[0]
            tail = records(f, size=16384)[0] if st.st_size > 65536 else []
            cwd = next((x["cwd"] for x in head + tail if str(x.get("cwd")).startswith("/")), "")
            first = next((visible(x) for x in head if x.get("type") == "user" and visible(x)), "")
            title = next((x["customTitle"] for x in reversed(head + tail)
                          if isinstance(x.get("customTitle"), str) and x.get("customTitle")), first)
            title = " ".join(title.split())[:86] or "Claude Code · " + f.stem[:6]
            if not cwd:
                skipped += 1
                continue
            if f.stem in found and found[f.stem][1]["time"] >= st.st_mtime:
                continue
            found[f.stem] = (f, dict(id=f.stem, cwd=cwd, title=title, time=st.st_mtime,
                                     live=f.stem in live, saved=True))
        except (OSError, ValueError, TypeError):
            skipped += 1
    for sid, (stamp, cwd) in live.items():
        if sid not in found:
            found[sid] = (None, dict(id=sid, cwd=cwd, title="新会话 · " + sid[:6],
                                     time=stamp, live=True, saved=False))
    for sid, job in active_chats().items():
        if sid not in found:
            found[sid] = (None, dict(id=sid, cwd=job["cwd"], title=job["title"],
                                     time=job["time"], saved=False))
        found[sid][1].update(live=True, turn=job["turn"], status=job["status"], model=job["model"])
        found[sid][1].update({k: job[k] for k in ("mode","effort","metrics") if k in job})
    index.clear()
    index.update(found)
    return dict(node=NODE, home=str(HOME.resolve()), cli=bool(CLI), skipped=skipped,
                sessions=sorted([i for _, i in found.values()], key=lambda i: -i["time"]))


def history(sid, end, token):
    f = index[sid][0]
    if f is None:
        return dict(items=[], cursor=0, token="")
    if not valid_file(f):
        raise ValueError("记录路径变更，请刷新列表")
    if end is not None and (type(end) != int or end < 0 or end > f.stat().st_size):
        raise ValueError("记录长度已变化，请重新打开")
    items, cursor, metrics = [], end, {}
    for _ in range(16):
        rows, cursor, inode = records(f, cursor)
        if token and token != inode:
            raise ValueError("记录已替换，请重新打开")
        token = inode
        page = []
        latest = {}
        for row in rows:
            if row.get("sessionId", sid) != sid:
                continue
            t = visible(row)
            if row.get("type") == "assistant" and not (row.get("isMeta") or row.get("isSidechain")):
                if end is None and not metrics:
                    msg = row.get("message") or {}
                    counts = token_counts(msg.get("usage"))
                    if "input" in counts and sum(counts.values()):
                        latest = dict(actual=msg.get("model",""), context=sum(counts.values()))
                parts = (row.get("message") or {}).get("content", [])
                for part in parts if isinstance(parts,list) else []:
                    if not isinstance(part,dict) or part.get("type") != "tool_use":
                        continue
                    tool, args = part.get("name"), part.get("input") or {}
                    if tool in ("Edit", "Write") and isinstance(args,dict):
                        fields = {k: v[:40000] for k,v in args.items() if isinstance(v,str)
                                  and k in ("file_path","old_string","new_string","content")}
                        page.append(dict(role="tool", tool=tool, args=fields))
            if t:
                page.append(dict(role=row["type"], text=t, stamp=row.get("timestamp"), id=row.get("uuid")))
        metrics = metrics or latest
        items = page + items
        if not cursor or len(items) >= 12 or sum(len(x.get("text","")) for x in items) > 80000:
            break
    return dict(items=items, cursor=cursor, token=inode, metrics=metrics)


def directory(raw):
    path = Path(raw).expanduser()
    if not path.is_absolute() or any(ord(c) < 32 for c in raw):
        raise ValueError("请输入 远程主机上的绝对路径")
    path = path.resolve(strict=True)
    if not path.is_dir() or not os.access(path, os.X_OK):
        raise ValueError("无法进入该目录")
    return str(path)


def browse(raw):
    root = Path(directory(raw))
    with os.scandir(root) as entries:
        names = sorted([e.name for e in entries if not e.name.startswith(".")
                        and e.is_dir(follow_symlinks=False)], key=str.casefold)
    return dict(path=str(root), parent=str(root.parent), names=names[:500], more=len(names)>500)


def resize(fd, data):
    cols = max(24, min(int(data.get("cols", 90)), 500))
    rows = max(4, min(int(data.get("rows", 24)), 200))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def detach():
    global active
    if active:
        fd, pid, _, _ = active
        active = None
        os.close(fd)
        try:
            os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            pass


def attach(data):
    global active
    mode = data["op"]
    sid = str(uuid.uuid4()) if mode == "new" else data["sid"]
    if not SID.fullmatch(sid) or (mode != "new" and sid not in index):
        raise ValueError("请刷新后再选择会话")
    live = running()
    if sid in active_chats():
        raise ValueError("当前对话正在回复，请结束本轮后再打开终端")
    if mode == "attach" and sid not in live:
        raise ValueError("本节点上没有这个运行中的会话，请刷新列表")
    if sid not in live:
        if not CLI:
            raise ValueError("远端未找到 Claude Code")
        if mode == "resume" and (not index[sid][0] or not valid_file(index[sid][0])):
            raise ValueError("原始记录不可用，未启动")
        path = directory(data["path"] if mode == "new" else index[sid][1]["cwd"])
        name = "hd-" + sid
        flag = "--session-id" if mode == "new" else "--resume"
        # Multiple argv elements run the CLI directly. Never send commands into a shell.
        result = tmux("new-session", "-d", "-s", name, "-c", path,
                      "-x", "100", "-y", "28", "-e", "COLORTERM=truecolor",
                      CLI, flag, sid, ";", "set-option", "-t", name, "status", "off",
                      ";", "set-option", "-t", name, "prefix", "None",
                      ";", "set-option", "-t", name, "mouse", "off")
        if result.returncode:
            raise ValueError("tmux 启动失败，请刷新检查，勿重复提交")
    detach()
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        try:
            os.execvp("tmux", MUX + ["attach-session", "-t", "hd-" + sid])
        except OSError:
            os._exit(1)
    resize(fd, data)
    key = uuid.uuid4().hex
    active = (fd, pid, sid, key)
    return dict(sid=sid, key=key)


def request(d):
    op = d["op"]
    if op in ("state","decision","stop"):
        if not SID.fullmatch(d["sid"]):
            raise ValueError("会话标识无效")
        return channel(d["sid"], d)
    if op == "chat":
        if not CLI:
            raise ValueError("远端未找到 Claude Code")
        sid = d.get("sid") or str(uuid.uuid4())
        resume = bool(d.get("sid"))
        if not SID.fullmatch(sid) or (resume and sid not in index):
            raise ValueError("请先刷新会话")
        if sid in running():
            raise ValueError("此会话仍在终端运行，请先在终端中退出 Claude Code")
        if resume and (not index[sid][0] or not valid_file(index[sid][0])):
            raise ValueError("未找到历史记录，请刷新会话")
        path = directory(index[sid][1]["cwd"] if resume else d["path"])
        if path != directory(d["path"]):
            raise ValueError("目录已变化，请重新选择")
        return launch_chat(CLI, path, sid, d["text"], d["model"], resume, d["turn"],
                           d.get("effort",""), d.get("mode","manual"), d.get("grants",[]))
    if op == "list":
        return scan()
    if op == "history":
        return history(d["sid"], d.get("cursor"), d.get("token"))
    if op == "revision":
        sid = d["sid"]
        if not index.get(sid, (None,))[0]:
            scan()
        f = index.get(sid, (None,))[0]
        if not f or not valid_file(f):
            return {}
        st = f.stat()
        return dict(rev=str((st.st_ino, st.st_mtime_ns, st.st_size)))
    if op == "browse":
        return browse(d["path"])
    if op in ("new", "resume", "attach"):
        return attach(d)
    if op == "detach":
        detach()
        return {}
    if not active or active[3] != d.get("key"):
        raise ValueError("终端已断开")
    if op == "resize":
        resize(active[0], d)
    elif op == "input":
        payload = d["text"].encode("utf-8")
        if len(payload) > 65536:
            raise ValueError("输入太长，请分段粘贴")
        while payload:
            payload = payload[os.write(active[0], payload):]
    else:
        raise ValueError("未知操作")
    return {}


def serve():
    buffer = b""
    probe = None
    emit(ready=NODE)
    try:
        while True:
            while True:
                try:
                    if os.waitpid(-1, os.WNOHANG)[0] <= 0:
                        break
                except ChildProcessError:
                    break
            fds = [0] + ([active[0]] if active else [])
            if probe:
                fds.append(probe.p.stdout)
            readable = select.select(fds, [], [], .5 if probe else None)[0]
            if probe and (time.monotonic() > probe.deadline or
                          (probe.p.stdout in readable and probe.read())):
                probe.close()
                emit(id=probe.id, result=probe.result)
                probe = None
            if active and active[0] in readable:
                try:
                    chunk = os.read(active[0], 32768)
                except OSError:
                    chunk = b""
                if chunk:
                    emit(key=active[3], tty=base64.b64encode(chunk).decode())
                else:
                    emit(ended=active[3])
                    detach()
            if 0 in readable:
                data = os.read(0, 65536)
                if not data:
                    return
                buffer += data
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    req = json.loads(line)
                    try:
                        if req.get("op") == "capabilities":
                            if not CLI or probe:
                                raise ValueError("暂时无法刷新模型和用量")
                            probe = Capabilities(req["id"])
                        else:
                            emit(id=req["id"], result=request(req))
                    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
                        message = str(exc) if isinstance(exc, ValueError) else "远程操作失败，请检查目录或刷新会话"
                        emit(id=req["id"], error=message)
    finally:
        if probe:
            probe.close()
        detach()


if __name__ == "__main__":
    serve()
