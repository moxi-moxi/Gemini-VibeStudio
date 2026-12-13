"""core-coder：多工作区代码读写/搜索/大纲/批量读/编辑/交接单/技能/剪贴板与压缩包。"""
import ast
import datetime
import difflib
import fnmatch
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "common"))

from mcp.server.fastmcp import FastMCP  # noqa: E402
from mcp.types import ToolAnnotations  # noqa: E402

import workspace as W  # noqa: E402
from audit import audit, smart_truncate  # noqa: E402
from gitutil import is_repo, run_git  # noqa: E402
from hooks import run_post_edit_check  # noqa: E402
from paths import RUNTIME_DIR, SKILLS_DIR, STATE_DIR, STUDIO_ROOT, load_json, studio_config  # noqa: E402
from sandbox import (SEARCH_SKIP_DIRS, decode_bytes, is_blocked_for_search,  # noqa: E402
                     read_text_keep, write_text_keep)
import policy as P  # noqa: E402

mcp = FastMCP(
    "core-coder",
    instructions="新对话首轮务必先调用 get_project_context 获取工作区上下文与工程纪律。",
)
RO = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WR = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)
SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def _maxout() -> int:
    return int(P.policy().get("max_output_chars", 16000))


def _cap(text: str) -> str:
    p = P.policy()
    return smart_truncate(text, int(p.get("head_chars", 4000)), int(p.get("tail_chars", 11500)))


def _err(e: Exception) -> str:
    return f"错误: {e}"


def _root_of(workspace: str = ""):
    m = W.mounted_paths()
    alias = workspace or W.primary_alias()
    if alias not in m:
        raise ValueError(f"工作区 '{alias}' 未挂载（已挂载: {', '.join(m) or '无'}）")
    return alias, m[alias]


def _rel(p: pathlib.Path) -> str:
    a = W.alias_of_path(p)
    if not a:
        return str(p)
    root = W.mounted_paths()[a]
    r = p.relative_to(root).as_posix() if p != root else "."
    return f"@{a}/{r}"


# ============================ 工作区与上下文 ============================

@mcp.tool(annotations=RO)
def get_project_context(workspace: str = "", tree_depth: int = 2, include_docs: bool = False) -> str:
    """获取当前已挂载工作区、目录骨架、Git 状态与项目文档/交接单索引（需要查看具体规约或交接单全文时再调用 read_files 或传 include_docs=True）。"""
    try:
        info = W.list_all()
        lines = [f"审批模式: {P.mode()}", "已挂载工作区:"]
        for r in info["workspaces"]:
            if r["mounted"]:
                lines.append(f"  {'*' if r['primary'] else ' '} @{r['alias']} -> {r['path']}")
        lines.append("未挂载(可用 manage_workspaces 挂载): " + ", ".join(
            r["alias"] for r in info["workspaces"] if not r["mounted"]))
        lines.append("预设组: " + ", ".join(f"{k}={v}" for k, v in info["presets"].items()))
        alias, root = _root_of(workspace)
        lines.append(f"\n== 主要查看: @{alias} ({root}) ==")
        lines.append("目录骨架:")
        lines.extend(_tree(root, max(1, min(tree_depth, 4)), limit=25))
        if is_repo(root):
            lines.append("\nGit 分支: " + run_git(root, ["rev-parse", "--abbrev-ref", "HEAD"]))
            st = run_git(root, ["status", "--short"])
            lines.append("Git 变更:\n" + (st[:1500] if st else "(干净)"))
            lines.append("最近提交:\n" + run_git(root, ["log", "--oneline", "-5"]))
        if include_docs:
            rules = W.collect_project_rules(root)
            for name, txt in rules.items():
                lines.append(f"\n--- {name} ---\n{txt}")
            if not rules:
                lines.append("\n(项目根目录无 AGENTS.md/CLAUDE.md/GEMINI.md/.agent-handoff)")
        else:
            docs_meta = W.list_project_docs_meta(root)
            if docs_meta:
                lines.append("\n项目文档与交接文件索引（按需调用 core-coder.read_files 读取）:")
                for d in docs_meta:
                    title_hint = f" — {d['title']}" if d["title"] else ""
                    lines.append(f"- {d['path']} ({d['lines']} 行, {d['chars']} 字符){title_hint}")
            else:
                lines.append("\n(项目根目录无 AGENTS.md/CLAUDE.md/GEMINI.md/.agent-handoff)")
        return _cap("\n".join(lines))
    except Exception as e:
        return _err(e)


