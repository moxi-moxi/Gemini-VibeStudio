"""现代控制中心全链路 API 与安全验收测试（使用 Starlette TestClient + 临时目录，测完无残留）。"""
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import tempfile

from starlette.testclient import TestClient

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ["STUDIO_ROOT"] = str(ROOT)
sys.path.insert(0, str(ROOT / "launcher"))

import dashboard_server as DS  # noqa: E402


def _backup(p: pathlib.Path):
    return p.read_bytes() if p.is_file() else None


def _restore(p: pathlib.Path, data):
    if data is None:
        p.unlink(missing_ok=True)
    else:
        p.write_bytes(data)


def run():
    files = [
        ROOT / "config" / "studio.json",
        ROOT / "config" / "policy.json",
        ROOT / "config" / "mcp-registry.json",
        ROOT / "state" / "active_workspace.json",
        ROOT / "state" / "workspaces.local.json",
        ROOT / "state" / "checkpoints.json",
    ]
    backups = {p: _backup(p) for p in files}
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="vibe-dash-"))
    cn_dir = tmp / "20261201-莫非升学简历"
    cn_dir.mkdir()

    try:
        tok = "test-secret-token-123"
        # 验证 manage_proxy=True 工厂创建不报错（防 Starlette lifespan API 回归）
        app_with_proxy = DS.create_app(token=tok, manage_proxy=True)
        assert app_with_proxy is not None
        app = DS.create_app(token=tok, manage_proxy=False)
        client = TestClient(app)
        hdr = {"X-Studio-Token": tok}

        # 1. 安全鉴权与静态资源
        print("[1/5] 测试 Token 鉴权、跨源拦截与静态页...")
        assert client.get("/").status_code == 401
        r = client.get(f"/?token={tok}")
        assert r.status_code == 200 and tok in r.text
        assert client.get("/app.css").status_code == 200
        assert client.get("/app.js").status_code == 200
        assert client.get("/api/overview").status_code == 401
        assert client.get("/api/overview", headers={**hdr, "Origin": "https://evil.com"}).status_code == 403
        ov = client.get("/api/overview", headers=hdr)
        assert ov.status_code == 200 and ov.json()["ok"]
        assert "get_project_context" in ov.json().get("custom_instructions", "")

        # 2. 工作区生命周期（中文目录自动命名、挂载/卸载、设主、重命名、预设、移除不删盘）
        print("[2/5] 测试中文目录自动添加、预设组与安全移除...")
        r_add = client.post("/api/workspaces/add", headers=hdr, json={"path": str(cn_dir)})
        assert r_add.status_code == 200
        d = r_add.json()
        alias = d["registered"]
        assert alias == "20261201-莫非升学简历" and alias in d["mounted"], d
        # 设为非挂载再重挂载
        r_tg = client.post("/api/workspaces/toggle", headers=hdr, json={"alias": alias, "mounted": False})
        assert alias not in r_tg.json()["mounted"]
        r_tg2 = client.post("/api/workspaces/toggle", headers=hdr, json={"alias": alias, "mounted": True})
        assert alias in r_tg2.json()["mounted"]
        # 设主
        r_pr = client.post("/api/workspaces/primary", headers=hdr, json={"alias": alias})
        assert r_pr.json()["primary"] == alias
        # 重命名
        r_rn = client.post("/api/workspaces/rename", headers=hdr, json={"old_alias": alias, "new_alias": "升学简历-别名"})
        assert r_rn.json()["primary"] == "升学简历-别名"
        # 预设保存/应用/删除
        r_ps = client.post("/api/workspaces/preset/save", headers=hdr, json={"name": "_tmp_preset", "aliases": ["升学简历-别名"]})
        assert "_tmp_preset" in r_ps.json()["presets"]
        r_pa = client.post("/api/workspaces/preset/apply", headers=hdr, json={"name": "_tmp_preset"})
        assert r_pa.json()["mounted"] == ["升学简历-别名"]
        r_pd = client.post("/api/workspaces/preset/delete", headers=hdr, json={"name": "_tmp_preset"})
        assert "_tmp_preset" not in r_pd.json()["presets"]
        # 移除（确保不删实际文件夹）
        r_rm = client.post("/api/workspaces/remove", headers=hdr, json={"alias": "升学简历-别名"})
        assert r_rm.status_code == 200 and all(w["alias"] != "升学简历-别名" for w in r_rm.json()["workspaces"])
        assert cn_dir.is_dir(), "移除工作区绝对不能删除实际文件夹"

        # 3. MCP 模块 CRUD & dirty 状态 & core 保护
        print("[3/6] 测试 MCP 连接器增删改、WorkBuddy/CodeBuddy 导入、Antigravity 防冲突导出与核心保护...")
        assert client.post("/api/mcp/delete", headers=hdr, json={"id": "core-coder"}).status_code == 400
        r_up = client.post("/api/mcp/upsert", headers=hdr, json={
            "id": "_test_conn", "name": "测试连接器", "transport": "url", "url": "http://127.0.0.1:9999/mcp", "enabled": True
        })
        assert r_up.status_code == 200 and r_up.json()["dirty"] is True
        r_del = client.post("/api/mcp/delete", headers=hdr, json={"id": "_test_conn"})
        assert r_del.status_code == 200 and all(s["id"] != "_test_conn" for s in r_del.json()["servers"])

        # 3b. WorkBuddy + CodeBuddy (VS Code) 导入与 Antigravity 防冲突导出
        import json as _json
        from unittest.mock import patch
        mock_home = tmp / "mock_home"
        (mock_home / ".workbuddy").mkdir(parents=True, exist_ok=True)
        (mock_home / ".codebuddy").mkdir(parents=True, exist_ok=True)
        (mock_home / ".workbuddy" / "mcp.json").write_text(
            _json.dumps({"mcpServers": {"_t_wb": {"url": "http://127.0.0.1:19101/mcp"}}}), encoding="utf-8"
        )
        (mock_home / ".codebuddy" / "mcp.json").write_text(
            _json.dumps({"mcpServers": {"_t_cb": {"command": "node", "args": ["-v"]}}}), encoding="utf-8"
        )
        with patch.object(pathlib.Path, "home", return_value=mock_home):
            r_imp = client.post("/api/mcp/import-workbuddy", headers=hdr, json={})
        assert r_imp.status_code == 200, r_imp.text
        imp_data = r_imp.json()
        assert "wb-_t_wb" in imp_data["added"] and "cb-_t_cb" in imp_data["added"], imp_data
        client.post("/api/mcp/delete", headers=hdr, json={"id": "wb-_t_wb"})
        client.post("/api/mcp/delete", headers=hdr, json={"id": "cb-_t_cb"})

        runtime_file = ROOT / "state" / "mcp-config.runtime.json"
        exp_dir = ROOT / "state" / "exported"
        rt_bak = _backup(runtime_file)
        exp_agy_bak = _backup(exp_dir / "antigravity-mcp.json")
        exp_wb_bak = _backup(exp_dir / "workbuddy-mcp.json")
        try:
            r_exp = client.post("/api/tools/export-mcp", headers=hdr, json={})
            assert r_exp.status_code == 200, r_exp.text
            exp_json = r_exp.json()
            assert "ext-agy-memory" not in exp_json.get("antigravity_servers", []), "antigravity-mcp.json 必须排除 ext-agy-memory 防止与内置 agy-memory 冲突"
            agy_disk = _json.loads((exp_dir / "antigravity-mcp.json").read_text(encoding="utf-8"))
            assert "ext-agy-memory" not in agy_disk.get("mcpServers", {})
        finally:
            _restore(runtime_file, rt_bak)
            _restore(exp_dir / "antigravity-mcp.json", exp_agy_bak)
            _restore(exp_dir / "workbuddy-mcp.json", exp_wb_bak)

        # 4. MCP 标准 JSON 快速导入 & 多端生态配置探测与导入
        print("[4/6] 测试 MCP JSON 快速粘贴导入与多端生态探测导入...")
        sample_json = _json.dumps({
            "mcpServers": {
                "demo-pg": {
                    "command": "npx",
                    "args": ["-y", "@modelcontextprotocol/server-postgres", "postgresql://u:p@127.0.0.1:5432/db"],
                    "env": {"PG_SSL": "false"},
                },
                "demo-http": {
                    "url": "http://127.0.0.1:9123/mcp",
                    "headers": {"Authorization": "Bearer demo"},
                },
            }
        })
        r_j1 = client.post("/api/mcp/import-json", headers=hdr, json={"json_text": sample_json, "enabled": True})
        assert r_j1.status_code == 200, r_j1.text
        j1_data = r_j1.json()
        assert "demo-pg" in j1_data["added"] and "demo-http" in j1_data["added"], j1_data
        r_j_dup = client.post("/api/mcp/import-json", headers=hdr, json={"json_text": sample_json, "overwrite": False})
        assert r_j_dup.status_code == 200 and "demo-pg" in r_j_dup.json()["skipped"]
        r_j_bad = client.post("/api/mcp/import-json", headers=hdr, json={"json_text": "{bad"})
        assert r_j_bad.status_code == 400
        client.post("/api/mcp/delete", headers=hdr, json={"id": "demo-pg"})
        client.post("/api/mcp/delete", headers=hdr, json={"id": "demo-http"})

        eco_home = tmp / "eco_home"
        (eco_home / ".cursor").mkdir(parents=True)
        (eco_home / ".cursor" / "mcp.json").write_text(
            _json.dumps({
                "mcpServers": {
                    "demo-cur": {"command": "node", "args": ["-v"]},
                    "vibe-studio": {"url": "http://127.0.0.1:33006/mcp"},
                }
            }),
            encoding="utf-8",
        )
        (eco_home / ".gemini" / "antigravity").mkdir(parents=True)
        (eco_home / ".gemini" / "antigravity" / "mcp_config.json").write_text(
            _json.dumps({
                "mcpServers": {
                    "demo-agy": {"url": "https://example.com/mcp"},
                    "agy-memory": {"command": "node", "args": ["m.js"]},
                }
            }),
            encoding="utf-8",
        )
        with patch.object(pathlib.Path, "home", return_value=eco_home):
            r_eco_list = client.get("/api/mcp/ecosystem-sources", headers=hdr)
            assert r_eco_list.status_code == 200
            srcs = {s["id"]: s for s in r_eco_list.json()["sources"]}
            assert srcs["cursor"]["count"] == 1 and srcs["antigravity"]["count"] == 1, srcs
            r_eco_imp = client.post("/api/mcp/import-ecosystem", headers=hdr, json={"source": "all"})
            assert r_eco_imp.status_code == 200, r_eco_imp.text
            eco_added = r_eco_imp.json()["added"]
            assert "cur-demo-cur" in eco_added and "agy-demo-agy" in eco_added, eco_added
            assert all("agy-memory" not in x and "vibe-studio" not in x for x in eco_added)
        client.post("/api/mcp/delete", headers=hdr, json={"id": "cur-demo-cur"})
        client.post("/api/mcp/delete", headers=hdr, json={"id": "agy-demo-agy"})

        # 5. 策略热切换与日志接口
        print("[5/6] 测试策略热切换、日志检索与检查点接口...")
        r_pol = client.post("/api/policy", headers=hdr, json={"mode": "turbo", "inject_workflow_rules": False})
        assert r_pol.json()["mode"] == "turbo" and r_pol.json()["inject_workflow_rules"] is False
        assert client.get("/api/logs?source=audit&tail=50", headers=hdr).status_code == 200
        assert client.get("/api/checkpoints", headers=hdr).status_code == 200

        # 6. Git 安全快照交互操作台全生命周期 (create -> modify -> diff -> restore -> delete)
        print("[6/6] 测试 Git 安全快照 create/diff/restore/delete...")
        git_ws = tmp / "_t_git_ws"
        git_ws.mkdir()
        git = shutil.which("git")
        assert git, "未找到 git"
        subprocess.run([git, "init"], cwd=str(git_ws), check=True, capture_output=True)
        subprocess.run([git, "config", "user.name", "Test"], cwd=str(git_ws), check=True, capture_output=True)
        subprocess.run([git, "config", "user.email", "t@local"], cwd=str(git_ws), check=True, capture_output=True)
        tracked = git_ws / "app.py"
        tracked.write_text("v = 1\n", encoding="utf-8")
        subprocess.run([git, "add", "."], cwd=str(git_ws), check=True, capture_output=True)
        subprocess.run([git, "commit", "-m", "init"], cwd=str(git_ws), check=True, capture_output=True)

        client.post("/api/workspaces/add", headers=hdr, json={"path": str(git_ws), "alias": "_t_git"})
        # 本地未提交修改 v=2
        tracked.write_text("v = 2\n", encoding="utf-8")
        r_ck = client.post("/api/checkpoints/create", headers=hdr, json={"workspace": "_t_git", "message": "测试快照"})
        assert r_ck.status_code == 200
        cid = r_ck.json()["created"]
        assert "_t_git" in r_ck.json()["git_workspaces"]

        # 模拟 AI 改乱为 v=999
        tracked.write_text("v = 999\n", encoding="utf-8")
        r_df = client.post("/api/checkpoints/diff", headers=hdr, json={"workspace": "_t_git", "id": cid})
        assert r_df.status_code == 200 and "999" in r_df.json()["diff"]

        # 恢复到快照，文件内容应回到 v=2
        r_rs = client.post("/api/checkpoints/restore", headers=hdr, json={"workspace": "_t_git", "id": cid})
        assert r_rs.status_code == 200 and tracked.read_text(encoding="utf-8").strip() == "v = 2"

        # 删除快照记录
        r_dl = client.post("/api/checkpoints/delete", headers=hdr, json={"workspace": "_t_git", "id": cid})
        assert r_dl.status_code == 200
        assert all(c["id"] != cid for c in r_dl.json()["checkpoints"].get("_t_git", []))

        print("\nALL 6 DASHBOARD TEST GROUPS PASSED!")
    finally:
        for p, data in backups.items():
            _restore(p, data)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    run()
