"""Check SSH, metadata, and tmux/PTY lifecycle using a disposable echo program."""
import argparse, base64, json, subprocess, pathlib, re
parser = argparse.ArgumentParser(description="在指定的远程测试主机验证终端，不调用模型。")
parser.add_argument("--ssh-alias", required=True)
alias = parser.parse_args().ssh_alias
if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", alias):
    parser.error("请输入有效的 SSH 别名")
script = pathlib.Path(__file__).with_name("chat_worker.py").read_text() + "\n"
script += pathlib.Path(__file__).with_name("bridge.py").read_text().split('if __name__ == "__main__":')[0]
script += '''
ROOT = Path("/dev/null")
MUX[2] = "remotedesk-test-" + uuid.uuid4().hex[:12]
CLI = "/usr/bin/python3"
real_tmux = tmux
def tmux(*args):
    if args[0]=="new-session":
        i=args.index(CLI)
        args=args[:i]+(CLI,"-c","print('ready-test',flush=True);print(input(),flush=True);input()")+args[i+3:]
    return real_tmux(*args)
try:
    serve()
finally:
    real_tmux("kill-server")
'''
proc = subprocess.Popen(["ssh","-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ForwardX11=no",
                         "-o","ForwardAgent=no","-o","ClearAllForwardings=yes","-o","ConnectTimeout=9",
                         alias,"exec python3 -u -c 'import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))'"],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE)
proc.stdin.write(base64.b64encode(script.encode())+b"\n")
proc.stdin.flush()
def receive():
    while True:
        line=proc.stdout.readline()
        if not line: raise RuntimeError("SSH ended")
        if line.startswith(b"HD1:"): return json.loads(line[4:])
def call(op,**d):
    proc.stdin.write(json.dumps(dict(op=op,id=1,**d)).encode()+b"\n")
    proc.stdin.flush()
    while True:
        m=receive()
        if "error" in m: raise RuntimeError(m["error"])
        if "result" in m: return m["result"]
try:
    if not receive().get("ready"):
        raise RuntimeError("Remote test did not start")
    print("SSH ready",flush=True)
    a=call("new",path="~")
    def wait_for(marker):
        b=b""
        while marker not in b:
            m=receive()
            if "ended" in m: raise RuntimeError("tmux ended")
            b+=base64.b64decode(m.get("tty",""))
    wait_for(b"ready-test")
    call("input",key=a["key"],text="echo-test\r")
    wait_for(b"echo-test")
    call("detach")
    assert any(s["id"]==a["sid"] and s["live"] for s in call("list")["sessions"])
    b=call("attach",sid=a["sid"])
    wait_for(b"echo-test")
    assert a["key"]!=b["key"]
    print("pty + detach + reattach OK")
finally:
    proc.stdin.close()
    proc.wait(timeout=5)