def _tree(root: pathlib.Path, depth: int, prefix: str = "", level: int = 1, limit: int = 40) -> list:
    out = []
    try:
        items = sorted(root.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))
    except OSError:
        return out
    shown = 0
    for it in items:
        if it.name.lower() in SEARCH_SKIP_DIRS or it.name.startswith("."):
            continue
        shown += 1
        if shown > limit:
            out.append(f"{prefix}... (更多省略)")
            break
        if it.is_dir():
            out.append(f"{prefix}{it.name}/")
            if level < depth:
                out.extend(_tree(it, depth, prefix + "  ", level + 1, limit))
        else:
            out.append(f"{prefix}{it.name}")
    return out


@mcp.tool(annotations=SAFE)
def manage_workspaces(action: str = "list", workspaces: list[str] | None = None, preset: str = "",
                      alias: str = "", path: str = "") -> str:
    """多工作区管理。action: list | mount | unmount | switch_primary | apply_preset | register。
    mount/unmount 用 workspaces 列表；switch_primary 用 alias；apply_preset 用 preset；register 用 alias+path。"""
    try:
        if action == "list":
            return json.dumps(W.list_all(), ensure_ascii=False, indent=2)
        if action == "mount":
            r = W.mount(workspaces or ([alias] if alias else []), set_primary=alias if alias in (workspaces or []) else "")
        elif action == "unmount":
            r = W.unmount(workspaces or ([alias] if alias else []))
        elif action == "switch_primary":
            r = W.switch_primary(alias)
        elif action == "apply_preset":
            r = W.apply_preset(preset)
        elif action == "register":
            r = W.register(alias, path)
        else:
            return "action 必须是 list/mount/unmount/switch_primary/apply_preset/register"
        audit("manage_workspaces", f"{action} {workspaces or alias or preset}")
        return json.dumps(r, ensure_ascii=False)
    except Exception as e:
        return _err(e)


# ============================ 浏览/搜索/读取 ============================

@mcp.tool(annotations=RO)
def list_dir(path: str = ".", workspace: str = "") -> str:
    """列出目录。path 支持 @别名/相对路径。"""
    try:
        d = W.resolve_target(path, workspace)
        if not d.is_dir():
            return f"不是目录: {d}"
        items = sorted(d.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))
        return _cap("\n".join(f"{i.name}/" if i.is_dir() else f"{i.name}  ({i.stat().st_size}B)" for i in items))
    except Exception as e:
        return _err(e)


@mcp.tool(annotations=RO)
def find_files(pattern: str = "*", path: str = ".", workspace: str = "", max_results: int = 100) -> str:
    """按文件名通配符查找文件。"""
    try:
        base = W.resolve_target(path, workspace)
        alias = W.alias_of_path(base)
        root = W.mounted_paths()[alias]
        hits = []
        for r, dirs, files in os.walk(base):
            dirs[:] = sorted(d for d in dirs if d.lower() not in SEARCH_SKIP_DIRS)
            for n in sorted(files):
                if fnmatch.fnmatch(n.lower(), pattern.lower()):
                    p = pathlib.Path(r) / n
                    if is_blocked_for_search(p, root):
                        continue
                    hits.append(_rel(p))
                    if len(hits) >= max_results:
                        return "\n".join(hits) + f"\n... 已截断于 {max_results} 条"
        return "\n".join(hits) if hits else "无匹配文件"
    except Exception as e:
        return _err(e)


def _rg_exe():
    for c in (RUNTIME_DIR / "rg.exe",):
        if c.is_file():
            return str(c)
    return shutil.which("rg")


