"""业务子进程环境：剥离 VibeStudio 自身 venv，两层 Python 路由，注入 runtime(rtk)。"""
import os
import pathlib

from paths import RUNTIME_DIR, STUDIO_ROOT, studio_config
import workspace as wsmod


def _studio_venv_scripts() -> str:
    return str((STUDIO_ROOT / ".venv" / "Scripts")).lower()


def python_dirs_for(alias: str, root: pathlib.Path) -> list:
    """按 <ws>/.venv → <ws>/venv → 配置 python_env → 系统 Python 路由，返回需前置到 PATH 的目录。"""
    for v in (".venv", "venv"):
        sc = root / v / "Scripts"
        if (sc / "python.exe").is_file():
            return [str(sc)]
    custom = wsmod.python_env_of(alias) if alias else None
    if custom:
        c = pathlib.Path(custom)
        if c.is_file():
            return [str(c.parent)]
        if (c / "python.exe").is_file():
            return [str(c)]
    sysp = studio_config().get("python", {}).get("fallback_system_python", "")
    if sysp and pathlib.Path(sysp).is_file():
        return [str(pathlib.Path(sysp).parent), str(pathlib.Path(sysp).parent / "Scripts")]
    return []


def build_env(alias: str, root: pathlib.Path, extra: dict = None) -> dict:
    env = dict(os.environ)
    for k in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH", "STUDIO_ROOT"):
        env.pop(k, None)
    studio_scripts = _studio_venv_scripts()
    parts = [p for p in env.get("PATH", "").split(os.pathsep)
             if p and not p.lower().startswith(studio_scripts)]
    front = [str(RUNTIME_DIR)] + python_dirs_for(alias, root)
    env["PATH"] = os.pathsep.join(front + parts)
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    if extra:
        env.update(extra)
    return env
