"""从 config/mcp-registry.json 渲染 state/mcp-config.runtime.json（只含 enabled 的条目，展开 ${STUDIO_ROOT}）。"""
import json
import os
import pathlib
import shutil

_env_root = os.environ.get("STUDIO_ROOT")
ROOT = pathlib.Path(_env_root).resolve() if _env_root else pathlib.Path(__file__).resolve().parents[1]


def _ensure_config_from_example(filename: str) -> pathlib.Path:
    """当目标配置缺失且存在 *.example.json 模板时自动复制生成（不覆盖已有文件）。"""
    cfg_dir = ROOT / "config"
    target = cfg_dir / filename
    if target.is_file():
        return target
    if filename.endswith(".json"):
        example = cfg_dir / (filename[:-5] + ".example.json")
        if example.is_file():
            try:
                cfg_dir.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(example, target)
            except OSError:
                pass
    return target


def _detect_chromium_executable() -> str:
    """按优先级探测可用于 chrome-devtools-mcp 的 Chrome / Edge / Chromium 可执行文件路径。"""
    studio_file = _ensure_config_from_example("studio.json")
    try:
        if studio_file.is_file():
            studio_cfg = json.loads(studio_file.read_text(encoding="utf-8-sig"))
            custom_exe = str((studio_cfg.get("browser") or {}).get("executable") or "").strip()
            if custom_exe and pathlib.Path(custom_exe).is_file():
                return custom_exe
    except Exception:
        pass

    local_app = os.environ.get("LOCALAPPDATA", "")
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        str(pathlib.Path(local_app) / "Google" / "Chrome" / "Application" / "chrome.exe") if local_app else "",
        r"D:\Program Files\Google\Chrome\Application\chrome.exe",
        r"D:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        shutil.which("chrome") or "",
        shutil.which("google-chrome") or "",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        str(pathlib.Path(local_app) / "Microsoft" / "Edge" / "Application" / "msedge.exe") if local_app else "",
        shutil.which("msedge") or "",
        str(pathlib.Path(local_app) / "Chromium" / "Application" / "chrome.exe") if local_app else "",
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
    ]
    for item in candidates:
        if item and pathlib.Path(item).is_file():
            return str(pathlib.Path(item))
    return ""


def _inject_browser_executable_if_needed(args: list) -> list:
    """为未显式指定浏览器或连接地址的 chrome-devtools-mcp 自动注入 Chrome/Edge 路径。"""
    arg_list = [str(a) for a in (args or [])]
    if not any("chrome-devtools-mcp" in a for a in arg_list):
        return arg_list

    skip_flags = {
        "--executablePath",
        "--executable-path",
        "-e",
        "--browserUrl",
        "-u",
        "--wsEndpoint",
        "-w",
        "--autoConnect",
    }
    for a in arg_list:
        flag = a.split("=", 1)[0]
        if flag in skip_flags:
            return arg_list

    exe_path = _detect_chromium_executable()
    if exe_path:
        arg_list.extend(["--executablePath", exe_path])
    return arg_list


def build_runtime_servers(reg: dict | None = None) -> dict:
    """根据注册表构建运行时 mcpServers 字典（只含 enabled 条目，展开路径并注入浏览器可执行文件）。"""
    if isinstance(reg, dict):
        data = reg
    else:
        reg_file = _ensure_config_from_example("mcp-registry.json")
        data = json.loads(reg_file.read_text(encoding="utf-8-sig"))
    servers = {}
    for s in data.get("servers", []):
        if not s.get("enabled"):
            continue
        txt = (
            json.dumps(s, ensure_ascii=False)
            .replace("${STUDIO_ROOT}", ROOT.as_posix())
            .replace("${USER_HOME}", pathlib.Path.home().as_posix())
        )
        s = json.loads(txt)
        if s.get("transport") == "url":
            entry = {"url": s["url"]}
            if s.get("headers"):
                entry["headers"] = s["headers"]
        else:
            entry = {
                "command": s["command"],
                "args": _inject_browser_executable_if_needed(s.get("args", [])),
            }
            if s.get("env"):
                entry["env"] = s["env"]
        servers[s["id"]] = entry
    return servers


def render() -> dict:
    servers = build_runtime_servers()
    out = {"mcpServers": servers}
    p = ROOT / "state" / "mcp-config.runtime.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return out


if __name__ == "__main__":
    o = render()
    print("已渲染:", ", ".join(o["mcpServers"]))