@mcp.tool(annotations=RO)
def grep_search(pattern: str, path: str = ".", workspace: str = "", glob: str = "*",
                context_lines: int = 0, files_only: bool = False, ignore_case: bool = False,
                all_mounted: bool = False, max_results: int = 60) -> str:
    """正则/文本搜索。all_mounted=True 时跨所有已挂载工作区联合搜索。优先使用 rg，无则回退 Python。"""
    try:
        flags = re.IGNORECASE if ignore_case else 0
        regex = re.compile(pattern, flags)
    except re.error as e:
        return f"无效正则: {e}"
    try:
        targets = []
        if all_mounted:
            targets = [(a, r) for a, r in W.mounted_paths().items()]
        else:
            base = W.resolve_target(path, workspace)
            a = W.alias_of_path(base)
            targets = [(a, base)]
        hits, files_seen = [], set()
        for alias, base in targets:
            root = W.mounted_paths()[alias]
            walker = [base] if base.is_file() else None
            iterator = ([(str(base.parent), [], [base.name])] if base.is_file()
                        else os.walk(base))
            for r, dirs, files in iterator:
                dirs[:] = sorted(d for d in dirs if d.lower() not in SEARCH_SKIP_DIRS)
                for n in sorted(files):
                    if not fnmatch.fnmatch(n.lower(), glob.lower()):
                        continue
                    fp = pathlib.Path(r) / n
                    if is_blocked_for_search(fp, root):
                        continue
                    try:
                        if fp.stat().st_size > 2 * 1024 * 1024:
                            continue
                        lines = decode_bytes(fp.read_bytes()).splitlines()
                    except OSError:
                        continue
                    for i, line in enumerate(lines, 1):
                        if regex.search(line):
                            rel = f"@{alias}/{fp.relative_to(root).as_posix()}"
                            if files_only:
                                files_seen.add(rel)
                                break
                            lo, hi = max(1, i - context_lines), min(len(lines), i + context_lines)
                            for j in range(lo, hi + 1):
                                mark = ":" if j == i else "-"
                                hits.append(f"{rel}{mark}{j}{mark} {lines[j - 1].strip()[:200]}")
                            if len([h for h in hits if ":" in h.split(" ", 1)[0][-6:]]) >= max_results:
                                break
                    if len(hits) >= max_results * (1 + 2 * context_lines) or len(files_seen) >= max_results:
                        break
        if files_only:
            return "\n".join(sorted(files_seen)) or "无匹配"
        out = "\n".join(hits[: max_results * (1 + 2 * context_lines)])
        return _cap(out) if out else "无匹配"
    except Exception as e:
        return _err(e)


_OUTLINE_PATTERNS = {
    ".js": r"^\s*(export\s+)?(default\s+)?(async\s+)?(function\*?\s+\w+|class\s+\w+|const\s+\w+\s*=\s*(async\s*)?\(?[\w,\s{}=]*\)?\s*=>)",
    ".ts": r"^\s*(export\s+)?(default\s+)?(abstract\s+)?(async\s+)?(function\*?\s+\w+|class\s+\w+|interface\s+\w+|type\s+\w+\s*=|enum\s+\w+|const\s+\w+\s*=\s*(async\s*)?\(?[\w,\s{}=:]*\)?\s*(:\s*[\w<>\[\]]+\s*)?=>)",
    ".java": r"^\s*(public|protected|private|static|final|abstract|\s)*\s*(class|interface|enum|record)\s+\w+|^\s*(public|protected|private)\s+(static\s+)?[\w<>\[\],\s]+\s+\w+\s*\([^;]*\)\s*(throws\s+[\w,\s]+)?\{?\s*$",
    ".sql": r"(?i)^\s*(create\s+(or\s+replace\s+)?(table|view|function|procedure|index|trigger)|alter\s+table)\b.*",
    ".md": r"^#{1,6}\s+.+",
    ".vue": r"^\s*(<template|<script|<style|export\s+default|(async\s+)?function\s+\w+|const\s+\w+\s*=\s*(async\s*)?\()",
}
_OUTLINE_PATTERNS[".jsx"] = _OUTLINE_PATTERNS[".js"]
_OUTLINE_PATTERNS[".tsx"] = _OUTLINE_PATTERNS[".ts"]


