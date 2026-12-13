"""审计日志与输出头尾智能截断。"""
import datetime
import re
import threading
import tempfile
import time

from paths import LOG_DIR

_lock = threading.Lock()
AUDIT_FILE = LOG_DIR / "audit.log"
_SECRET_RE = re.compile(r"(?i)(password|passwd|pwd|token|secret|api[_-]?key)\s*[=:]\s*\S+")


def audit(tool: str, detail: str) -> None:
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    clean = _SECRET_RE.sub(r"\1=***", detail.replace("\r", " ").replace("\n", " "))[:500]
    try:
        with _lock, open(AUDIT_FILE, "a", encoding="utf-8") as f:
            f.write(f"[{ts}] {tool} | {clean}\n")
    except OSError:
        pass


def smart_truncate(text: str, head: int = 4000, tail: int = 11500, save_full: bool = True) -> str:
    """超长输出保留头部与尾部（构建/测试报错通常在末尾），完整内容落盘。"""
    if len(text) <= head + tail:
        return text
    note = ""
    if save_full:
        try:
            d = LOG_DIR / "full_outputs"
            d.mkdir(parents=True, exist_ok=True)
            now = time.time()
            for old in d.glob("out_*.log"):
                if now - old.stat().st_mtime > 3600:
                    old.unlink(missing_ok=True)
            p = d / f"out_{int(now * 1000)}.log"
            p.write_text(text, encoding="utf-8")
            note = f" 完整输出已保存: {p}"
        except OSError:
            pass
    omitted = len(text) - head - tail
    return f"{text[:head]}\n\n... [中间省略 {omitted} 字符。{note}] ...\n\n{text[-tail:]}"
