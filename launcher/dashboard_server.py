"""Gemini-VibeStudio 本地安全控制中心微服务端（127.0.0.1，Bearer Token + Origin 校验）。"""
import asyncio
import base64
from contextlib import asynccontextmanager
import ctypes
from ctypes import wintypes
import datetime
import html
import json
import os
import pathlib
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.parse

import uvicorn
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.routing import Route

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("STUDIO_ROOT", str(ROOT))
sys.path.insert(0, str(ROOT / "mcp" / "common"))
sys.path.insert(0, str(ROOT / "launcher"))

import render_config  # noqa: E402
import workspace as W  # noqa: E402
from audit import audit  # noqa: E402
from gitutil import create_stash_snapshot, is_repo, run_git  # noqa: E402
from paths import (  # noqa: E402
    CONFIG_DIR,
    LOG_DIR,
    RUNTIME_DIR,
    STATE_DIR,
    ensure_default_config,
    load_json,
    save_json,
    studio_config,
)
from sandbox import decode_bytes  # noqa: E402

UI_DIR = ROOT / "launcher" / "ui"
REG_FILE = ensure_default_config("mcp-registry.json")
POLICY_FILE = CONFIG_DIR / "policy.json"
STUDIO_FILE = ensure_default_config("studio.json")
TPL_FILE = CONFIG_DIR / "connector-templates.json"
SESSION_FILE = STATE_DIR / "dashboard.session.json"
RUNTIME_MCP_FILE = STATE_DIR / "mcp-config.runtime.json"
CK_FILE = STATE_DIR / "checkpoints.json"

NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
CUSTOM_INSTRUCTIONS = """- 全程使用简体中文回复，代码标识符/文件路径/命令保持原文。
- 任何新对话开始时，第一轮必须先调用 core-coder.get_project_context() 获取当前工作区上下文与工程纪律，严禁猜路径。
- 大文件先用 core-coder.file_outline 看行号，多文件用 core-coder.read_files 批量读以省额度。
- 改码优先 core-coder.edit_file，大改前先调 core-exec.git_checkpoint(action="create") 留快照。
- 运行构建/测试/Git 时优先在 core-exec.run_command 中加 rtk 前缀压缩输出。"""
_LOCAL_ORIGINS = {"127.0.0.1", "localhost", ""}


def _port_open(port: int, timeout: float = 0.25) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _find_node():
    n = shutil.which("node")
    if n:
        return n
    cand = RUNTIME_DIR / "node" / "node.exe"
    return str(cand) if cand.is_file() else None