@mcp.tool(annotations=RO)
def file_outline(path: str, workspace: str = "") -> str:
    """提取文件大纲（类/函数/接口/标题及行号），先看大纲再按行精准读取以节省额度。支持 py/js/ts/vue/java/sql/md。"""
    try:
        f = W.resolve_target(path, workspace)
        if not f.is_file():
            return f"不是文件: {f}"
        text, _, _ = read_text_keep(f)
        ext = f.suffix.lower()
        total = text.count("\n") + 1
        out = [f"{_rel(f)}  (共 {total} 行)"]
        if ext == ".py":
            tree = ast.parse(text)

            def walk(nodes, ind=0):
                for n in nodes:
                    if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        args = ", ".join(a.arg for a in n.args.args)
                        out.append(f"{'  ' * ind}{n.lineno}-{n.end_lineno}: def {n.name}({args})")
                        walk(n.body, ind + 1)
                    elif isinstance(n, ast.ClassDef):
                        out.append(f"{'  ' * ind}{n.lineno}-{n.end_lineno}: class {n.name}")
                        walk(n.body, ind + 1)
            walk(tree.body)
            return "\n".join(out)
        pat = _OUTLINE_PATTERNS.get(ext)
        if not pat:
            return f"暂不支持 {ext} 的大纲，请改用 read_files 按行范围读取"
        rx = re.compile(pat)
        for i, line in enumerate(text.split("\n"), 1):
            if rx.search(line):
                out.append(f"{i}: {line.strip()[:140]}")
            if len(out) > 400:
                out.append("... 已截断")
                break
        return "\n".join(out)
    except SyntaxError as e:
        return f"Python 语法错误导致无法解析大纲: 第 {e.lineno} 行 {e.msg}"
    except Exception as e:
        return _err(e)


def _read_one(spec: str, workspace: str, start: int, end: int) -> str:
    # 支持 "path:10-80" 形式
    m = re.match(r"^(.*?):(\d+)-(\d+)$", spec)
    if m and not re.match(r"^[A-Za-z]$", m.group(1)):
        spec, start, end = m.group(1), int(m.group(2)), int(m.group(3))
    f = W.resolve_target(spec, workspace)
    if not f.is_file():
        return f"[{spec}] 不是文件"
    text, _, _ = read_text_keep(f)
    lines = text.split("\n")
    total = len(lines)
    if start or end:
        s = max(1, start or 1)
        e = min(total, end or total)
        body = "\n".join(f"{i}: {lines[i - 1]}" for i in range(s, e + 1))
        return f"=== {_rel(f)} (总 {total} 行，显示 {s}-{e}) ===\n{body}"
    return f"=== {_rel(f)} (总 {total} 行) ===\n{text}"


@mcp.tool(annotations=RO)
def read_files(path: str = "", paths: list[str] | None = None, workspace: str = "",
               start_line: int = 0, end_line: int = 0) -> str:
    """读取文件。单文件用 path(+start_line/end_line)；多文件批量用 paths，每项可写成 "路径" 或 "路径:起-止"，一次调用读完以省往返。"""
    try:
        specs = list(paths or [])
        if path:
            specs.insert(0, path)
        if not specs:
            return "请提供 path 或 paths"
        parts = []
        budget = _maxout()
        for s in specs:
            try:
                parts.append(_read_one(s, workspace, start_line if len(specs) == 1 else 0,
                                       end_line if len(specs) == 1 else 0))
            except Exception as e:
                parts.append(f"[{s}] {_err(e)}")
        text = "\n\n".join(parts)
        if len(text) > budget:
            text = text[:budget] + f"\n\n... [已截断于 {budget} 字符；请用 path:起-止 精确读取剩余部分]"
        return text
    except Exception as e:
        return _err(e)


# ============================ 写入/编辑/移动/删除 ============================

def _hook_note(f: pathlib.Path, text: str) -> str:
    msg = run_post_edit_check(f, text)
    return f"\n⚠ 编辑后校验失败，请立即修复: {msg}" if msg else ""


@mcp.tool(annotations=WR)
def write_file(path: str, content: str, workspace: str = "") -> str:
    """创建或覆盖文本文件(UTF-8)。写入后自动做语法校验(.py/.json/.yaml/.xml)。"""
    try:
        f = W.resolve_target(path, workspace)
        f.parent.mkdir(parents=True, exist_ok=True)
        enc, eol = "utf-8", "\n"
        if f.is_file():
            try:
                _, enc, eol = read_text_keep(f)
            except OSError:
                pass
        write_text_keep(f, content, enc, eol)
        audit("write_file", f"{_rel(f)} chars={len(content)}")
        return f"已写入 {_rel(f)} ({len(content)} 字符)" + _hook_note(f, content)
    except Exception as e:
        return _err(e)


