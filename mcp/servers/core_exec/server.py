"""core-exec：run_command / run_shell / bg_task / git_checkpoint / http_request / inspect_ports。"""
import asyncio
import datetime
import ipaddress
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "common"))

from mcp.server.fastmcp import FastMCP  # noqa: E402
from mcp.types import ToolAnnotations  # noqa: E402

import policy as P  # noqa: E402
import python_env as PE  # noqa: E402
import workspace as W  # noqa: E402
from audit import audit, smart_truncate  # noqa: E402
from gitutil import create_stash_snapshot, git_exe, is_repo, run_git  # noqa: E402
from paths import LOG_DIR, STATE_DIR, load_json, save_json  # noqa: E402
from sandbox import decode_bytes  # noqa: E402

mcp = FastMCP("core-exec")
RO = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WR = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)
SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
CMD_TMP = pathlib.Path(tempfile.gettempdir()) / "vibestudio-cmd"
CMD_TMP.mkdir(parents=True, exist_ok=True)
BG_DIR = STATE_DIR / "bg_tasks"


def _cap(text: str) -> str:
    p = P.policy()
    return smart_truncate(text, int(p.get("head_chars", 4000)), int(p.get("tail_chars", 11500)))


def _cwd(cwd: str, workspace: str):
    d = W.resolve_target(cwd or ".", workspace)
    if not d.is_dir():
        raise ValueError(f"不是目录: {d}")
    alias = W.alias_of_path(d)
    return d, alias, W.mounted_paths()[alias]


def _exec_sync(argv: list, work_dir: pathlib.Path, env: dict, timeout: int) -> str:
    for old in CMD_TMP.glob("cmd_*.log"):
        try:
            if time.time() - old.stat().st_mtime > 1800:
                old.unlink()
        except OSError:
            pass
    fd, tmp_name = tempfile.mkstemp(prefix="cmd_", suffix=".log", dir=str(CMD_TMP))
    tmp = pathlib.Path(tmp_name)
    timed_out = False
    proc = None
    try:
        with os.fdopen(fd, "wb") as out_f:
            proc = subprocess.Popen(argv, shell=False, cwd=str(work_dir), env=env, stdin=subprocess.DEVNULL,
                                    stdout=out_f, stderr=subprocess.STDOUT, close_fds=True,
                                    creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | NOWIN)
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
                subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True,
                               creationflags=NOWIN, timeout=10)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
    except Exception as e:
        tmp.unlink(missing_ok=True)
        return f"错误: {e}"
    try:
        out = decode_bytes(tmp.read_bytes()).strip()
    finally:
        tmp.unlink(missing_ok=True)
    if timed_out:
        return _cap(f"超时 ({timeout}s)，已终止进程树\n{out}")
    code = proc.returncode if proc else -1
    return _cap(f"exit_code={code}\n{out}" if out else f"exit_code={code}, 无输出")


@mcp.tool(annotations=WR)
async def run_command(command: str, cwd: str = ".", workspace: str = "", timeout: int = 180) -> str:
    """运行白名单命令(rtk/git/npm/npx/pnpm/node/python/pip/pytest/mvn/java/javac/rg)，不经过 shell。
    推荐在命令前加 rtk（如 rtk git diff）以压缩输出省额度。超长输出自动保留头部+尾部报错。"""
    try:
        tokens, err = P.parse_command(command)
        if err:
            return err
        err = P.validate_command(tokens)
        if err:
            return err
        work_dir, alias, root = _cwd(cwd, workspace)
        exe = shutil.which(tokens[0], path=PE.build_env(alias, root)["PATH"]) or shutil.which(tokens[0])
        if not exe:
            return f"未在 PATH 中找到命令: {tokens[0]}"
        timeout = max(5, min(timeout, 900))
        audit("run_command", f"@{alias} cwd={work_dir} cmd={command}")
        env = PE.build_env(alias, root)
        return await asyncio.to_thread(_exec_sync, [exe, *tokens[1:]], work_dir, env, timeout)
    except Exception as e:
        return f"错误: {e}"


