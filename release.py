"""Package a clean source snapshot and an ad-hoc signed app on macOS."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent
SUPPORT = Path.home() / "Library/Application Support/RemoteDesk"
SHARED = ("README.md", "screenshot.png", "config.example.json", "LICENSE")
SOURCES = (
    *SHARED, ".gitignore", "Info.plist", "ConnectionProfile.swift",
    "main.swift", "icon.swift", "index.html", "app.js", "style.css", "preview.js", "preview.mjs",
    "bridge.py", "chat_worker.py", "package.json", "package-lock.json", "build.sh", "verify.sh",
    "test_chat.py", "test_bridge.py", "test_config.swift", "test-ui.mjs", "smoke.py", "release.py",
    "test_release.py",
)
RESOURCES = (
    "app.js", "app.css", "index.html", "bridge.py", "chat_worker.py", "icon.png", "RemoteDesk.icns",
    "addon-fit-LICENSE.txt", "xterm-LICENSE.txt", "diff-LICENSE.txt", "dompurify-LICENSE.txt",
    "dompurify-LICENSE-MPL.txt", "highlight.js-LICENSE.txt", "lucide-LICENSE.txt", "marked-LICENSE.md.txt",
)
APP = Path("RemoteDesk.app/Contents")
EXECUTABLE = str(APP / "MacOS/RemoteDesk")
PRODUCT = {*SHARED, EXECUTABLE, str(APP / "Info.plist"),
           str(APP / "_CodeSignature/CodeResources"), *(str(APP/"Resources"/name) for name in RESOURCES)}

PATTERNS = {
    "本机路径": rb"/(?:Users|Volumes|private/var/folders|home/[^ /]+|scratch/[^ /]+)/",
    "私钥": rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----",
    "访问令牌": rb"(?:sk-(?:ant-|proj-|or-)?|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{24,}",
    "带认证的地址": rb"(?:ssh|https?|ftp)://[^/\s]+@",
    "远程地址": rb"\b[\w.-]+@[\w.-]+\.[a-z]{2,}\b",
    "内网地址": rb"\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2}\b",
    "私有设置": rb"(?i)\b(?:password|api_key|access_token|client_secret)\s*[:=]\s*['\x22][^'\x22]{8,}",
}


def local_terms():
    terms = {str(Path.home()), str(ROOT)}
    if len(Path.home().name) >= 5:
        terms.add(Path.home().name)
    personal = SUPPORT / "release-deny.txt"
    if personal.exists():
        terms.update(line.strip() for line in personal.read_text().splitlines() if line.strip())
    return terms


def validate(name, contents, terms):
    if Path(name).name == "config.example.json":
        if json.loads(contents) != {"sshAlias":"my-server","displayName":"RemoteDesk","defaultDirectory":""}:
            raise ValueError("示例配置必须使用虚构数据")
    if Path(name).name == "screenshot.png":
        if not contents.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("截图格式错误")
        offset = 8
        chunks = []
        while offset + 12 <= len(contents):
            chunk = contents[offset+4:offset+8]
            if chunk not in (b"IHDR",b"IDAT",b"IEND"):
                raise ValueError("截图包含额外元数据，请用离线示例重新生成")
            chunks.append(chunk)
            offset += 12 + int.from_bytes(contents[offset:offset+4],"big")
        if offset != len(contents) or not chunks or chunks[0]!=b"IHDR" or chunks[-1]!=b"IEND" or b"IDAT" not in chunks:
            raise ValueError("截图结构异常")
    # Also check strings escaped by the JS bundler and the native compiler.
    payload = name.encode() + b"\n" + contents
    # Preserve boundaries in binary data instead of joining unrelated byte runs.
    text = payload.decode("utf-8",errors="replace")
    if "\\u" in text:
        text = re.sub(r"\\u([0-9a-fA-F]{4})",lambda m:chr(int(m[1],16)),text)
    normalized = text.casefold()
    for value in terms:
        if (value.casefold() in normalized or value.encode("utf-16-le") in payload
                or value.encode("utf-16-be") in payload):
            raise ValueError("命中本机隐私词，已停止：" + name)
    decoded = normalized.encode("utf-8",errors="replace")
    for label, rule in PATTERNS.items():
        # Only the exact upstream jsdiff license may contain its author's address.
        if (label == "远程地址" and name == str(APP / "Resources/diff-LICENSE.txt")
                and hashlib.sha256(contents).hexdigest() == "eda81a415869e67809f6a9f3fd6056062cb83a462118e07eec5e92b2e0c40ce9"):
            continue
        if re.search(rule,payload,re.I) or re.search(rule,decoded,re.I):
            raise ValueError("检测到" + label + "，已停止：" + name)


def write_zip(target, entries, terms):
    with zipfile.ZipFile(target,"x",compression=zipfile.ZIP_DEFLATED) as archive:
        for name, src in sorted(entries.items()):
            if src.is_symlink() or not src.is_file() or src.resolve() != src:
                raise ValueError("非普通文件：" + name)
            payload = src.read_bytes()
            validate(name, payload, terms)
            info = zipfile.ZipInfo(name, date_time=(1980,1,1,0,0,0))
            info.create_system = 3
            mode = 0o755 if name == EXECUTABLE or name.endswith(".sh") else 0o644
            info.external_attr = (stat.S_IFREG | mode) << 16
            archive.writestr(info,payload,compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(target) as archive:
        if sorted(archive.namelist()) != sorted(entries) or archive.testzip() or archive.comment:
            raise ValueError("归档校验失败")
        for info in archive.infolist():
            if info.extra or info.comment or info.filename.startswith("/") or ".." in Path(info.filename).parts:
                raise ValueError("归档元数据不符合要求")
            validate(info.filename, archive.read(info), terms)


def run(cwd, *args):
    subprocess.run(args, cwd=cwd, check=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path, help="新的输出目录")
    parser.add_argument("--offline", action="store_true", help="只使用 npm 本机缓存")
    parser.add_argument("--require-deny", action="store_true", help="必须存在本机隐私词表")
    args = parser.parse_args()
    if args.require_deny and not (SUPPORT / "release-deny.txt").read_text().strip():
        raise ValueError("本机隐私词表为空")
    dest = args.output.resolve()
    if dest.exists():
        raise FileExistsError("输出目录已存在，请指定新目录")
    terms = local_terms()
    version = plistlib.loads((ROOT / "Info.plist").read_bytes())["CFBundleShortVersionString"]
    if not re.fullmatch(r"\d+(?:\.\d+){1,2}",version):
        raise ValueError("版本无效")
    label = "RemoteDesk-" + version
    arch = os.uname().machine
    with tempfile.TemporaryDirectory(prefix="remote-build-") as tmp:
        working = Path(tmp).resolve()
        source = working / (label + "-source.zip")
        write_zip(source,{label+"/"+n: ROOT/n for n in SOURCES},terms)
        with zipfile.ZipFile(source) as z:
            z.extractall(working)
        clean = working / label
        run(clean,"npm","ci","--no-audit","--no-fund","--ignore-scripts",*(["--offline"] if args.offline else []))
        run(clean,"npm","test")
        run(clean,"bash","build.sh")
        run(clean,"node","preview.mjs")
        validate("preview/index.html", (clean/"preview/index.html").read_bytes(),terms)
        run(clean,"node","test-ui.mjs")
        run(clean,"bash","verify.sh")
        base = clean/"build"
        files = {str(f.relative_to(base)):f for f in (base/APP.parent).rglob("*") if not f.is_dir() or f.is_symlink()}
        files.update({n:clean/n for n in SHARED})
        if set(files) != PRODUCT:
            raise ValueError("应用文件与发布清单不符")
        binary = working/(label+"-macOS-"+arch+".zip")
        write_zip(binary,files,terms)
        check = working / "checked"
        run(working,"/usr/bin/ditto","-x","-k",str(binary),str(check))
        run(check,"codesign","--verify","--strict","RemoteDesk.app")
        sums = "".join(hashlib.sha256(z.read_bytes()).hexdigest()+"  "+z.name+"\n" for z in (source,binary))
        dest.mkdir(mode=0o755)
        for item in (source, binary):
            shutil.copyfile(item, dest/item.name)
        (dest/"SHA256SUMS.txt").write_text(sums)
        print("发布检查通过。源码", len(SOURCES), "项，应用包", len(PRODUCT), "项。")


if __name__ == "__main__":
    main()