@mcp.tool(annotations=WR)
def edit_file(path: str, old_text: str = "", new_text: str = "", edits: list[dict] | None = None,
              replace_all: bool = False, workspace: str = "") -> str:
    """精确替换。单处用 old_text/new_text；多处原子替换用 edits=[{"old_text":..,"new_text":..}]。保留原换行符/编码，返回 diff。"""
    try:
        f = W.resolve_target(path, workspace)
        if not f.is_file():
            return f"不是文件: {f}"
        text, enc, eol = read_text_keep(f)
        items = list(edits or [])
        if old_text:
            items.insert(0, {"old_text": old_text, "new_text": new_text})
        if not items:
            return "错误: 需要 old_text 或 edits"
        new = text
        for idx, it in enumerate(items, 1):
            o = str(it.get("old_text", "")).replace("\r\n", "\n")
            n = str(it.get("new_text", "")).replace("\r\n", "\n")
            if not o:
                return f"错误: 第 {idx} 处 old_text 为空"
            c = new.count(o)
            if c == 0:
                return f"错误: 第 {idx} 处 old_text 未找到（未做任何修改）"
            if c > 1 and not replace_all:
                return f"错误: 第 {idx} 处 old_text 匹配 {c} 次，请增加上下文或设置 replace_all=true（未做任何修改）"
            new = new.replace(o, n) if replace_all else new.replace(o, n, 1)
        write_text_keep(f, new, enc, eol)
        diff = "\n".join(list(difflib.unified_diff(text.split("\n"), new.split("\n"), "原", "新", lineterm="", n=1))[:80])
        audit("edit_file", f"{_rel(f)} edits={len(items)}")
        return f"已编辑 {_rel(f)}（{len(items)} 处）\n{diff}" + _hook_note(f, new)
    except Exception as e:
        return _err(e)


@mcp.tool(annotations=WR)
def move_path(src: str, dst: str, workspace: str = "") -> str:
    """移动/重命名文件或目录（两端均须在已挂载工作区内）。"""
    try:
        s = W.resolve_target(src, workspace)
        d = W.resolve_target(dst, workspace)
        if not s.exists():
            return f"源不存在: {s}"
        if d.exists():
            return f"目标已存在: {d}"
        d.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(s), str(d))
        audit("move_path", f"{_rel(s)} -> {_rel(d)}")
        return f"已移动 {_rel(s)} -> {_rel(d)}"
    except Exception as e:
        return _err(e)


@mcp.tool(annotations=WR)
def delete_file(path: str, workspace: str = "") -> str:
    """删除单个文件。"""
    try:
        f = W.resolve_target(path, workspace)
        if not f.is_file():
            return f"不是文件: {f}"
        audit("delete_file", _rel(f))
        f.unlink()
        return f"已删除 {_rel(f)}"
    except Exception as e:
        return _err(e)


# ============================ 记忆/交接/技能 ============================

def _handoff_dir(root: pathlib.Path) -> pathlib.Path:
    d = root / ".agent-handoff"
    d.mkdir(exist_ok=True)
    return d


def _ensure_git_exclude(root: pathlib.Path) -> None:
    ex = root / ".git" / "info" / "exclude"
    try:
        if (root / ".git").is_dir():
            ex.parent.mkdir(parents=True, exist_ok=True)
            cur = ex.read_text(encoding="utf-8") if ex.is_file() else ""
            if ".agent-handoff/" not in cur:
                ex.write_text(cur.rstrip("\n") + "\n.agent-handoff/\n", encoding="utf-8")
    except OSError:
        pass


def _sanitize_handoff_text(text: str) -> str:
    """对交接单、记忆与任务文本中的高危凭证前缀及敏感键值对执行脱敏。"""
    if not text:
        return ""
    s = str(text)
    s = re.sub(r"\bAIza[0-9A-Za-z_-]{20,}\b", "[已脱敏:GoogleKey]", s)
    s = re.sub(r"\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{20,}\b", "[已脱敏:GitHubToken]", s)
    s = re.sub(r"\bgithub_pat_[0-9A-Za-z_]{20,}\b", "[已脱敏:GitHubToken]", s)
    s = re.sub(r"\bsk-(?:proj-|ant-|live-|test-)?[0-9A-Za-z_-]{20,}\b", "[已脱敏:SecretKey]", s)
    s = re.sub(r"\bBearer\s+[A-Za-z0-9._~+/=-]{16,}", "Bearer [已脱敏]", s, flags=re.IGNORECASE)
    s = re.sub(
        r"(password|secret|token|cookie|sid|psid)\s*[:=]\s*[\"']?[^\s\"'`]{8,}[\"']?",
        r"\1: [已脱敏]",
        s,
        flags=re.IGNORECASE,
    )
    return s.replace("\r\n", "\n")


