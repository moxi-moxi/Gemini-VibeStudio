"""Gemini-VibeStudio 全量自动化验收测试套件（使用临时目录，测完无残留）。"""
import asyncio
import importlib.util
import json
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ["STUDIO_ROOT"] = str(ROOT)
sys.path.insert(0, str(ROOT / "mcp" / "common"))


def _load(rel_path: str, mod_name: str):
    p = ROOT / rel_path
    spec = importlib.util.spec_from_file_location(mod_name, str(p))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


cc = _load("mcp/servers/core_coder/server.py", "core_coder_srv")
ce = _load("mcp/servers/core_exec/server.py", "core_exec_srv")
eo = _load("mcp/servers/ext_office/server.py", "ext_office_srv")

from audit import smart_truncate  # noqa: E402
import workspace as W  # noqa: E402


def _backup(path: pathlib.Path):
    return path.read_bytes() if path.is_file() else None


def _restore(path: pathlib.Path, data):
    if data is None:
        path.unlink(missing_ok=True)
    else:
        path.write_bytes(data)


async def run_all():
    state_files = [
        ROOT / "config" / "studio.json",
        ROOT / "state" / "active_workspace.json",
        ROOT / "state" / "workspaces.local.json",
        ROOT / "state" / "checkpoints.json",
        ROOT / "config" / "databases.local.json",
    ]
    backups = {p: _backup(p) for p in state_files}
    tmp_root = pathlib.Path(tempfile.mkdtemp(prefix="vibe-suite-"))
    ws_a = tmp_root / "ws_a"
    ws_b = tmp_root / "ws_b"
    ws_a.mkdir()
    ws_b.mkdir()
    outside = tmp_root / "outside_secret.txt"
    outside.write_text("do-not-read", encoding="utf-8")

    try:
        # 初始化临时 git 仓库 A（含一行提交，供 handoff_export / git_checkpoint 测试）
        git = shutil.which("git")
        assert git, "未找到 git"
        subprocess.run([git, "init"], cwd=str(ws_a), check=True, capture_output=True)
        subprocess.run([git, "config", "user.name", "Test"], cwd=str(ws_a), check=True, capture_output=True)
        subprocess.run([git, "config", "user.email", "test@local"], cwd=str(ws_a), check=True, capture_output=True)
        (ws_a / "init.txt").write_text("v1\n", encoding="utf-8")
        subprocess.run([git, "add", "."], cwd=str(ws_a), check=True, capture_output=True)
        subprocess.run([git, "commit", "-m", "init"], cwd=str(ws_a), check=True, capture_output=True)

        # 1. Multi-Root 多工作区 & 沙箱 & 黑名单
        print("[1/9] 测试 Multi-Root 多工作区与沙箱...")
        W.register("_t_a", str(ws_a))
        W.register("_t_b", str(ws_b))
        W.mount(["_t_a", "_t_b"], set_primary="_t_a")
        # 裁剪掉非测试挂载
        W.unmount([m for m in W._active()["mounted"] if m not in ("_t_a", "_t_b")])
        W.switch_primary("_t_a")

        res = cc.write_file("@_t_b/hello_b.py", "def add(a, b):\n    # hello cross workspace\n    return a + b\n")
        assert "已写入 @_t_b/hello_b.py" in res and "校验失败" not in res, res
        assert "def add(a, b)" in cc.read_files(paths=["@_t_b/hello_b.py"]), "跨工作区 @别名 读取失败"

        # 未挂载拦截
        r_unmount = cc.read_files(path="@platform/README.md")
        assert "未挂载" in r_unmount, r_unmount
        # 越界拦截
        r_out = cc.read_files(path="../outside_secret.txt")
        assert "越出" in r_out or "错误" in r_out, r_out
        # 黑名单拦截 (.env / databases.local.json)
        assert "blocked" in cc.write_file(".env", "SECRET=1").lower()
        assert "blocked" in cc.write_file("databases.local.json", "{}").lower()

        # 2. B1 Post-Edit Hooks
        print("[2/9] 测试 B1 编辑后自动语法校验 Hooks...")
        bad_py = cc.write_file("bad.py", "def broken(:\n    pass\n")
        assert "语法错误" in bad_py and "校验失败" in bad_py, bad_py
        bad_json = cc.write_file("bad.json", '{"a": 1,}')
        assert "JSON 语法错误" in bad_json and "校验失败" in bad_json, bad_json
        ok_json = cc.write_file("ok.json", '{"a": 1}')
        assert "校验失败" not in ok_json, ok_json

        # 3. 代码工具: file_outline / read_files 批量 / edit_file(多处+CRLF) / grep_search 上下文
        print("[3/9] 测试 file_outline / read_files / edit_file(CRLF) / grep_search...")
        crlf_py = ws_a / "sample.py"
        crlf_py.write_bytes(b"class Demo:\r\n    def greet(self, name):\r\n        return 'hi ' + name\r\n\r\ndef top_fn():\r\n    return 42\r\n")
        ol = cc.file_outline("sample.py")
        assert "class Demo" in ol and "def greet" in ol and "def top_fn" in ol, ol
        ed_res = cc.edit_file("sample.py", edits=[
            {"old_text": "return 'hi ' + name", "new_text": "return 'hello ' + name"},
            {"old_text": "return 42", "new_text": "return 99"},
        ])
        assert "已编辑" in ed_res and "校验失败" not in ed_res, ed_res
        raw = crlf_py.read_bytes()
        assert b"\r\n" in raw and b"hello " in raw and b"99" in raw, "CRLF 未保留或替换未生效"
        batch = cc.read_files(paths=["sample.py:1-3", "@_t_b/hello_b.py:1-2"])
        assert "class Demo" in batch and "def add" in batch, batch
        gs = cc.grep_search("hello", all_mounted=True, context_lines=1)
        assert "@_t_a/sample.py" in gs and "@_t_b/hello_b.py" in gs, gs

        # 4. core_exec: rtk 二级校验 / Python 隔离 / 头尾截断
        print("[4/9] 测试 rtk 二级校验、Python 隔离与头尾截断...")
        r_git = await ce.run_command("rtk git --version")
        assert "exit_code=0" in r_git and "git version" in r_git, r_git
        r_blk1 = await ce.run_command("rtk powershell -Command dir")
        assert "已拒绝" in r_blk1, r_blk1
        r_blk2 = await ce.run_command("rtk run powershell -Command dir")
        assert "已拒绝" in r_blk2, r_blk2

        r_py = await ce.run_command('python -c "print(__import__(\'sys\').executable, __import__(\'os\').environ.get(\'VIRTUAL_ENV\',\'\'), sep=\'::VENV=\')"')
        assert "exit_code=0" in r_py, r_py
        assert str(ROOT / ".venv").lower() not in r_py.lower(), f"Python 未隔离: {r_py}"
        assert "::VENV=" in r_py and r_py.strip().endswith("::VENV="), f"VIRTUAL_ENV 未剥离: {r_py}"

        long_txt = "HEAD_MARKER\n" + ("X" * 20000) + "\nTAIL_ERROR_STACK"
        tr = smart_truncate(long_txt, head=500, tail=500, save_full=False)
        assert "HEAD_MARKER" in tr and "TAIL_ERROR_STACK" in tr and "中间省略" in tr

        # 5. run_shell 管道与高危拦截
        print("[5/9] 测试 run_shell 管道与高危拦截...")
        rs_ok = await ce.run_shell("Write-Output 'alpha'; Write-Output 'beta' | ForEach-Object { $_.ToUpper() }")
        assert "exit_code=0" in rs_ok and "BETA" in rs_ok, rs_ok
        rs_blk1 = await ce.run_shell("powershell -EncodedCommand ZQBjAGgAbwA=")
        assert "已拒绝" in rs_blk1, rs_blk1
        rs_blk2 = await ce.run_shell("iex 'Get-Process'")
        assert "已拒绝" in rs_blk2, rs_blk2

        # 6. B3 压缩包与 Zip Slip 拦截
        print("[6/9] 测试 B3 压缩包创建/解压与 Zip Slip 拦截...")
        zc = cc.clipboard_and_archive("zip_create", archive_path="pack.zip", target_paths=["sample.py", "ok.json"])
        assert "已创建" in zc, zc
        zl = cc.clipboard_and_archive("zip_list", archive_path="pack.zip")
        assert "sample.py" in zl and "ok.json" in zl, zl
        ze = cc.clipboard_and_archive("zip_extract", archive_path="pack.zip", dest_dir="unz")
        assert "已解压" in ze and (ws_a / "unz" / "sample.py").is_file(), ze

        evil_zip = ws_a / "evil.zip"
        with zipfile.ZipFile(evil_zip, "w") as zf:
            zf.writestr("../evil.txt", "pwn")
        ze_blk = cc.clipboard_and_archive("zip_extract", archive_path="evil.zip", dest_dir="unz2")
        assert "Zip Slip" in ze_blk and "已拒绝" in ze_blk, ze_blk
        assert not (ws_a.parent / "evil.txt").exists()

        # 7. B4 & B5 Office/HTML/PDF/OCR/图片
        print("[7/9] 测试 Word/PDF/HTML->PDF/图片处理/离线中文 OCR...")
        wd = eo.office_write_docx("doc/report.docx", "# 第一章\n测试中文内容：**正常**。\n\n| 列A | 列B |\n|---|---|\n| 甲 | 乙 |\n", title="验收报告")
        assert "已生成" in wd, wd
        dp = eo.office_docx_to_pdf("doc/report.docx", "doc/report_word.pdf")
        assert "已用 Word 导出" in dp or "导出" in dp, dp
        pr = eo.office_read("doc/report_word.pdf")
        assert "验收报告" in pr and "测试中文内容" in pr, pr

        hp = eo.office_html_to_pdf(html_or_markdown="# 中文 PDF 测试\n\n这是由 Chrome Headless 生成的 **测试段落**。",
                                   output_path="doc/md_out.pdf", is_markdown=True)
        assert "已生成" in hp, hp
        hr = eo.office_read("doc/md_out.pdf")
        assert "中文" in hr and "测试段落" in hr, hr

        mg = eo.office_pdf_ops("merge", ["doc/report_word.pdf", "doc/md_out.pdf"], output_path="doc/merged.pdf")
        assert "已生成" in mg, mg
        pi = eo.office_pdf_ops("info", ["doc/merged.pdf"])
        assert "2 页" in pi or "3 页" in pi, pi

        # 生成中文测试图 -> image_process -> WinRT OCR
        from PIL import Image, ImageDraw, ImageFont
        img = Image.new("RGB", (900, 260), "white")
        draw = ImageDraw.Draw(img)
        font = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 64)
        draw.text((40, 80), "北京集成开发平台验收测试", fill="black", font=font)
        raw_png = ws_a / "ocr_raw.png"
        img.save(raw_png)

        ir = eo.image_process("resize", "ocr_raw.png", "ocr_resized.png", width=720)
        assert "720x" in ir, ir
        ic = eo.image_process("crop", "ocr_resized.png", "ocr_crop.png", box=[10, 10, 710, 200])
        assert "700x190" in ic, ic
        ocr_res = eo.office_ocr("ocr_crop.png")
        assert "北京" in ocr_res and ("集成" in ocr_res or "开发" in ocr_res or "验收" in ocr_res), f"OCR 结果不匹配: {ocr_res}"

        # 8. 三端交接 handoff_export & SKILL.md 存在性
        print("[8/8] 测试三端交接与 SKILL.md 同步...")
        hf = cc.memory_and_skills(
            "handoff_export",
            goal="完成多端交接测试",
            completed="已修改 sample.py",
            decisions="使用统一 Markdown 交接协议",
            next_steps="切到 Antigravity 后运行 pytest",
            verify_cmds="git status",
        )
        assert "HANDOFF.md" in hf, hf
        hf_file = ws_a / ".agent-handoff" / "HANDOFF.md"
        assert hf_file.is_file() and "完成多端交接测试" in hf_file.read_text(encoding="utf-8")
        ex_file = ws_a / ".git" / "info" / "exclude"
        assert ex_file.is_file() and ".agent-handoff/" in ex_file.read_text(encoding="utf-8")
        for sk in (
            ROOT / "skills" / "agent-handoff" / "SKILL.md",
            pathlib.Path.home() / ".agents" / "skills" / "agent-handoff" / "SKILL.md",
            pathlib.Path.home() / ".workbuddy" / "skills" / "agent-handoff" / "SKILL.md",
        ):
            assert sk.is_file(), f"缺少技能文件: {sk}"

        print("\nALL 8 TEST GROUPS PASSED!")
    finally:
        for p, data in backups.items():
            _restore(p, data)
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    asyncio.run(run_all())
