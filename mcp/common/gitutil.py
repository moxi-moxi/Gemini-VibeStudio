"""Git 辅助：在指定目录运行 git 并返回文本。"""
import pathlib
import re
import shutil
import subprocess

from sandbox import decode_bytes


def git_exe():
    return shutil.which("git")


def run_git(root: pathlib.Path, args: list, timeout: int = 30, include_stderr: bool = True) -> str:
    exe = git_exe()
    if not exe:
        return ""
    try:
        r = subprocess.run([exe, *args], cwd=str(root), capture_output=True, timeout=timeout,
                           stdin=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = decode_bytes(r.stdout or b"")
        if include_stderr:
            out += decode_bytes(r.stderr or b"")
        return out.strip()
    except Exception as e:  # noqa
        return f"[git error: {e}]"


def create_stash_snapshot(root: pathlib.Path, message: str = "vibe-checkpoint") -> str:
    """仅读取 stdout 提取合法 Git 快照 SHA，避免 Windows CRLF warning 污染结果。"""
    raw = run_git(root, ["stash", "create", message or "vibe-checkpoint"], include_stderr=False)
    first_line = raw.splitlines()[0].strip() if raw else ""
    if re.fullmatch(r"[0-9a-fA-F]{40,64}", first_line):
        return first_line
    return ""


def is_repo(root: pathlib.Path) -> bool:
    return (root / ".git").exists()