def _skill_dirs(root: pathlib.Path | None = None) -> list:
    candidates = []
    if root is not None:
        candidates.append(root / ".agents" / "skills")
    candidates.append(STUDIO_ROOT / "skills")
    for d in studio_config().get("external_skill_dirs", []):
        p = pathlib.Path(os.path.expandvars(d)).expanduser()
        candidates.append(p if p.is_absolute() else STUDIO_ROOT / p)
    home = pathlib.Path.home()
    candidates.extend([
        home / ".agents" / "skills",
        home / ".gemini" / "config" / "skills",
        home / ".workbuddy" / "skills",
        home / ".codebuddy" / "skills",
    ])
    seen = set()
    result = []
    for d in candidates:
        try:
            res = d.resolve()
        except OSError:
            res = d
        key = str(res).lower() if os.name == "nt" else str(res)
        if key in seen:
            continue
        seen.add(key)
        if d.is_dir():
            result.append(d)
    return result


def _skill_desc(md: pathlib.Path) -> str:
    try:
        raw = md.read_text(encoding="utf-8", errors="replace").lstrip("\ufeff")[:4000]
        lines = raw.splitlines()
        desc = ""
        if lines and lines[0].strip() == "---":
            end_idx = None
            for i in range(1, len(lines)):
                if lines[i].strip() == "---":
                    end_idx = i
                    break
            fm_lines = lines[1:end_idx] if end_idx is not None else lines[1:]
            idx = 0
            while idx < len(fm_lines):
                line = fm_lines[idx]
                m = re.match(r"^\s*description\s*:\s*(.*)$", line)
                if m:
                    val = m.group(1).strip()
                    if val in (">", ">-", "|", "|-") or re.match(r"^[>|][+-]?\d*$", val):
                        folded = []
                        j = idx + 1
                        while j < len(fm_lines):
                            sub = fm_lines[j]
                            if not sub.strip():
                                if folded:
                                    break
                                j += 1
                                continue
                            if not sub[0].isspace():
                                break
                            folded.append(sub.strip())
                            j += 1
                        desc = " ".join(folded).strip()
                    else:
                        desc = val.strip("\"'")
                    break
                idx += 1
            body_lines = lines[(end_idx + 1):] if end_idx is not None else []
        else:
            body_lines = lines

        if not desc:
            for ln in body_lines:
                t = ln.strip()
                if not t or t.startswith("#") or t.startswith("```"):
                    continue
                desc = t
                break
        return re.sub(r"\s+", " ", desc).strip()[:140]
    except OSError:
        return ""


def _has_conductor_tracks(root: pathlib.Path) -> bool:
    try:
        return (root / "conductor" / "tracks.md").is_file()
    except OSError:
        return False