@mcp.tool(annotations=WR)
async def run_shell(script: str, cwd: str = ".", workspace: str = "", timeout: int = 180) -> str:
    """运行 Windows PowerShell 5.1 脚本（支持管道/重定向/复合命令；不支持 &&/||；多行或含引号的 Python 逻辑禁止用 python -c "..."，应写脚本文件或用单引号 Here-String @'...'@ | python -；运行 .ps1 请直接 & '路径'，勿套 Start-Process -Wait -RedirectStandardOutput 以防句柄继承死锁；纯探测允许缺失时末尾可加 ; exit 0）。已内置高危命令拦截，工作目录限定在已挂载工作区，全程审计。"""
    try:
        roots = list(W.mounted_paths().values())
        err = P.validate_shell(script, roots)
        if err:
            audit("run_shell_BLOCKED", script[:200])
            return err
        work_dir, alias, root = _cwd(cwd, workspace)
        audit("run_shell", f"@{alias} cwd={work_dir} script={script[:300]}")
        pre = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';"
        argv = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", pre + script]
        env = PE.build_env(alias, root)
        return await asyncio.to_thread(_exec_sync, argv, work_dir, env, max(5, min(timeout, 900)))
    except Exception as e:
        return f"错误: {e}"


# ============================ 后台任务 ============================

def _bg_meta() -> dict:
    return load_json(BG_DIR / "tasks.json", {})


@mcp.tool(annotations=WR)
def bg_task(action: str, command: str = "", cwd: str = ".", workspace: str = "",
            task_id: str = "", tail_lines: int = 100) -> str:
    """后台长驻任务（dev server 等）。action: start | list | read | stop。start 需 command（同样走白名单校验）。"""
    try:
        meta = _bg_meta()
        if action == "start":
            tokens, err = P.parse_command(command)
            if err:
                return err
            err = P.validate_command(tokens)
            if err:
                return err
            work_dir, alias, root = _cwd(cwd, workspace)
            env = PE.build_env(alias, root)
            exe = shutil.which(tokens[0], path=env["PATH"]) or shutil.which(tokens[0])
            if not exe:
                return f"未找到命令: {tokens[0]}"
            tid = f"bg{int(time.time())}"
            log = BG_DIR / f"{tid}.log"
            lf = open(log, "wb")
            proc = subprocess.Popen([exe, *tokens[1:]], cwd=str(work_dir), env=env, stdin=subprocess.DEVNULL,
                                    stdout=lf, stderr=subprocess.STDOUT,
                                    creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | NOWIN)
            meta[tid] = {"pid": proc.pid, "command": command, "cwd": str(work_dir), "log": str(log),
                         "started": datetime.datetime.now().isoformat(timespec="seconds")}
            save_json(BG_DIR / "tasks.json", meta)
            audit("bg_start", f"{tid} pid={proc.pid} {command}")
            return f"已启动 {tid} pid={proc.pid}\n日志: {log}\n用 bg_task(action='read', task_id='{tid}') 查看输出"
        if action == "list":
            rows = []
            for tid, m in meta.items():
                alive = _pid_alive(m["pid"])
                rows.append(f"{tid} pid={m['pid']} {'运行中' if alive else '已结束'} cmd={m['command']}")
            return "\n".join(rows) or "无后台任务"
        if tid_ok := meta.get(task_id):
            if action == "read":
                p = pathlib.Path(tid_ok["log"])
                text = decode_bytes(p.read_bytes()) if p.is_file() else ""
                lines = text.splitlines()[-max(1, min(tail_lines, 500)):]
                return _cap(f"[{task_id} {'运行中' if _pid_alive(tid_ok['pid']) else '已结束'}]\n" + "\n".join(lines))
            if action == "stop":
                subprocess.run(["taskkill", "/PID", str(tid_ok["pid"]), "/T", "/F"], capture_output=True,
                               creationflags=NOWIN, timeout=15)
                audit("bg_stop", task_id)
                return f"已停止 {task_id}"
        return "未知 action 或 task_id"
    except Exception as e:
        return f"错误: {e}"


def _pid_alive(pid: int) -> bool:
    r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, creationflags=NOWIN)
    return str(pid) in decode_bytes(r.stdout or b"")


# ============================ Git 检查点 ============================

CK_FILE = STATE_DIR / "checkpoints.json"


