"""Multi-Root 多工作区：支持中文别名、自动命名挂载、移除、重命名、预设 CRUD；每次调用热读取状态。"""
import pathlib
import re

from paths import CONFIG_DIR, STATE_DIR, load_json, save_json, studio_config
from sandbox import check_blocked

STUDIO_FILE = CONFIG_DIR / "studio.json"
ACTIVE_FILE = STATE_DIR / "active_workspace.json"
LOCAL_WS_FILE = STATE_DIR / "workspaces.local.json"  # 兼容历史配置

_ALIAS_CHAR_RE = r"[\w\-\.\u4e00-\u9fff]"
ALIAS_FULL_RE = re.compile(rf"^{_ALIAS_CHAR_RE}+$")
AT_PREFIX_RE = re.compile(rf"^@({_ALIAS_CHAR_RE}+)(?:[/\\](.*))?$")


def _named() -> dict:
    cfg = studio_config().get("named_workspaces", {})
    local = load_json(LOCAL_WS_FILE, {})
    merged = {k: dict(v) for k, v in cfg.items()}
    merged.update({k: dict(v) for k, v in local.items()})
    return merged


def _active() -> dict:
    a = load_json(ACTIVE_FILE, {"primary": "", "mounted": []})
    named = _named()
    mounted = [m for m in a.get("mounted", []) if m in named]
    primary = a.get("primary", "")
    if primary not in mounted:
        primary = mounted[0] if mounted else ""
    return {"primary": primary, "mounted": mounted}


def _save_active(primary: str, mounted: list) -> None:
    save_json(ACTIVE_FILE, {"primary": primary, "mounted": mounted})


def ws_path(alias: str) -> pathlib.Path:
    named = _named()
    if alias not in named:
        raise ValueError(f"未知工作区别名: {alias}（可用: {', '.join(named)}）")
    return pathlib.Path(named[alias]["path"]).resolve()


def mounted_paths() -> dict:
    a = _active()
    return {m: ws_path(m) for m in a["mounted"]}


def primary_alias() -> str:
    return _active()["primary"]


def python_env_of(alias: str):
    return _named().get(alias, {}).get("python_env")


def alias_of_path(p: pathlib.Path):
    p = p.resolve()
    best = None
    for a, root in mounted_paths().items():
        if p == root or root in p.parents:
            if best is None or len(str(root)) > len(str(mounted_paths()[best])):
                best = a
    return best


def resolve_target(path: str = ".", workspace: str = "", allow_git_internal: bool = False) -> pathlib.Path:
    """支持 @别名/相对路径、显式 workspace、默认主工作区；必须落在已挂载工作区内。"""
    m = mounted_paths()
    if not m:
        raise ValueError("当前没有已挂载的工作区，请先调用 manage_workspaces(action='mount' 或 'apply_preset')")
    path = path or "."
    alias = workspace
    rel = path
    mt = AT_PREFIX_RE.match(path)
    if mt:
        alias = mt.group(1)
        rel = mt.group(2) or "."
    if not alias:
        alias = primary_alias()
    if alias not in m:
        raise ValueError(f"工作区 '{alias}' 未挂载（已挂载: {', '.join(m)}）")
    root = m[alias]
    target = (root / rel).resolve() if not pathlib.Path(rel).is_absolute() else pathlib.Path(rel).resolve()
    if target != root and root not in target.parents:
        raise ValueError(f"路径越出工作区 '{alias}'")
    check_blocked(target.relative_to(root) if target != root else target, allow_git_internal)
    return target


def _git_branch_fast(p: pathlib.Path) -> str:
    head = p / ".git" / "HEAD"
    if not head.is_file():
        return ""
    try:
        txt = head.read_text(encoding="utf-8", errors="replace").strip()
        if txt.startswith("ref: "):
            ref = txt[5:].strip()
            return ref.split("/")[-1] if "/" in ref else ref
        return txt[:8]
    except OSError:
        return ""


def list_all(with_meta: bool = False) -> dict:
    a = _active()
    named = _named()
    rows = []
    for k, v in named.items():
        p = pathlib.Path(v["path"])
        row = {
            "alias": k,
            "path": str(p),
            "exists": p.exists(),
            "mounted": k in a["mounted"],
            "primary": k == a["primary"],
        }
        if with_meta and p.is_dir():
            is_git = (p / ".git").exists()
            row["is_git"] = is_git
            row["git_branch"] = _git_branch_fast(p) if is_git else ""
            row["has_rules"] = any((p / n).is_file() for n in RULE_FILES)
            row["has_handoff"] = (p / ".agent-handoff" / "HANDOFF.md").is_file()
        rows.append(row)
    return {
        "workspaces": rows,
        "presets": studio_config().get("workspace_presets", {}),
        "primary": a["primary"],
        "mounted": a["mounted"],
    }