@mcp.tool(annotations=WR)
def memory_and_skills(action: str, workspace: str = "", content: str = "", title: str = "",
                      skill_name: str = "", goal: str = "", completed: str = "",
                      decisions: str = "", next_steps: str = "", verify_cmds: str = "",
                      whitelist: str = "", track_info: str = "") -> str:
    """记忆/交接/技能。action: handoff_export | handoff_read | memory_read | memory_append | tasks_read | tasks_write | list_skills | load_skill。
    handoff_export 自动识别模式：普通项目按 goal/completed/whitelist/decisions/next_steps/verify_cmds 生成手术单 HANDOFF.md；检测到 conductor/tracks.md 时输出极简指针卡（track_info）。"""
    try:
        if action in ("list_skills", "load_skill"):
            root = None
            if workspace:
                _, root = _root_of(workspace)
            else:
                try:
                    _, root = _root_of("")
                except ValueError:
                    root = None
            if action == "list_skills":
                rows = []
                seen_names = set()
                for d in _skill_dirs(root):
                    for sk in sorted(d.iterdir()):
                        if sk.name in seen_names:
                            continue
                        md = sk / "SKILL.md"
                        if md.is_file():
                            seen_names.add(sk.name)
                            rows.append(f"{sk.name} [{d}]: {_skill_desc(md)}")
                return "\n".join(rows) or "未发现技能"
            if action == "load_skill":
                for d in _skill_dirs(root):
                    md = d / skill_name / "SKILL.md"
                    if md.is_file():
                        return _cap(md.read_text(encoding="utf-8", errors="replace")) + f"\n\n(技能目录: {md.parent})"
                return f"未找到技能: {skill_name}"

        alias, root = _root_of(workspace)
        if action == "handoff_export":
            h = _handoff_dir(root)
            _ensure_git_exclude(root)
            cur = h / "HANDOFF.md"
            if cur.is_file() and cur.read_text(encoding="utf-8", errors="replace").strip():
                hist = h / "history"
                hist.mkdir(exist_ok=True)
                stamp = datetime.datetime.fromtimestamp(cur.stat().st_mtime).strftime("%Y%m%d-%H%M%S")
                arch = hist / f"HANDOFF-{stamp}.md"
                seq = 1
                while arch.exists() and seq < 100:
                    arch = hist / f"HANDOFF-{stamp}-{seq}.md"
                    seq += 1
                shutil.copy2(cur, arch)
            now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            is_conductor = _has_conductor_tracks(root)
            git_part = ""
            if is_repo(root):
                git_part = ("\n## 自动采集的 Git 状态\n"
                            f"- 分支: {run_git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])}\n"
                            f"```\n{run_git(root, ['status', '--short'])[:1500] or '(干净)'}\n```\n"
                            f"```\n{run_git(root, ['diff', '--stat'])[:1500]}\n```\n"
                            f"最近提交:\n```\n{run_git(root, ['log', '--oneline', '-3'])}\n```\n")
            ck = load_json(STATE_DIR / "checkpoints.json", {}).get(alias, [])
            ck_part = f"\n- 最新 git_checkpoint: {ck[-1]['id']} ({ck[-1].get('message', '')})\n" if ck else ""
            if is_conductor:
                track_line = track_info or goal or next_steps or "(请核对 conductor/tracks.md 确定当前活跃 Track 与 Task)"
                raw_md = (
                    f"# Conductor 热切换指针卡\n\n- 来源端: Gemini-VibeStudio 3.0\n- 时间: {now}\n"
                    f"- 协同模式: Conductor 极简指针模式（真源在 conductor/，不重复抄写 plan.md）\n"
                    f"- 工作区: @{alias} ({root})\n{ck_part}"
                    f"- 当前 Track / Task: {track_line}\n"
                    f"- 本步完成/进展: {completed or '(见 git status)'}\n"
                    f"- 注意事项/红线: {decisions or '(见 AGENTS.md 与 conductor/workflow.md)'}\n"
                    f"- 验证命令: {verify_cmds or '(见 conductor/workflow.md)'}\n{git_part}\n"
                    "## 极简接棒口令\n"
                    "> 读 AGENTS.md 和交接单，先汇报等我指令\n"
                )
            else:
                wl_part = f"\n## 允许修改的文件白名单\n{whitelist or '(若已锁定手术单白名单，仅允许修改列出文件)'}\n"
                raw_md = (
                    f"# 交接单 HANDOFF\n\n- 来源端: Gemini-VibeStudio 3.0\n- 时间: {now}\n"
                    f"- 协同模式: 标准手术单白名单模式\n"
                    f"- 工作区: @{alias} ({root})\n{ck_part}\n"
                    f"## 任务目标\n{goal or '(未填写)'}\n\n## 已完成\n{completed or '(未填写)'}\n"
                    f"{wl_part}\n"
                    f"## 已确认的决策与红线约束\n{decisions or '(无)'}\n\n## 剩余步骤（下一步）\n{next_steps or '(未填写)'}\n\n"
                    f"## 单条可执行验证命令\n{verify_cmds or '(无)'}\n{git_part}\n"
                    "## 极简接棒口令\n"
                    "> 读 AGENTS.md 和交接单，先汇报等我指令\n"
                )
            md = _sanitize_handoff_text(raw_md)
            cur.write_text(md, encoding="utf-8")
            audit("handoff_export", str(cur))
            return f"已生成 {cur}\n\n接棒口令: 读 AGENTS.md 和交接单，先汇报等我指令"
        if action in ("handoff_read", "memory_read", "tasks_read"):
            n = {"handoff_read": "HANDOFF.md", "memory_read": "MEMORY.md", "tasks_read": "TASKS.md"}[action]
            f = root / ".agent-handoff" / n
            return _cap(_sanitize_handoff_text(f.read_text(encoding="utf-8", errors="replace"))) if f.is_file() else f"(尚无 {n})"
        if action == "memory_append":
            h = _handoff_dir(root)
            _ensure_git_exclude(root)
            f = h / "MEMORY.md"
            stamp = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
            safe_title = _sanitize_handoff_text(title or "记录")
            safe_content = _sanitize_handoff_text(content)
            with open(f, "a", encoding="utf-8") as fh:
                fh.write(f"\n## {safe_title} ({stamp})\n{safe_content}\n")
            return f"已追加到 {f}"
        if action == "tasks_write":
            h = _handoff_dir(root)
            _ensure_git_exclude(root)
            (h / "TASKS.md").write_text(_sanitize_handoff_text(content), encoding="utf-8")
            return f"已写入 {h / 'TASKS.md'}"
        return "未知 action"
    except Exception as e:
        return _err(e)


