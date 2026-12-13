"""命令与 Shell 策略校验（热读取 config/policy.json）。"""
import pathlib
import re
import shlex

from paths import CONFIG_DIR, load_json


def policy() -> dict:
    return load_json(CONFIG_DIR / "policy.json", {})


def mode() -> str:
    return policy().get("mode", "safe")


def _strip_quotes(tokens):
    return [t[1:-1] if len(t) >= 2 and t[0] == t[-1] and t[0] in ('"', "'") else t for t in tokens]


def _head(tok: str) -> str:
    h = pathlib.Path(tok).name.lower()
    for ext in (".exe", ".cmd", ".bat"):
        if h.endswith(ext):
            return h[: -len(ext)]
    return h


def parse_command(command: str):
    """返回 (argv 列表, 错误信息)。"""
    p = policy()
    cmd = command.strip()
    if not cmd:
        return None, "空命令"
    for tok in p.get("forbidden_shell_tokens", []):
        if tok in cmd:
            return None, "已拒绝：run_command 不允许管道/重定向/链式符号，请改用 run_shell（需策略放行）"
    try:
        tokens = _strip_quotes(shlex.split(cmd, posix=False))
    except ValueError as e:
        return None, f"命令语法错误: {e}"
    if not tokens:
        return None, "空命令"
    return tokens, None


def validate_command(tokens: list):
    """校验白名单 + rtk 二级子命令 + Git 分级。返回 None 表示通过，否则错误信息。"""
    p = policy()
    allow = set(p.get("allow_commands", []))
    head = _head(tokens[0])
    if head not in allow:
        return "已拒绝。允许的命令: " + ", ".join(sorted(allow))
    real = tokens
    if head == "rtk":
        return _validate_rtk(tokens[1:], p, allow)
    if head == "git":
        return _validate_git(real[1:], p)
    return None


# rtk 子命令分类：纯读取/压缩类直接放行；包装执行类递归校验后续命令；其余一律拒绝
RTK_SAFE_BUILTIN = {"ls", "tree", "read", "smart", "json", "deps", "find", "diff", "log",
                    "grep", "wc", "gain", "pipeline", "methods", "tasks", "recall"}
RTK_WRAP_EXEC = {"err", "test", "summary", "run", "bypass"}


def _validate_rtk(args: list, p: dict, allow: set):
    if not args:
        return None
    # 跳过 rtk 自身的全局选项
    i = 0
    while i < len(args) and args[i].startswith("-"):
        if args[i] in ("--version", "-V", "--help", "-h"):
            return None
        i += 1
    if i >= len(args):
        return None
    sub = _head(args[i])
    rest = args[i + 1:]
    if sub in RTK_SAFE_BUILTIN:
        return None
    if sub in RTK_WRAP_EXEC:
        rest = [a for a in rest]
        while rest and rest[0].startswith("-"):
            rest = rest[1:]
        if not rest:
            return None
        return validate_command(rest)
    if sub in allow and sub != "rtk":
        return validate_command([args[i]] + rest)
    return f"已拒绝：rtk 子命令 '{sub}' 不在允许范围内"


def _validate_git(args: list, p: dict):
    gp = p.get("git_policy", {})
    joined = " ".join(args)
    for pat in gp.get("blocked_patterns", []):
        if re.search(pat, joined):
            return f"已拒绝：高危 Git 操作被策略拦截 ({pat})"
    sub = next((a for a in args if not a.startswith("-")), "")
    if sub == "push" and not gp.get("allow_push", False):
        return "已拒绝：策略默认禁止 git push（可在 config/policy.json 将 git_policy.allow_push 设为 true）"
    ro = set(gp.get("read_only_subcommands", []))
    lw = set(gp.get("local_write_subcommands", []))
    if sub in ro or sub in lw or sub == "push":
        return None
    if sub == "":
        return None
    return f"已拒绝：未登记的 Git 子命令 '{sub}'"


def validate_shell(script: str, roots: list):
    p = policy().get("shell_policy", {})
    if not p.get("enabled", True):
        return "run_shell 已被策略禁用"
    for pat in p.get("blocked_patterns", []):
        if re.search(pat, script):
            return f"已拒绝：命中高危模式 ({pat})"
    # 工作区外删除检查：Remove-Item/del/rd/rm 的绝对路径必须在挂载根内
    for m in re.finditer(r"(?i)\b(remove-item|del|erase|rd|rmdir|rm)\b([^\n|;]*)", script):
        for pth in re.findall(r"[A-Za-z]:[\\/][^\s\"']*|\"[A-Za-z]:[\\/][^\"]*\"|'[A-Za-z]:[\\/][^']*'", m.group(2)):
            pth = pth.strip("\"'").replace("/", "\\").lower()
            if not any(pth.startswith(str(r).replace("/", "\\").lower()) for r in roots):
                return f"已拒绝：删除操作的目标超出已挂载工作区: {pth}"
    return None