def mount(aliases: list, set_primary: str = "") -> dict:
    named = _named()
    for x in aliases:
        if x not in named:
            raise ValueError(f"未知工作区别名: {x}")
    a = _active()
    mounted = list(dict.fromkeys(a["mounted"] + aliases))
    primary = set_primary or a["primary"] or (aliases[0] if aliases else "")
    if primary not in mounted and primary in named:
        mounted.append(primary)
    _save_active(primary, mounted)
    return _active()


def unmount(aliases: list) -> dict:
    a = _active()
    mounted = [m for m in a["mounted"] if m not in aliases]
    primary = a["primary"] if a["primary"] in mounted else (mounted[0] if mounted else "")
    _save_active(primary, mounted)
    return _active()


def set_mounted(aliases: list, primary: str = "") -> dict:
    named = _named()
    valid = [x for x in aliases if x in named]
    valid = list(dict.fromkeys(valid))
    if not primary or primary not in valid:
        primary = valid[0] if valid else ""
    _save_active(primary, valid)
    return _active()


def switch_primary(alias: str) -> dict:
    named = _named()
    if alias not in named:
        raise ValueError(f"未知工作区别名: {alias}")
    a = _active()
    mounted = a["mounted"] if alias in a["mounted"] else a["mounted"] + [alias]
    _save_active(alias, mounted)
    return _active()


def apply_preset(name: str) -> dict:
    presets = studio_config().get("workspace_presets", {})
    if name not in presets:
        raise ValueError(f"未知预设: {name}（可用: {', '.join(presets)}）")
    members = presets[name]
    if not members:
        _save_active("", [])
    else:
        _save_active(members[0], list(members))
    return _active()


def save_preset(name: str, aliases: list) -> dict:
    name = (name or "").strip()
    if not name:
        raise ValueError("预设名不能为空")
    named = _named()
    valid = [x for x in aliases if x in named]
    if not valid:
        raise ValueError("预设至少包含一个有效工作区")
    cfg = studio_config()
    presets = cfg.setdefault("workspace_presets", {})
    presets[name] = valid
    save_json(STUDIO_FILE, cfg)
    return {"preset": name, "members": valid}


def delete_preset(name: str) -> dict:
    cfg = studio_config()
    presets = cfg.get("workspace_presets", {})
    if name in presets:
        del presets[name]
        save_json(STUDIO_FILE, cfg)
        return {"deleted": name}
    raise ValueError(f"未知预设: {name}")


def _migrate_local_if_needed(cfg: dict) -> None:
    if LOCAL_WS_FILE.is_file():
        local = load_json(LOCAL_WS_FILE, {})
        if local:
            nw = cfg.setdefault("named_workspaces", {})
            for k, v in local.items():
                nw.setdefault(k, v)
        LOCAL_WS_FILE.unlink(missing_ok=True)


def register(alias: str, path: str) -> dict:
    alias = (alias or "").strip()
    if not ALIAS_FULL_RE.fullmatch(alias):
        raise ValueError("别名只能包含中英文、数字、下划线、连字符或点")
    p = pathlib.Path(path)
    if not p.is_dir():
        raise ValueError(f"目录不存在: {path}")
    resolved = p.resolve().as_posix()
    cfg = studio_config()
    _migrate_local_if_needed(cfg)
    nw = cfg.setdefault("named_workspaces", {})
    nw[alias] = {"path": resolved}
    save_json(STUDIO_FILE, cfg)
    return {"registered": alias, "path": resolved}


