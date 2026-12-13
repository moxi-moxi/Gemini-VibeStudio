"""托盘/脚本共用的配置操作工具（JSON 进、JSON 出），避免 PowerShell 5.1 序列化数组的坑。
用法: studio_tool.py <命令> [参数]
  render                         渲染 state/mcp-config.runtime.json
  registry-list                  输出 registry 全部条目(JSON)
  set-enabled <id> <0|1>         启停条目
  upsert <json文件>              新增/更新条目
  delete <id>                    删除条目(core 不可删)
  import-workbuddy               从 ~/.workbuddy/mcp.json 导入为 connector(默认禁用)
  ws-state                       输出工作区状态(JSON)
  ws-apply <primary> <a,b,c>     挂载并设主工作区
  ws-preset <name>               应用预设
  ws-register <alias> <path>     注册命名工作区
  policy-get | policy-set <safe|turbo>
  export                         导出 Antigravity/WorkBuddy 通用 mcpServers 配置
"""
import json
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ["STUDIO_ROOT"] = str(ROOT)
sys.path.insert(0, str(ROOT / "mcp" / "common"))
sys.path.insert(0, str(ROOT / "launcher"))

import workspace as W  # noqa: E402
from paths import CONFIG_DIR, load_json, save_json  # noqa: E402

REG = CONFIG_DIR / "mcp-registry.json"
POLICY = CONFIG_DIR / "policy.json"


def out(obj):
    sys.stdout.reconfigure(encoding="utf-8")
    # 输出标准 \uXXXX 纯 ASCII JSON，彻底避免 PowerShell 5.1 默认 GBK 管道解析中文截断引号
    print(json.dumps(obj, ensure_ascii=True))


def reg():
    return load_json(REG, {"version": 1, "servers": []})


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    cmd, a = argv[0], argv[1:]
    if cmd == "render":
        import render_config
        o = render_config.render()
        out({"ok": True, "servers": list(o["mcpServers"])})
    elif cmd == "registry-list":
        out(reg()["servers"])
    elif cmd == "set-enabled":
        r = reg()
        hit = False
        for s in r["servers"]:
            if s["id"] == a[0]:
                s["enabled"] = a[1] == "1"
                hit = True
        save_json(REG, r)
        out({"ok": hit})
    elif cmd == "upsert":
        item = json.loads(pathlib.Path(a[0]).read_text(encoding="utf-8-sig"))
        if not item.get("id") or not item.get("transport"):
            out({"ok": False, "error": "缺少 id 或 transport"})
            return 1
        item.setdefault("category", "connector")
        item.setdefault("enabled", False)
        r = reg()
        for i, s in enumerate(r["servers"]):
            if s["id"] == item["id"]:
                if s.get("category") == "core":
                    item["category"] = "core"
                r["servers"][i] = item
                break
        else:
            r["servers"].append(item)
        save_json(REG, r)
        out({"ok": True})
    elif cmd == "delete":
        r = reg()
        tgt = next((s for s in r["servers"] if s["id"] == a[0]), None)
        if not tgt:
            out({"ok": False, "error": "不存在"})
        elif tgt.get("category") == "core":
            out({"ok": False, "error": "core 模块不可删除"})
        else:
            r["servers"] = [s for s in r["servers"] if s["id"] != a[0]]
            save_json(REG, r)
            out({"ok": True})
    elif cmd == "import-workbuddy":
        p = pathlib.Path.home() / ".workbuddy" / "mcp.json"
        if not p.is_file():
            out({"ok": False, "error": f"未找到 {p}"})
            return 1
        src = json.loads(p.read_text(encoding="utf-8-sig")).get("mcpServers", {})
        r = reg()
        ids = {s["id"] for s in r["servers"]}
        added = []
        for name, v in src.items():
            sid = "wb-" + name
            if sid in ids:
                continue
            item = {"id": sid, "name": f"WorkBuddy: {name}", "category": "connector", "enabled": False,
                    "description": "从 WorkBuddy 导入"}
            if v.get("url"):
                item.update({"transport": "url", "url": v["url"], "headers": v.get("headers", {})})
            else:
                item.update({"transport": "stdio", "command": v.get("command", ""), "args": v.get("args", []),
                             "env": v.get("env", {})})
            r["servers"].append(item)
            added.append(sid)
        save_json(REG, r)
        out({"ok": True, "added": added})
    elif cmd == "ws-state":
        info = W.list_all()
        act = W._active()
        info["primary"] = act["primary"]
        info["mounted"] = act["mounted"]
        out(info)
    elif cmd == "ws-apply":
        mounted = [x for x in a[1].split(",") if x]
        W.mount(mounted, set_primary=a[0])
        # 同步裁剪：只保留勾选的
        W.unmount([m for m in W._active()["mounted"] if m not in mounted])
        W.switch_primary(a[0] if a[0] in mounted else (mounted[0] if mounted else ""))
        out({"ok": True, **W._active()})
    elif cmd == "ws-preset":
        out({"ok": True, **W.apply_preset(a[0])})
    elif cmd == "ws-register":
        out({"ok": True, **W.register(a[0], a[1])})
    elif cmd == "policy-get":
        out({"mode": load_json(POLICY, {}).get("mode", "safe")})
    elif cmd == "policy-set":
        if a[0] not in ("safe", "turbo"):
            out({"ok": False})
            return 1
        p = load_json(POLICY, {})
        p["mode"] = a[0]
        save_json(POLICY, p)
        out({"ok": True, "mode": a[0]})
    elif cmd == "export":
        import render_config
        o = render_config.render()["mcpServers"]
        d = ROOT / "state" / "exported"
        d.mkdir(parents=True, exist_ok=True)
        for name in ("antigravity-mcp.json", "workbuddy-mcp.json"):
            save_json(d / name, {"mcpServers": o})
        out({"ok": True, "dir": str(d), "servers": list(o)})
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