@mcp.tool(annotations=WR)
def git_checkpoint(action: str, workspace: str = "", message: str = "", checkpoint_id: str = "") -> str:
    """Git 快照安全网（不改动工作区/不污染 stash 列表）。action: create | list | diff | restore。
    大改前先 create；改乱后 restore 回到快照（会先自动再建一个 pre-restore 快照）。"""
    try:
        m = W.mounted_paths()
        alias = workspace or W.primary_alias()
        if alias not in m:
            return f"工作区 '{alias}' 未挂载"
        root = m[alias]
        if not is_repo(root):
            return f"@{alias} 不是 Git 仓库"
        data = load_json(CK_FILE, {})
        lst = data.get(alias, [])
        if action == "list":
            return "\n".join(f"{c['id']}  {c['time']}  {c.get('message', '')}" for c in lst) or "无快照"
        if action == "create":
            h = create_stash_snapshot(root, message or "vibe-checkpoint")
            if not h:
                return "工作区没有可快照的变更（干净）；无需创建"
            # 让快照 commit 可达，避免被 gc
            run_git(root, ["update-ref", f"refs/vibe-checkpoints/{h[:12]}", h])
            lst.append({"id": h[:12], "full": h, "time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                        "message": message})
            data[alias] = lst[-30:]
            save_json(CK_FILE, data)
            audit("git_checkpoint_create", f"@{alias} {h[:12]}")
            return f"已创建快照 {h[:12]}（{message}）"
        ck = next((c for c in lst if c["id"] == checkpoint_id), None) if checkpoint_id else (lst[-1] if lst else None)
        if not ck:
            return "未找到快照"
        if action == "diff":
            return _cap(run_git(root, ["diff", "--stat", ck["full"]]) + "\n\n" + run_git(root, ["diff", ck["full"]]))
        if action == "restore":
            pre = create_stash_snapshot(root, "pre-restore")
            if pre:
                run_git(root, ["update-ref", f"refs/vibe-checkpoints/{pre[:12]}", pre])
                lst.append({"id": pre[:12], "full": pre, "time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                            "message": "pre-restore 自动快照"})
                data[alias] = lst[-30:]
                save_json(CK_FILE, data)
            run_git(root, ["checkout", ck["full"], "--", "."])
            audit("git_checkpoint_restore", f"@{alias} {ck['id']}")
            return f"已将已跟踪文件恢复到快照 {ck['id']}（恢复前的状态已另存为 {pre[:12] if pre else '无变更'}）。注意：快照后新建的未跟踪文件不会被删除。"
        return "未知 action"
    except Exception as e:
        return f"错误: {e}"


# ============================ 本地 HTTP 与端口 ============================

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


@mcp.tool(annotations=WR)
def http_request(url: str, method: str = "GET", headers: dict | None = None, body: str = "",
                 timeout: int = 30) -> str:
    """向本机服务发 HTTP 请求联调接口（仅限 127.0.0.1 / localhost / ::1）。body 为字符串（JSON 请自行序列化）。"""
    try:
        u = urllib.parse.urlparse(url)
        if u.scheme not in ("http", "https") or (u.hostname or "") not in _LOCAL_HOSTS:
            return "已拒绝：仅允许访问 127.0.0.1 / localhost / ::1"
        hdrs = dict(headers or {})
        data = body.encode("utf-8") if body else None
        if data and not any(k.lower() == "content-type" for k in hdrs):
            hdrs["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method.upper())
        audit("http_request", f"{method} {url}")
        try:
            with urllib.request.urlopen(req, timeout=max(1, min(timeout, 120))) as r:
                raw, status, rh = r.read(), r.status, dict(r.headers)
        except urllib.error.HTTPError as e:
            raw, status, rh = e.read(), e.code, dict(e.headers)
        text = decode_bytes(raw)
        try:
            text = json.dumps(json.loads(text), ensure_ascii=False, indent=2)
        except ValueError:
            pass
        keep = {k: v for k, v in rh.items() if k.lower() in ("content-type", "location", "set-cookie", "content-length")}
        return _cap(f"HTTP {status}\n{json.dumps(keep, ensure_ascii=False)}\n\n{text}")
    except Exception as e:
        return f"错误: {e}"


DEFAULT_PORTS = [80, 82, 3000, 3306, 5173, 6379, 8000, 8080, 8088, 8090, 9000, 54321]


@mcp.tool(annotations=RO)
def inspect_ports(ports: list[int] | None = None) -> str:
    """查看本机端口监听状态与占用进程。不传 ports 则检查常见开发端口。"""
    try:
        ports = ports or DEFAULT_PORTS
        r = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, creationflags=NOWIN, timeout=15)
        listen = {}
        for line in decode_bytes(r.stdout or b"").splitlines():
            parts = line.split()
            if len(parts) >= 5 and parts[3].upper() == "LISTENING":
                port = int(parts[1].rsplit(":", 1)[1])
                listen.setdefault(port, parts[4])
        names = {}
        t = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, creationflags=NOWIN, timeout=15)
        for line in decode_bytes(t.stdout or b"").splitlines():
            c = [x.strip('"') for x in line.split('","')]
            if len(c) >= 2:
                names[c[1].strip('"')] = c[0].strip('"')
        rows = []
        for p in ports:
            if p in listen:
                rows.append(f":{p:<6} LISTEN  pid={listen[p]}  {names.get(listen[p], '?')}")
            else:
                rows.append(f":{p:<6} 空闲")
        return "\n".join(rows)
    except Exception as e:
        return f"错误: {e}"


if __name__ == "__main__":
    mcp.run(transport="stdio")