# ============================ 剪贴板与压缩包 (B3) ============================

def _ps(script: str, stdin_text: str = None, timeout: int = 20) -> str:
    pre = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::InputEncoding=[Text.Encoding]::UTF8;"
    r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", pre + script],
                       input=stdin_text.encode("utf-8") if stdin_text is not None else None,
                       capture_output=True, timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return decode_bytes(r.stdout or b"").rstrip("\r\n")


@mcp.tool(annotations=WR)
def clipboard_and_archive(action: str, text: str = "", archive_path: str = "",
                          target_paths: list[str] | None = None, dest_dir: str = "",
                          workspace: str = "") -> str:
    """剪贴板与压缩包。action: clipboard_read | clipboard_write | zip_list | zip_create | zip_extract。"""
    try:
        if action == "clipboard_read":
            return _cap(_ps("Get-Clipboard -Raw") or "(剪贴板为空)")
        if action == "clipboard_write":
            _ps("Set-Clipboard -Value ([Console]::In.ReadToEnd())", stdin_text=text)
            return f"已写入剪贴板 ({len(text)} 字符)"
        z = W.resolve_target(archive_path, workspace)
        if action == "zip_list":
            with zipfile.ZipFile(z) as zf:
                return "\n".join(f"{i.filename}  ({i.file_size}B)" for i in zf.infolist()[:500])
        if action == "zip_create":
            if not target_paths:
                return "需要 target_paths"
            z.parent.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
                for tp in target_paths:
                    t = W.resolve_target(tp, workspace)
                    if t.is_file():
                        zf.write(t, t.name)
                    elif t.is_dir():
                        for r, dirs, files in os.walk(t):
                            dirs[:] = [d for d in dirs if d.lower() not in SEARCH_SKIP_DIRS]
                            for n in files:
                                fp = pathlib.Path(r) / n
                                if is_blocked_for_search(fp, W.mounted_paths()[W.alias_of_path(t)]):
                                    continue
                                zf.write(fp, (pathlib.Path(t.name) / fp.relative_to(t)).as_posix())
            audit("zip_create", _rel(z))
            return f"已创建 {_rel(z)}"
        if action == "zip_extract":
            dest = W.resolve_target(dest_dir or ".", workspace)
            dest.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(z) as zf:
                for info in zf.infolist():
                    out = (dest / info.filename).resolve()
                    if out != dest and dest not in out.parents:
                        return f"已拒绝：压缩包内含越界路径 {info.filename}（Zip Slip）"
                zf.extractall(dest)
            audit("zip_extract", f"{_rel(z)} -> {_rel(dest)}")
            return f"已解压到 {_rel(dest)}"
        return "未知 action"
    except Exception as e:
        return _err(e)


if __name__ == "__main__":
    mcp.run(transport="stdio")
