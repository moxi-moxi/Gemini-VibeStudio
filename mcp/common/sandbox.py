"""沙箱：路径越界、敏感目录/文件名黑名单、编码与行尾保留。"""
import pathlib

BLOCK_PARTS = {".git", "node_modules", ".venv", "venv", "__pycache__"}
BLOCK_NAMES = (".env", "id_rsa", ".pem", ".key", ".p12", "credentials", "secrets",
               ".bridge_secret", "databases.local.json")
SEARCH_SKIP_DIRS = BLOCK_PARTS | {"target", "dist", "build", ".idea", ".vscode"}


def check_blocked(target: pathlib.Path, allow_git_internal: bool = False) -> None:
    parts = {p.lower() for p in target.parts}
    blocked = BLOCK_PARTS - ({".git"} if allow_git_internal else set())
    if blocked & parts:
        raise ValueError(f"已拦截：路径包含受保护目录 (blocked directory in path): {target}")
    name = target.name.lower()
    if any(k in name for k in BLOCK_NAMES):
        raise ValueError(f"已拦截：敏感文件名 (blocked filename): {target.name}")


def is_blocked_for_search(p: pathlib.Path, root: pathlib.Path) -> bool:
    try:
        parts = {x.lower() for x in p.relative_to(root).parts}
    except ValueError:
        return True
    if SEARCH_SKIP_DIRS & parts:
        return True
    return any(k in p.name.lower() for k in BLOCK_NAMES)


def decode_bytes(raw: bytes) -> str:
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("gb18030", errors="replace")


def read_text_keep(path: pathlib.Path):
    """返回 (文本, 原编码, 原换行符)。"""
    raw = path.read_bytes()
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        text = (raw[3:] if bom else raw).decode("utf-8")
        enc = "utf-8-sig" if bom else "utf-8"
    except UnicodeDecodeError:
        text = raw.decode("gb18030", errors="replace")
        enc = "gb18030"
    eol = "\r\n" if "\r\n" in text else "\n"
    return text.replace("\r\n", "\n"), enc, eol


def write_text_keep(path: pathlib.Path, text: str, enc: str = "utf-8", eol: str = "\n") -> None:
    data = text.replace("\r\n", "\n")
    if eol == "\r\n":
        data = data.replace("\n", "\r\n")
    with open(path, "wb") as f:
        f.write(data.encode(enc if enc != "gb18030" else "gb18030", errors="replace"))
