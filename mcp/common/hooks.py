"""编辑后语法校验钩子（B1）：返回 None 表示通过，否则返回错误说明。"""
import ast
import json
import pathlib
import xml.etree.ElementTree as ET

from paths import CONFIG_DIR, load_json


def run_post_edit_check(path: pathlib.Path, text: str = None):
    policy = load_json(CONFIG_DIR / "policy.json", {}).get("post_edit_hooks", {})
    if not policy.get("enabled", True):
        return None
    ext = path.suffix.lower()
    if ext not in policy.get("extensions", [".py", ".json", ".yaml", ".yml", ".xml"]):
        return None
    if text is None:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None
    try:
        if ext == ".py":
            ast.parse(text, filename=str(path))
        elif ext == ".json":
            json.loads(text)
        elif ext in (".yaml", ".yml"):
            import yaml
            list(yaml.safe_load_all(text))
        elif ext == ".xml":
            ET.fromstring(text.encode("utf-8"))
    except SyntaxError as e:
        return f"语法错误 {path.name}:{e.lineno}: {e.msg}"
    except json.JSONDecodeError as e:
        return f"JSON 语法错误 {path.name}:{e.lineno}:{e.colno}: {e.msg}"
    except Exception as e:  # yaml / xml
        return f"语法错误 {path.name}: {e}"
    return None
