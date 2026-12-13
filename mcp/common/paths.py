"""路径与模板解析：所有配置/状态/日志路径均基于 STUDIO_ROOT。"""
import json
import os
import pathlib
import shutil

_env = os.environ.get("STUDIO_ROOT")
STUDIO_ROOT = pathlib.Path(_env).resolve() if _env else pathlib.Path(__file__).resolve().parents[2]
CONFIG_DIR = STUDIO_ROOT / "config"
STATE_DIR = STUDIO_ROOT / "state"
LOG_DIR = STATE_DIR / "logs"
RUNTIME_DIR = STUDIO_ROOT / "runtime"
SKILLS_DIR = STUDIO_ROOT / "skills"

for _d in (STATE_DIR, LOG_DIR, STATE_DIR / "bg_tasks", STATE_DIR / "memories"):
    _d.mkdir(parents=True, exist_ok=True)


def render_template(text: str) -> str:
    return text.replace("${STUDIO_ROOT}", STUDIO_ROOT.as_posix())


def load_json(path: pathlib.Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return default if default is not None else {}


def save_json(path: pathlib.Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def ensure_default_config(filename: str) -> pathlib.Path:
    """当本地配置文件缺失且存在对应 *.example.json 模板时自动复制初始化（绝不覆盖已有配置）。"""
    target = CONFIG_DIR / filename
    if target.is_file():
        return target
    if filename.endswith(".json"):
        example = CONFIG_DIR / (filename[:-5] + ".example.json")
        if example.is_file():
            try:
                CONFIG_DIR.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(example, target)
            except OSError:
                pass
    return target


def studio_config() -> dict:
    return load_json(ensure_default_config("studio.json"), {})