def auto_register(path: str, alias: str = "", auto_mount: bool = True) -> dict:
    """不传 alias 时自动以目录名生成合法别名，重名自动追加 -2/-3；默认自动挂载。"""
    p = pathlib.Path(path)
    if not p.is_dir():
        raise ValueError(f"目录不存在: {path}")
    resolved = p.resolve()
    resolved_posix = resolved.as_posix()

    # 若同一目录已登记，直接复用（且按需挂载）
    named = _named()
    for existing_alias, info in named.items():
        try:
            if pathlib.Path(info["path"]).resolve() == resolved:
                if auto_mount:
                    mount([existing_alias])
                return {"registered": existing_alias, "path": resolved_posix, "existed": True}
        except OSError:
            pass

    raw = (alias or resolved.name or "workspace").strip()
    clean = re.sub(r"[^\w\-\.\u4e00-\u9fff]+", "-", raw).strip("-") or "workspace"
    cand = clean
    idx = 2
    while cand in named:
        cand = f"{clean}-{idx}"
        idx += 1

    res = register(cand, str(resolved))
    if auto_mount:
        mount([cand])
    res["existed"] = False
    return res


def unregister(alias: str) -> dict:
    """从配置、预设和当前挂载中移除工作区（不删除磁盘实际文件夹）。"""
    cfg = studio_config()
    _migrate_local_if_needed(cfg)
    nw = cfg.get("named_workspaces", {})
    if alias not in nw:
        raise ValueError(f"未知工作区别名: {alias}")
    del nw[alias]
    presets = cfg.get("workspace_presets", {})
    for pname in list(presets.keys()):
        presets[pname] = [m for m in presets[pname] if m != alias]
        if not presets[pname]:
            del presets[pname]
    save_json(STUDIO_FILE, cfg)
    act = unmount([alias])
    return {"removed": alias, **act}


def rename_workspace(old_alias: str, new_alias: str) -> dict:
    old_alias = (old_alias or "").strip()
    new_alias = (new_alias or "").strip()
    if not ALIAS_FULL_RE.fullmatch(new_alias):
        raise ValueError("新名称只能包含中英文、数字、下划线、连字符或点")
    cfg = studio_config()
    _migrate_local_if_needed(cfg)
    nw = cfg.get("named_workspaces", {})
    if old_alias not in nw:
        raise ValueError(f"未知工作区: {old_alias}")
    if old_alias == new_alias:
        return {"alias": new_alias}
    if new_alias in nw:
        raise ValueError(f"名称 '{new_alias}' 已存在")
    # 保留顺序重建 dict
    reordered = {}
    for k, v in nw.items():
        reordered[new_alias if k == old_alias else k] = v
    cfg["named_workspaces"] = reordered
    for pname, members in cfg.get("workspace_presets", {}).items():
        cfg["workspace_presets"][pname] = [new_alias if m == old_alias else m for m in members]
    save_json(STUDIO_FILE, cfg)

    a = load_json(ACTIVE_FILE, {"primary": "", "mounted": []})
    mounted = [new_alias if m == old_alias else m for m in a.get("mounted", [])]
    primary = new_alias if a.get("primary") == old_alias else a.get("primary", "")
    _save_active(primary, mounted)
    return {"old": old_alias, "new": new_alias, "primary": primary, "mounted": mounted}


RULE_FILES = ("AGENTS.md", "CLAUDE.md", "GEMINI.md")


def collect_project_rules(root: pathlib.Path, max_chars: int = 6000) -> dict:
    out = {}
    for n in RULE_FILES:
        f = root / n
        if f.is_file():
            t = f.read_text(encoding="utf-8", errors="replace")
            out[n] = t[:max_chars] + ("\n...[截断]" if len(t) > max_chars else "")
    h = root / ".agent-handoff"
    for n in ("HANDOFF.md", "MEMORY.md", "TASKS.md"):
        f = h / n
        if f.is_file():
            t = f.read_text(encoding="utf-8", errors="replace")
            out[".agent-handoff/" + n] = t[:max_chars] + ("\n...[截断]" if len(t) > max_chars else "")
    return out


def list_project_docs_meta(root: pathlib.Path) -> list[dict]:
    """仅返回项目规约与交接文档的轻量索引元数据，避免首轮混入长指令正文。"""
    candidates = [root / n for n in RULE_FILES] + [
        root / ".agent-handoff" / n for n in ("HANDOFF.md", "MEMORY.md", "TASKS.md")
    ]
    rows = []
    for f in candidates:
        if not f.is_file():
            continue
        try:
            txt = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        lines = txt.splitlines()
        title = ""
        for ln in lines:
            s = ln.strip()
            if s:
                title = s.lstrip("#").strip()[:80]
                break
        rows.append({
            "path": f.relative_to(root).as_posix(),
            "lines": len(lines),
            "chars": len(txt),
            "title": title,
        })
    return rows