def _find_browser():
    cfg = studio_config().get("browser", {}).get("executable", "")
    cands = [cfg] if cfg else []
    cands += [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for c in cands:
        if c and pathlib.Path(c).is_file():
            return c
    return None


def _extension_loaded() -> bool:
    d = ROOT / "profile" / "Default"
    for n in ("Preferences", "Secure Preferences"):
        p = d / n
        if p.is_file():
            try:
                if "mcp-superassistant-g" in p.read_text(encoding="utf-8", errors="ignore"):
                    return True
            except OSError:
                pass
    return False


def _expected_runtime_servers() -> dict:
    reg = load_json(REG_FILE, {"servers": []})
    return render_config.build_runtime_servers(reg)


def _is_mcp_dirty() -> bool:
    if not RUNTIME_MCP_FILE.is_file():
        return True
    cur = load_json(RUNTIME_MCP_FILE, {}).get("mcpServers", {})
    return cur != _expected_runtime_servers()


def _copy_clipboard(text: str) -> None:
    pre = "[Console]::InputEncoding=[Text.Encoding]::UTF8;"
    subprocess.run(
        ["powershell.exe", "-STA", "-NoProfile", "-NonInteractive", "-Command", pre + "Set-Clipboard -Value ([Console]::In.ReadToEnd())"],
        input=text.encode("utf-8"),
        capture_output=True,
        timeout=15,
        creationflags=NOWIN,
    )


def _maximize_gemini_windows() -> bool:
    """用 Win32 ShowWindow(SW_MAXIMIZE=3) 确保已打开的 Gemini 独立窗口最大化（无视旧 Profile 记忆尺寸）。"""
    if os.name != "nt":
        return False
    u32 = ctypes.windll.user32
    hit = [False]
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _cb(hwnd, _lp):
        if not u32.IsWindowVisible(hwnd):
            return True
        cls = ctypes.create_unicode_buffer(64)
        u32.GetClassNameW(hwnd, cls, 64)
        if cls.value != "Chrome_WidgetWin_1":
            return True
        n = u32.GetWindowTextLengthW(hwnd)
        if n <= 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        u32.GetWindowTextW(hwnd, buf, n + 1)
        title = buf.value
        if "Gemini" in title and "Gemini-VibeStudio" not in title:
            u32.ShowWindow(hwnd, 3)  # SW_MAXIMIZE
            hit[0] = True
        return True

    try:
        u32.EnumWindows(WNDENUMPROC(_cb), 0)
    except Exception:
        pass
    return hit[0]


async def _maximize_gemini_window_soon() -> None:
    for _ in range(12):
        await asyncio.sleep(0.3)
        if _maximize_gemini_windows():
            return


class ProxyManager:
    """统一管理本地 mcp-superassistant-proxy 子进程树。"""

    def __init__(self):
        self.proc = None
        self._out_f = None
        self._err_f = None

    def proxy_cfg(self) -> dict:
        return studio_config().get("proxy", {"host": "127.0.0.1", "port": 33006, "path": "/mcp"})

    def is_running(self) -> bool:
        return _port_open(int(self.proxy_cfg().get("port", 33006)))

    def url(self) -> str:
        c = self.proxy_cfg()
        return f"http://{c.get('host', '127.0.0.1')}:{c.get('port', 33006)}{c.get('path', '/mcp')}"

    def start(self) -> dict:
        port = int(self.proxy_cfg().get("port", 33006))
        if _port_open(port):
            return {"ok": True, "running": True, "port": port, "message": "Proxy 已在运行"}
        render_config.render()
        node = _find_node()
        if not node:
            return {"ok": False, "error": "未找到 Node.js"}
        entry = ROOT / "proxy" / "node_modules" / "@srbhptl39" / "mcp-superassistant-proxy" / "dist" / "index.js"
        if not entry.is_file():
            return {"ok": False, "error": "未找到本地 Proxy 依赖，请运行 doctor.ps1"}
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        self._close_logs()
        self._out_f = open(LOG_DIR / "proxy.log", "ab")
        self._err_f = open(LOG_DIR / "proxy.err.log", "ab")
        args = [
            node, str(entry),
            "--config", str(RUNTIME_MCP_FILE),
            "--outputTransport", "streamableHttp",
            "--port", str(port),
            "--host", "127.0.0.1",
            "--healthEndpoint", "/health",
        ]
        self.proc = subprocess.Popen(
            args, cwd=str(ROOT / "proxy"), stdin=subprocess.DEVNULL,
            stdout=self._out_f, stderr=self._err_f,
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | NOWIN,
        )
        return {"ok": True, "pid": self.proc.pid, "port": port}

    def _close_logs(self):
        for f in (self._out_f, self._err_f):
            if f:
                try:
                    f.close()
                except OSError:
                    pass
        self._out_f = self._err_f = None

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            subprocess.run(["taskkill", "/PID", str(self.proc.pid), "/T", "/F"], capture_output=True, creationflags=NOWIN, timeout=15)
        self.proc = None
        self._close_logs()

    async def restart(self) -> dict:
        self.stop()
        await asyncio.sleep(0.5)
        res = self.start()
        if not res.get("ok"):
            return res
        port = int(self.proxy_cfg().get("port", 33006))
        for _ in range(40):
            if _port_open(port):
                return {"ok": True, "running": True, "url": self.url()}
            await asyncio.sleep(0.25)
        return {"ok": True, "running": False, "url": self.url(), "message": "Proxy 仍在启动中"}


def _env_summary() -> dict:
    chrome = _find_browser()
    word_ok = False
    try:
        r = subprocess.run(["powershell.exe", "-NoProfile", "-Command", "[bool][Type]::GetTypeFromProgID('Word.Application')"],
                           capture_output=True, timeout=5, creationflags=NOWIN)
        word_ok = b"True" in (r.stdout or b"")
    except Exception:
        pass
    return {
        "python": (ROOT / ".venv" / "Scripts" / "python.exe").is_file(),
        "node": bool(_find_node()),
        "rtk": (RUNTIME_DIR / "rtk.exe").is_file(),
        "extension": (ROOT / "extensions" / "mcp-superassistant-g" / "manifest.json").is_file(),
        "chrome": bool(chrome),
        "git": bool(shutil.which("git")),
        "word_com": word_ok,
        "ksql": bool(shutil.which("ksql")),
        "mysql": bool(shutil.which("mysql")),
        "redis_cli": bool(shutil.which("redis-cli")),
    }


def _env_summary_fast() -> dict:
    """不启动 PowerShell 进程，瞬间返回环境指标。"""
    return {
        "python": (ROOT / ".venv" / "Scripts" / "python.exe").is_file(),
        "node": bool(_find_node()),
        "rtk": (RUNTIME_DIR / "rtk.exe").is_file(),
        "extension": (ROOT / "extensions" / "mcp-superassistant-g" / "manifest.json").is_file(),
        "chrome": bool(_find_browser()),
        "git": bool(shutil.which("git")),
        "ksql": bool(shutil.which("ksql")),
        "mysql": bool(shutil.which("mysql")),
        "redis_cli": bool(shutil.which("redis-cli")),
    }


def _json_err(msg: str, status: int = 400):
    return JSONResponse({"ok": False, "error": msg}, status_code=status)


def create_app(token: str = None, manage_proxy: bool = True):
    ensure_default_config("studio.json")
    ensure_default_config("mcp-registry.json")
    tok = token or secrets.token_urlsafe(24)
    pm = ProxyManager()
    shutdown_cb = None

    class SecurityMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request: Request, call_next):
            path = request.url.path
            origin = request.headers.get("origin")
            if origin:
                host = urllib.parse.urlparse(origin).hostname or ""
                if host not in _LOCAL_ORIGINS:
                    return _json_err("禁止跨源访问", 403)
            if path.startswith("/api/") and path != "/api/health":
                if not secrets.compare_digest(request.headers.get("x-studio-token", ""), tok):
                    return _json_err("未授权访问", 401)
            return await call_next(request)

    async def index(request: Request):
        qtok = request.query_params.get("token", "")
        if not qtok or not secrets.compare_digest(qtok, tok):
            return HTMLResponse("<h3>未授权访问 Gemini-VibeStudio 控制中心</h3><p>请通过桌面图标或系统托盘打开控制面板。</p>", status_code=401)
        raw = (UI_DIR / "index.html").read_text(encoding="utf-8")
        return HTMLResponse(raw.replace("__STUDIO_TOKEN__", html.escape(tok)))

    async def static_css(request: Request):
        return FileResponse(UI_DIR / "app.css", media_type="text/css")

    async def static_js(request: Request):
        return FileResponse(UI_DIR / "app.js", media_type="application/javascript")

    async def api_health(request: Request):
        return JSONResponse({"ok": True, "proxy_running": pm.is_running()})

    async def api_overview(request: Request):
        pol = load_json(POLICY_FILE, {})
        stu = studio_config()
        ws = W.list_all(with_meta=False)
        reg = load_json(REG_FILE, {"servers": []}).get("servers", [])
        return JSONResponse({
            "ok": True,
            "proxy": {"running": pm.is_running(), "url": pm.url(), "dirty": _is_mcp_dirty(),
                      "enabled_servers": sum(1 for s in reg if s.get("enabled")), "total_servers": len(reg)},
            "policy": {"mode": pol.get("mode", "safe"), "inject_workflow_rules": stu.get("inject_workflow_rules", True)},
            "workspaces": ws,
            "env": _env_summary_fast(),
            "extension_loaded": _extension_loaded(),
            "custom_instructions": CUSTOM_INSTRUCTIONS,
        })

    async def api_proxy_restart(request: Request):
        return JSONResponse(await pm.restart())

    async def api_gemini_open(request: Request):
        body = await request.json() if await request.body() else {}
        force = bool(body.get("force_guide"))
        browser = _find_browser()
        if not browser:
            return _json_err("未找到 Chrome 或 Edge")
        cfg = studio_config().get("browser", {})
        profile = ROOT / cfg.get("profile_dir", "profile")
        profile.mkdir(parents=True, exist_ok=True)
        app_url = cfg.get("app_url", "https://gemini.google.com")
        common = [f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check", "--start-maximized"]
        if force or not _extension_loaded():
            ext_dir = str(ROOT / "extensions" / "mcp-superassistant-g")
            try:
                _copy_clipboard(ext_dir)
            except Exception:
                pass
            subprocess.Popen([browser, *common, "chrome://extensions", app_url], creationflags=NOWIN)
            asyncio.create_task(_maximize_gemini_window_soon())
            return JSONResponse({"ok": True, "guide": True, "ext_dir": ext_dir, "proxy_url": pm.url()})
        subprocess.Popen([browser, *common, f"--app={app_url}"], creationflags=NOWIN)
        asyncio.create_task(_maximize_gemini_window_soon())
        return JSONResponse({"ok": True, "guide": False})

    async def api_clipboard_copy(request: Request):
        b = await request.json()
        txt = str(b.get("text", ""))
        await asyncio.to_thread(_copy_clipboard, txt)
        return JSONResponse({"ok": True})

    async def api_dialog_folder(request: Request):
        ps1 = ROOT / "launcher" / "pick_folder.ps1"
        r = await asyncio.to_thread(
            subprocess.run,
            ["powershell.exe", "-STA", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", str(ps1)],
            capture_output=True, timeout=180, creationflags=NOWIN,
        )
        b64 = decode_bytes(r.stdout or b"").strip()
        if not b64:
            return JSONResponse({"ok": True, "cancelled": True, "path": ""})
        try:
            path = base64.b64decode(b64).decode("utf-8")
        except Exception:
            path = ""
        return JSONResponse({"ok": True, "cancelled": not bool(path), "path": path})

    async def api_policy_set(request: Request):
        b = await request.json()
        if "mode" in b:
            if b["mode"] not in ("safe", "turbo"):
                return _json_err("mode 必须为 safe 或 turbo")
            p = load_json(POLICY_FILE, {})
            p["mode"] = b["mode"]
            save_json(POLICY_FILE, p)
        if "inject_workflow_rules" in b:
            s = studio_config()
            s["inject_workflow_rules"] = bool(b["inject_workflow_rules"])
            save_json(STUDIO_FILE, s)
        return JSONResponse({"ok": True, "mode": load_json(POLICY_FILE, {}).get("mode", "safe"),
                             "inject_workflow_rules": studio_config().get("inject_workflow_rules", True)})

    # ---------------- 工作区 API ----------------
    async def api_ws_list(request: Request):
        return JSONResponse({"ok": True, **W.list_all(with_meta=True)})

    async def api_ws_add(request: Request):
        try:
            b = await request.json()
            res = W.auto_register(str(b.get("path", "")), str(b.get("alias", "")), auto_mount=True)
            return JSONResponse({"ok": True, **res, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_toggle(request: Request):
        try:
            b = await request.json()
            alias = str(b.get("alias", ""))
            mounted = bool(b.get("mounted"))
            act = W.mount([alias]) if mounted else W.unmount([alias])
            return JSONResponse({"ok": True, **act, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_primary(request: Request):
        try:
            b = await request.json()
            act = W.switch_primary(str(b.get("alias", "")))
            return JSONResponse({"ok": True, **act, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_rename(request: Request):
        try:
            b = await request.json()
            res = W.rename_workspace(str(b.get("old_alias", "")), str(b.get("new_alias", "")))
            return JSONResponse({"ok": True, **res, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_remove(request: Request):
        try:
            b = await request.json()
            res = W.unregister(str(b.get("alias", "")))
            return JSONResponse({"ok": True, **res, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_open_folder(request: Request):
        try:
            b = await request.json()
            p = W.ws_path(str(b.get("alias", "")))
            if not p.is_dir():
                return _json_err(f"目录不存在: {p}")
            subprocess.Popen(["explorer.exe", str(p)], creationflags=NOWIN)
            return JSONResponse({"ok": True})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_preset_apply(request: Request):
        try:
            b = await request.json()
            act = W.apply_preset(str(b.get("name", "")))
            return JSONResponse({"ok": True, **act, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_preset_save(request: Request):
        try:
            b = await request.json()
            aliases = b.get("aliases") or W._active()["mounted"]
            res = W.save_preset(str(b.get("name", "")), aliases)
            return JSONResponse({"ok": True, **res, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    async def api_ws_preset_delete(request: Request):
        try:
            b = await request.json()
            W.delete_preset(str(b.get("name", "")))
            return JSONResponse({"ok": True, **W.list_all(with_meta=True)})
        except Exception as e:
            return _json_err(str(e))

    # ---------------- MCP 与连接器 API ----------------
    async def api_mcp_list(request: Request):
        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        return JSONResponse({"ok": True, "servers": reg.get("servers", []), "dirty": _is_mcp_dirty()})

    async def api_mcp_templates(request: Request):
        return JSONResponse({"ok": True, "templates": load_json(TPL_FILE, {}).get("templates", [])})

    async def api_mcp_toggle(request: Request):
        b = await request.json()
        sid, en = str(b.get("id", "")), bool(b.get("enabled"))
        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        hit = False
        for s in reg.get("servers", []):
            if s.get("id") == sid:
                s["enabled"] = en
                hit = True
        if not hit:
            return _json_err("未找到该模块", 404)
        save_json(REG_FILE, reg)
        return JSONResponse({"ok": True, "servers": reg["servers"], "dirty": _is_mcp_dirty()})

    async def api_mcp_upsert(request: Request):
        item = await request.json()
        sid = str(item.get("id", "")).strip()
        if not sid or not item.get("transport"):
            return _json_err("id 与 transport 不能为空")
        if item.get("transport") == "url" and not str(item.get("url", "")).strip():
            return _json_err("HTTP 类型必须填写 URL")
        if item.get("transport") == "stdio" and not str(item.get("command", "")).strip():
            return _json_err("STDIO 类型必须填写 command")
        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        item.setdefault("category", "connector")
        item.setdefault("enabled", False)
        servers = reg.setdefault("servers", [])
        for i, s in enumerate(servers):
            if s["id"] == sid:
                if s.get("category") == "core":
                    item["category"] = "core"
                servers[i] = item
                break
        else:
            servers.append(item)
        save_json(REG_FILE, reg)
        return JSONResponse({"ok": True, "servers": servers, "dirty": _is_mcp_dirty()})

    async def api_mcp_delete(request: Request):
        b = await request.json()
        sid = str(b.get("id", ""))
        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        tgt = next((s for s in reg.get("servers", []) if s["id"] == sid), None)
        if not tgt:
            return _json_err("模块不存在", 404)
        if tgt.get("category") == "core":
            return _json_err("core 核心模块不允许删除")
        reg["servers"] = [s for s in reg["servers"] if s["id"] != sid]
        save_json(REG_FILE, reg)
        return JSONResponse({"ok": True, "servers": reg["servers"], "dirty": _is_mcp_dirty()})

    def _slug_mcp_id(raw_id: str, fallback: str = "conn-mcp") -> str:
        s = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(raw_id or "").strip()).strip("-_").lower()
        return s or fallback

    def _guess_mcp_id_from_entry(entry: dict, existing_ids: set[str]) -> str:
        cmd = str(entry.get("command") or "").strip()
        args = entry.get("args") if isinstance(entry.get("args"), list) else []
        cand = ""
        for a in args:
            sa = str(a or "").strip()
            if not sa or sa.startswith("-"):
                continue
            pkg = sa.split("@")[0] if sa.count("@") >= 2 else sa
            tail = pkg.split("/")[-1].replace("server-", "").replace("mcp-", "").replace("-mcp", "")
            cand = _slug_mcp_id(tail, "")
            if cand:
                break
        if not cand and entry.get("url"):
            try:
                host = urllib.parse.urlparse(str(entry["url"])).hostname or ""
                cand = _slug_mcp_id(host.replace(".", "-"), "")
            except Exception:
                cand = ""
        if not cand and cmd:
            cand = _slug_mcp_id(pathlib.Path(cmd).stem, "")
        base = f"conn-{cand}" if cand and not cand.startswith("conn-") else (cand or "conn-mcp")
        if base not in existing_ids:
            return base
        idx = 2
        while f"{base}-{idx}" in existing_ids:
            idx += 1
        return f"{base}-{idx}"

    def _normalize_mcp_entry(sid: str, raw: dict, *, name: str = "", desc: str = "", category: str = "connector", enabled: bool = False) -> dict | None:
        if not isinstance(raw, dict):
            return None
        url_val = str(raw.get("url") or raw.get("serverUrl") or raw.get("httpUrl") or "").strip()
        cmd_val = str(raw.get("command") or "").strip()
        item = {
            "id": sid,
            "name": str(name or raw.get("name") or sid).strip() or sid,
            "category": category if category in ("core", "builtin-ext", "connector") else "connector",
            "enabled": bool(enabled),
            "description": str(desc or raw.get("description") or "").strip(),
        }
        if url_val:
            hdrs = raw.get("headers") if isinstance(raw.get("headers"), dict) else {}
            item.update({
                "transport": "url",
                "url": url_val,
                "headers": {str(k): str(v) for k, v in hdrs.items()},
            })
            if not item["description"]:
                item["description"] = f"HTTP / SSE 连接器 ({url_val})"
            return item
        if cmd_val:
            raw_args = raw.get("args") if isinstance(raw.get("args"), list) else []
            raw_env = raw.get("env") if isinstance(raw.get("env"), dict) else {}
            item.update({
                "transport": "stdio",
                "command": cmd_val,
                "args": [str(a) for a in raw_args],
                "env": {str(k): str(v) for k, v in raw_env.items()},
            })
            if not item["description"]:
                item["description"] = f"STDIO 服务: {cmd_val} {' '.join(item['args'][:3])}".strip()
            return item
        return None

    def _parse_mcp_json_entries(raw_obj, default_id: str = "", default_name: str = "") -> list[tuple[str, dict]]:
        if not isinstance(raw_obj, dict):
            raise ValueError("JSON 顶层必须是对象（如 {\"mcpServers\": {...}}）")
        if isinstance(raw_obj.get("mcpServers"), dict):
            mapping = raw_obj["mcpServers"]
        elif isinstance(raw_obj.get("servers"), dict):
            mapping = raw_obj["servers"]
        elif any(k in raw_obj for k in ("command", "url", "serverUrl", "httpUrl")):
            key = _slug_mcp_id(default_id, "") if default_id else ""
            mapping = {key or "__auto__": raw_obj}
        else:
            mapping = raw_obj
        out = []
        for k, v in mapping.items():
            if not isinstance(v, dict):
                continue
            if not any(f in v for f in ("command", "url", "serverUrl", "httpUrl")):
                continue
            raw_key = "" if k == "__auto__" else str(k)
            out.append((raw_key, v))
        if not out:
            raise ValueError("未在 JSON 中识别到有效的 MCP 服务定义（需包含 command 或 url）")
        return out

    def _is_self_or_conflict_mcp(name: str, cfg: dict) -> bool:
        nm = str(name or "").strip().lower()
        if "agy-memory" in nm or "vibe-studio" in nm or "vibestudio" in nm:
            return True
        url_val = str((cfg or {}).get("url") or (cfg or {}).get("serverUrl") or (cfg or {}).get("httpUrl") or "").lower()
        if ("127.0.0.1:33006" in url_val or "localhost:33006" in url_val) and "/mcp" in url_val:
            return True
        return False

    def _ecosystem_source_defs(home_dir: pathlib.Path | None = None) -> list[tuple[str, str, pathlib.Path, str]]:
        home = home_dir or pathlib.Path.home()
        return [
            ("workbuddy", "WorkBuddy", home / ".workbuddy" / "mcp.json", "wb-"),
            ("codebuddy", "CodeBuddy (VS Code)", home / ".codebuddy" / "mcp.json", "cb-"),
            ("cursor", "Cursor", home / ".cursor" / "mcp.json", "cur-"),
            ("antigravity", "Antigravity", home / ".gemini" / "antigravity" / "mcp_config.json", "agy-"),
        ]

    def _inspect_ecosystem_sources(home_dir: pathlib.Path | None = None) -> list[dict]:
        rows = []
        for src_id, label, cfg_path, _prefix in _ecosystem_source_defs(home_dir):
            exists = cfg_path.is_file()
            count = 0
            if exists:
                src = load_json(cfg_path, {}).get("mcpServers", {})
                if isinstance(src, dict):
                    for name, cfg in src.items():
                        if isinstance(cfg, dict) and not _is_self_or_conflict_mcp(name, cfg):
                            if any(f in cfg for f in ("command", "url", "serverUrl", "httpUrl")):
                                count += 1
            rows.append({
                "id": src_id,
                "label": label,
                "path": str(cfg_path),
                "exists": exists,
                "count": count,
            })
        return rows

    async def api_mcp_import_json(request: Request):
        try:
            b = await request.json()
        except Exception:
            return _json_err("请求体格式错误")
        raw_text = str(b.get("json_text") or "").strip()
        if not raw_text:
            return _json_err("请先粘贴 MCP JSON 配置")
        try:
            raw_obj = json.loads(raw_text)
        except Exception as e:
            return _json_err(f"JSON 语法有误：{e}")
        try:
            parsed_entries = _parse_mcp_json_entries(
                raw_obj,
                default_id=str(b.get("id") or "").strip(),
                default_name=str(b.get("name") or "").strip(),
            )
        except ValueError as e:
            return _json_err(str(e))

        overwrite = bool(b.get("overwrite", False))
        enabled = bool(b.get("enabled", True))
        custom_name = str(b.get("name") or "").strip()

        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        servers = reg.setdefault("servers", [])
        by_id = {s["id"]: i for i, s in enumerate(servers)}
        existing_ids = set(by_id.keys())

        added, updated, skipped = [], [], []
        for raw_key, cfg in parsed_entries:
            sid = _slug_mcp_id(raw_key, "") if raw_key else _guess_mcp_id_from_entry(cfg, existing_ids)
            disp_name = custom_name if (len(parsed_entries) == 1 and custom_name) else (raw_key or sid)
            item = _normalize_mcp_entry(sid, cfg, name=disp_name, category="connector", enabled=enabled)
            if not item:
                continue
            if sid in by_id:
                cur = servers[by_id[sid]]
                if cur.get("category") == "core":
                    skipped.append(sid)
                    continue
                if not overwrite:
                    skipped.append(sid)
                    continue
                servers[by_id[sid]] = item
                updated.append(sid)
            else:
                by_id[sid] = len(servers)
                existing_ids.add(sid)
                servers.append(item)
                added.append(sid)

        if not added and not updated and not skipped:
            return _json_err("未发现可导入的有效服务（需包含 command 或 url）")

        save_json(REG_FILE, reg)
        return JSONResponse({
            "ok": True,
            "added": added,
            "updated": updated,
            "skipped": skipped,
            "servers": servers,
            "dirty": _is_mcp_dirty(),
        })

    async def api_mcp_ecosystem_sources(request: Request):
        return JSONResponse({"ok": True, "sources": _inspect_ecosystem_sources()})

    async def api_mcp_import_ecosystem(request: Request):
        try:
            b = await request.json()
        except Exception:
            b = {}
        target = str((b or {}).get("source") or "all").strip().lower()
        all_defs = _ecosystem_source_defs()
        if target and target != "all":
            defs = [d for d in all_defs if d[0] == target]
            if not defs:
                return _json_err(f"不支持的导入来源：{target}")
        else:
            defs = all_defs

        found = [(sid, label, p, prefix) for sid, label, p, prefix in defs if p.is_file()]
        if not found:
            searched = " 或 ".join(str(p) for _, _, p, _ in defs)
            return _json_err(f"未找到配置文件：{searched}")

        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        servers = reg.setdefault("servers", [])
        ids = {s["id"] for s in servers}
        added, skipped, imported_sources = [], [], []
        for _src_id, label, p, prefix in found:
            src = load_json(p, {}).get("mcpServers", {})
            if not isinstance(src, dict):
                continue
            imported_sources.append(label)
            for name, cfg in src.items():
                if not isinstance(cfg, dict) or _is_self_or_conflict_mcp(name, cfg):
                    continue
                sid = f"{prefix}{_slug_mcp_id(name, 'mcp')}"
                if sid in ids:
                    skipped.append(sid)
                    continue
                item = _normalize_mcp_entry(
                    sid,
                    cfg,
                    name=f"{label}: {name}",
                    desc=f"从 {label} 导入",
                    category="connector",
                    enabled=False,
                )
                if not item:
                    continue
                servers.append(item)
                ids.add(sid)
                added.append(sid)

        save_json(REG_FILE, reg)
        return JSONResponse({
            "ok": True,
            "added": added,
            "skipped": skipped,
            "sources": imported_sources,
            "servers": servers,
            "dirty": _is_mcp_dirty(),
        })

    async def api_mcp_import_wb(request: Request):
        home = pathlib.Path.home()
        sources = [
            ("WorkBuddy", home / ".workbuddy" / "mcp.json", "wb-"),
            ("CodeBuddy (VS Code)", home / ".codebuddy" / "mcp.json", "cb-"),
        ]
        found_files = [(label, p, prefix) for label, p, prefix in sources if p.is_file()]
        if not found_files:
            searched = " 或 ".join(str(p) for _, p, _ in sources)
            return _json_err(f"未找到 {searched}")
        reg = load_json(REG_FILE, {"version": 1, "servers": []})
        ids = {s["id"] for s in reg["servers"]}
        added = []
        imported_sources = []
        for label, p, prefix in found_files:
            src = load_json(p, {}).get("mcpServers", {})
            if not isinstance(src, dict):
                continue
            imported_sources.append(label)
            for name, v in src.items():
                if not isinstance(v, dict):
                    continue
                sid = f"{prefix}{name}"
                if sid in ids:
                    continue
                item = {
                    "id": sid,
                    "name": f"{label}: {name}",
                    "category": "connector",
                    "enabled": False,
                    "description": f"从 {label} 导入",
                }
                if v.get("url"):
                    item.update({"transport": "url", "url": v["url"], "headers": v.get("headers", {})})
                else:
                    item.update({"transport": "stdio", "command": v.get("command", ""), "args": v.get("args", []), "env": v.get("env", {})})
                reg["servers"].append(item)
                ids.add(sid)
                added.append(sid)
        save_json(REG_FILE, reg)
        return JSONResponse({
            "ok": True,
            "added": added,
            "sources": imported_sources,
            "servers": reg["servers"],
            "dirty": _is_mcp_dirty(),
        })

    # ---------------- 日志 / 迁移 / 运维 API ----------------
    _LOG_MAP = {
        "audit": LOG_DIR / "audit.log",
        "proxy": LOG_DIR / "proxy.log",
        "proxy_err": LOG_DIR / "proxy.err.log",
        "launcher": LOG_DIR / "launcher.log",
    }

    async def api_logs(request: Request):
        src = request.query_params.get("source", "audit")
        q = request.query_params.get("q", "").strip().lower()
        tail = max(20, min(int(request.query_params.get("tail", 200)), 1000))
        p = _LOG_MAP.get(src)
        if not p or not p.is_file():
            return JSONResponse({"ok": True, "lines": [], "exists": False})
        lines = decode_bytes(p.read_bytes()).splitlines()
        if q:
            lines = [ln for ln in lines if q in ln.lower()]
        return JSONResponse({"ok": True, "lines": lines[-tail:], "total": len(lines), "exists": True})

    async def api_logs_clear(request: Request):
        b = await request.json()
        p = _LOG_MAP.get(str(b.get("source", "")))
        if p and p.is_file():
            p.write_text("", encoding="utf-8")
        return JSONResponse({"ok": True})

    def _checkpoints_payload() -> dict:
        mounted = W.mounted_paths()
        git_ws = [a for a, p in mounted.items() if is_repo(p)]
        return {
            "ok": True,
            "checkpoints": load_json(CK_FILE, {}),
            "git_workspaces": git_ws,
            "primary": W.primary_alias(),
        }

    async def api_checkpoints(request: Request):
        return JSONResponse(_checkpoints_payload())

    async def api_checkpoints_create(request: Request):
        b = await request.json()
        alias = str(b.get("workspace") or W.primary_alias())
        msg = str(b.get("message", "")).strip() or "手动安全快照"
        mounted = W.mounted_paths()
        if alias not in mounted:
            return _json_err(f"工作区 '{alias}' 未挂载")
        root = mounted[alias]
        if not is_repo(root):
            return _json_err(f"@{alias} 不是 Git 仓库")
        h = await asyncio.to_thread(create_stash_snapshot, root, msg)
        if not h:
            return _json_err("工作区当前没有未提交的改动，无需创建快照")
        await asyncio.to_thread(run_git, root, ["update-ref", f"refs/vibe-checkpoints/{h[:12]}", h])
        data = load_json(CK_FILE, {})
        lst = data.get(alias, [])
        lst.append({
            "id": h[:12],
            "full": h,
            "time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "message": msg,
        })
        data[alias] = lst[-30:]
        save_json(CK_FILE, data)
        audit("ui_checkpoint_create", f"@{alias} {h[:12]} {msg}")
        return JSONResponse({"created": h[:12], **_checkpoints_payload()})

    def _find_ck(alias: str, cid: str):
        mounted = W.mounted_paths()
        if alias not in mounted:
            raise ValueError(f"工作区 '{alias}' 未挂载")
        root = mounted[alias]
        if not is_repo(root):
            raise ValueError(f"@{alias} 不是 Git 仓库")
        data = load_json(CK_FILE, {})
        lst = data.get(alias, [])
        ck = next((c for c in lst if c["id"] == cid), None)
        if not ck:
            raise ValueError(f"未找到快照 {cid}")
        return root, data, lst, ck

    async def api_checkpoints_diff(request: Request):
        try:
            b = await request.json()
            root, _, _, ck = _find_ck(str(b.get("workspace", "")), str(b.get("id", "")))
            stat = await asyncio.to_thread(run_git, root, ["diff", "--stat", ck["full"]])
            diff = await asyncio.to_thread(run_git, root, ["diff", ck["full"]])
            if len(diff) > 30000:
                diff = diff[:30000] + "\n... [差异过长，已截断前 30000 字符]"
            return JSONResponse({"ok": True, "id": ck["id"], "stat": stat, "diff": diff})
        except Exception as e:
            return _json_err(str(e))

    async def api_checkpoints_restore(request: Request):
        try:
            b = await request.json()
            alias = str(b.get("workspace", ""))
            cid = str(b.get("id", ""))
            root, data, lst, ck = _find_ck(alias, cid)
            pre = await asyncio.to_thread(create_stash_snapshot, root, "pre-restore")
            if pre:
                await asyncio.to_thread(run_git, root, ["update-ref", f"refs/vibe-checkpoints/{pre[:12]}", pre])
                lst.append({
                    "id": pre[:12],
                    "full": pre,
                    "time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    "message": f"恢复 {cid} 前自动备份",
                })
                data[alias] = lst[-30:]
                save_json(CK_FILE, data)
            await asyncio.to_thread(run_git, root, ["checkout", ck["full"], "--", "."])
            audit("ui_checkpoint_restore", f"@{alias} {cid}")
            return JSONResponse({"restored": cid, "backup": pre[:12] if pre else "", **_checkpoints_payload()})
        except Exception as e:
            return _json_err(str(e))

    async def api_checkpoints_delete(request: Request):
        b = await request.json()
        alias = str(b.get("workspace", ""))
        cid = str(b.get("id", ""))
        data = load_json(CK_FILE, {})
        lst = data.get(alias, [])
        new_lst = [c for c in lst if c.get("id") != cid]
        if new_lst:
            data[alias] = new_lst
        else:
            data.pop(alias, None)
        save_json(CK_FILE, data)
        mounted = W.mounted_paths()
        if alias in mounted and is_repo(mounted[alias]):
            await asyncio.to_thread(run_git, mounted[alias], ["update-ref", "-d", f"refs/vibe-checkpoints/{cid}"])
        return JSONResponse(_checkpoints_payload())

    async def api_export_mcp(request: Request):
        o = render_config.render()["mcpServers"]
        d = STATE_DIR / "exported"
        d.mkdir(parents=True, exist_ok=True)
        agy_o = {k: v for k, v in o.items() if k != "ext-agy-memory"}
        excluded_agy = [k for k in o if k not in agy_o]
        save_json(d / "workbuddy-mcp.json", {"mcpServers": o})
        save_json(d / "antigravity-mcp.json", {"mcpServers": agy_o})
        return JSONResponse({
            "ok": True,
            "dir": str(d),
            "servers": list(o),
            "antigravity_servers": list(agy_o),
            "excluded_for_antigravity": excluded_agy,
        })

    async def api_open_dir(request: Request):
        b = await request.json()
        m = {"logs": LOG_DIR, "config": CONFIG_DIR, "exported": STATE_DIR / "exported", "root": ROOT,
             "scripts": ROOT / "scripts"}
        d = m.get(str(b.get("target", "root")), ROOT)
        d.mkdir(parents=True, exist_ok=True)
        subprocess.Popen(["explorer.exe", str(d)], creationflags=NOWIN)
        return JSONResponse({"ok": True})

    async def api_doctor(request: Request):
        py = ROOT / ".venv" / "Scripts" / "python.exe"
        r = await asyncio.to_thread(
            subprocess.run,
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "scripts" / "doctor.ps1"), "-Fix:$false"],
            capture_output=True, timeout=60, creationflags=NOWIN,
        )
        return JSONResponse({"ok": r.returncode == 0, "output": decode_bytes(r.stdout or b"") + decode_bytes(r.stderr or b"")})

    async def api_pack(request: Request):
        r = await asyncio.to_thread(
            subprocess.run,
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "scripts" / "pack-portable.ps1")],
            capture_output=True, timeout=180, creationflags=NOWIN,
        )
        return JSONResponse({"ok": r.returncode == 0, "output": decode_bytes(r.stdout or b"") + decode_bytes(r.stderr or b"")})

    async def api_shutdown(request: Request):
        pm.stop()
        if shutdown_cb:
            shutdown_cb()
        return JSONResponse({"ok": True})

    routes = [
        Route("/", index),
        Route("/app.css", static_css),
        Route("/app.js", static_js),
        Route("/api/health", api_health),
        Route("/api/overview", api_overview),
        Route("/api/proxy/restart", api_proxy_restart, methods=["POST"]),
        Route("/api/gemini/open", api_gemini_open, methods=["POST"]),
        Route("/api/clipboard/copy", api_clipboard_copy, methods=["POST"]),
        Route("/api/dialog/folder", api_dialog_folder, methods=["POST"]),
        Route("/api/policy", api_policy_set, methods=["POST"]),
        Route("/api/workspaces", api_ws_list),
        Route("/api/workspaces/add", api_ws_add, methods=["POST"]),
        Route("/api/workspaces/toggle", api_ws_toggle, methods=["POST"]),
        Route("/api/workspaces/primary", api_ws_primary, methods=["POST"]),
        Route("/api/workspaces/rename", api_ws_rename, methods=["POST"]),
        Route("/api/workspaces/remove", api_ws_remove, methods=["POST"]),
        Route("/api/workspaces/open-folder", api_ws_open_folder, methods=["POST"]),
        Route("/api/workspaces/preset/apply", api_ws_preset_apply, methods=["POST"]),
        Route("/api/workspaces/preset/save", api_ws_preset_save, methods=["POST"]),
        Route("/api/workspaces/preset/delete", api_ws_preset_delete, methods=["POST"]),
        Route("/api/mcp/servers", api_mcp_list),
        Route("/api/mcp/templates", api_mcp_templates),
        Route("/api/mcp/toggle", api_mcp_toggle, methods=["POST"]),
        Route("/api/mcp/upsert", api_mcp_upsert, methods=["POST"]),
        Route("/api/mcp/delete", api_mcp_delete, methods=["POST"]),
        Route("/api/mcp/import-json", api_mcp_import_json, methods=["POST"]),
        Route("/api/mcp/ecosystem-sources", api_mcp_ecosystem_sources),
        Route("/api/mcp/import-ecosystem", api_mcp_import_ecosystem, methods=["POST"]),
        Route("/api/mcp/import-workbuddy", api_mcp_import_wb, methods=["POST"]),
        Route("/api/logs", api_logs),
        Route("/api/logs/clear", api_logs_clear, methods=["POST"]),
        Route("/api/checkpoints", api_checkpoints),
        Route("/api/checkpoints/create", api_checkpoints_create, methods=["POST"]),
        Route("/api/checkpoints/diff", api_checkpoints_diff, methods=["POST"]),
        Route("/api/checkpoints/restore", api_checkpoints_restore, methods=["POST"]),
        Route("/api/checkpoints/delete", api_checkpoints_delete, methods=["POST"]),
        Route("/api/tools/export-mcp", api_export_mcp, methods=["POST"]),
        Route("/api/tools/open-dir", api_open_dir, methods=["POST"]),
        Route("/api/tools/doctor", api_doctor, methods=["POST"]),
        Route("/api/tools/pack-portable", api_pack, methods=["POST"]),
        Route("/api/app/shutdown", api_shutdown, methods=["POST"]),
    ]

    @asynccontextmanager
    async def lifespan(app_inst: Starlette):
        if manage_proxy:
            pm.start()
        try:
            yield
        finally:
            if manage_proxy:
                pm.stop()

    app = Starlette(routes=routes, lifespan=lifespan)
    app.add_middleware(SecurityMiddleware)
    app.state.proxy_manager = pm
    app.state.set_shutdown = lambda cb: nonlocal_set(cb)

    def nonlocal_set(cb):
        nonlocal shutdown_cb
        shutdown_cb = cb

    return app


def main():
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")

    dash = studio_config().get("dashboard", {})
    host = dash.get("host", "127.0.0.1")
    port = int(dash.get("port", 33007))
    tok = secrets.token_urlsafe(24)

    app = create_app(token=tok, manage_proxy=True)
    save_json(SESSION_FILE, {"host": host, "port": port, "token": tok, "pid": os.getpid()})
    cfg = uvicorn.Config(app, host=host, port=port, log_level="warning")
    server = uvicorn.Server(cfg)

    def _request_exit():
        server.should_exit = True

    app.state.set_shutdown(_request_exit)
    try:
        server.run()
    finally:
        app.state.proxy_manager.stop()
        SESSION_FILE.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
