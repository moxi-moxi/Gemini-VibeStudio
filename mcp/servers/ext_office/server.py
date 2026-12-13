"""ext-office：Word/Excel/PPT/PDF 读写、HTML/Markdown 转 PDF、docx 转 PDF、OCR、图片处理。"""
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "common"))

from mcp.server.fastmcp import FastMCP  # noqa: E402
from mcp.types import ToolAnnotations  # noqa: E402

import workspace as W  # noqa: E402
from audit import audit, smart_truncate  # noqa: E402
from paths import STUDIO_ROOT, studio_config  # noqa: E402
from sandbox import decode_bytes  # noqa: E402

mcp = FastMCP("ext-office")
RO = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WR = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
HERE = pathlib.Path(__file__).resolve().parent
FONT = "微软雅黑"


def _cap(t: str) -> str:
    return smart_truncate(t, 4000, 11500)


def _rel(p: pathlib.Path) -> str:
    a = W.alias_of_path(p)
    if not a:
        return str(p)
    root = W.mounted_paths()[a]
    return f"@{a}/{p.relative_to(root).as_posix()}"


def _pages(spec: str, total: int) -> list:
    """'1-3,5' -> [0,1,2,4]（0 基）。空则全部。"""
    if not spec:
        return list(range(total))
    out = []
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            out.extend(range(int(a) - 1, min(int(b), total)))
        elif part:
            out.append(int(part) - 1)
    return [i for i in out if 0 <= i < total]


# ============================ 读取 ============================

@mcp.tool(annotations=RO)
def office_read(path: str, workspace: str = "", sheet: str = "", start_row: int = 1, end_row: int = 100,
                start_page: int = 1, end_page: int = 20) -> str:
    """读取 .docx(段落+表格) / .xlsx(sheet 列表+行范围) / .pptx(逐页文本) / .pdf(页范围文本)。"""
    try:
        f = W.resolve_target(path, workspace)
        if not f.is_file():
            return f"不是文件: {f}"
        ext = f.suffix.lower()
        if ext == ".docx":
            import docx
            d = docx.Document(str(f))
            out = [p.text for p in d.paragraphs if p.text.strip()]
            for ti, t in enumerate(d.tables, 1):
                out.append(f"\n[表格 {ti}]")
                for r in t.rows:
                    out.append(" | ".join(c.text.strip() for c in r.cells))
            return _cap("\n".join(out))
        if ext in (".xlsx", ".xlsm"):
            import openpyxl
            wb = openpyxl.load_workbook(str(f), read_only=True, data_only=True)
            if not sheet:
                return "工作表: " + ", ".join(f"{ws.title}({ws.max_row}行x{ws.max_column}列)" for ws in wb.worksheets) + \
                       "\n（用 sheet 参数指定工作表读取内容）"
            ws = wb[sheet]
            rows = []
            for i, row in enumerate(ws.iter_rows(min_row=max(1, start_row), max_row=end_row, values_only=True), max(1, start_row)):
                rows.append(f"{i}: " + " | ".join("" if v is None else str(v) for v in row))
            return _cap("\n".join(rows) or "(空)")
        if ext == ".pptx":
            from pptx import Presentation
            prs = Presentation(str(f))
            out = []
            for i, s in enumerate(prs.slides, 1):
                texts = [sh.text_frame.text for sh in s.shapes if sh.has_text_frame and sh.text_frame.text.strip()]
                notes = s.notes_slide.notes_text_frame.text if s.has_notes_slide else ""
                out.append(f"--- 第 {i} 页 ---\n" + "\n".join(texts) + (f"\n[备注] {notes}" if notes.strip() else ""))
            return _cap("\n".join(out))
        if ext == ".pdf":
            from pypdf import PdfReader
            rd = PdfReader(str(f))
            total = len(rd.pages)
            out = [f"共 {total} 页"]
            for i in range(max(1, start_page) - 1, min(total, end_page)):
                out.append(f"--- 第 {i + 1} 页 ---\n" + (rd.pages[i].extract_text() or "(无文本，可能是扫描件，请用 office_ocr)"))
            return _cap("\n".join(out))
        return f"不支持的类型: {ext}"
    except Exception as e:
        return f"错误: {e}"


# ============================ Word / Excel 写入 ============================

def _set_font(run_or_style, size=None):
    from docx.oxml.ns import qn
    run_or_style.font.name = FONT
    el = run_or_style.element if hasattr(run_or_style, "element") else None
    rpr = el.get_or_add_rPr() if hasattr(el, "get_or_add_rPr") else (el.rPr if el is not None else None)
    if rpr is not None:
        rfonts = rpr.find(qn("w:rFonts"))
        if rfonts is None:
            from docx.oxml import OxmlElement
            rfonts = OxmlElement("w:rFonts")
            rpr.append(rfonts)
        rfonts.set(qn("w:eastAsia"), FONT)


def _add_inline(par, text: str):
    for i, seg in enumerate(re.split(r"\*\*(.+?)\*\*", text)):
        if not seg:
            continue
        r = par.add_run(seg)
        r.bold = (i % 2 == 1)
        _set_font(r)


@mcp.tool(annotations=WR)
def office_write_docx(path: str, markdown: str, title: str = "", workspace: str = "") -> str:
    """用简化 Markdown 生成 Word：# 标题、- 无序列表、1. 有序列表、| 表格 |、**加粗**、其余为段落。中文字体微软雅黑。"""
    try:
        import docx
        f = W.resolve_target(path, workspace)
        f.parent.mkdir(parents=True, exist_ok=True)
        d = docx.Document()
        _set_font(d.styles["Normal"])
        if title:
            h = d.add_heading(title, 0)
            for r in h.runs:
                _set_font(r)
        lines = markdown.splitlines()
        i = 0
        while i < len(lines):
            ln = lines[i].rstrip()
            if not ln.strip():
                i += 1
                continue
            m = re.match(r"^(#{1,6})\s+(.*)", ln)
            if m:
                h = d.add_heading(m.group(2), min(len(m.group(1)), 4))
                for r in h.runs:
                    _set_font(r)
            elif ln.lstrip().startswith("|"):
                rows = []
                while i < len(lines) and lines[i].lstrip().startswith("|"):
                    cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                    if not all(re.fullmatch(r":?-{2,}:?", c) for c in cells):
                        rows.append(cells)
                    i += 1
                if rows:
                    t = d.add_table(rows=len(rows), cols=max(len(r) for r in rows))
                    t.style = "Table Grid"
                    for ri, r in enumerate(rows):
                        for ci, c in enumerate(r):
                            cell = t.cell(ri, ci)
                            cell.text = ""
                            _add_inline(cell.paragraphs[0], c)
                continue
            elif re.match(r"^\s*[-*]\s+", ln):
                _add_inline(d.add_paragraph(style="List Bullet"), re.sub(r"^\s*[-*]\s+", "", ln))
            elif re.match(r"^\s*\d+[.)]\s+", ln):
                _add_inline(d.add_paragraph(style="List Number"), re.sub(r"^\s*\d+[.)]\s+", "", ln))
            else:
                _add_inline(d.add_paragraph(), ln)
            i += 1
        d.save(str(f))
        audit("office_write_docx", _rel(f))
        return f"已生成 {_rel(f)}"
    except Exception as e:
        return f"错误: {e}"


@mcp.tool(annotations=WR)
def office_write_xlsx(path: str, sheets: dict, workspace: str = "") -> str:
    """创建/覆盖 Excel。sheets 形如 {"Sheet1": [["姓名","分数"],["张三",90]], "汇总": [[...]]}，首行自动加粗。"""
    try:
        import openpyxl
        from openpyxl.styles import Font
        f = W.resolve_target(path, workspace)
        f.parent.mkdir(parents=True, exist_ok=True)
        wb = openpyxl.load_workbook(str(f)) if f.is_file() else openpyxl.Workbook()
        if not f.is_file():
            wb.remove(wb.active)
        for name, rows in sheets.items():
            if name in wb.sheetnames:
                del wb[name]
            ws = wb.create_sheet(name[:31])
            for r in rows:
                ws.append(r)
            if rows:
                for c in ws[1]:
                    c.font = Font(bold=True)
                for col in ws.columns:
                    w = max((len(str(c.value)) if c.value is not None else 0) for c in col)
                    ws.column_dimensions[col[0].column_letter].width = min(60, max(10, w * 1.6))
        wb.save(str(f))
        audit("office_write_xlsx", _rel(f))
        return f"已生成 {_rel(f)}（工作表: {', '.join(wb.sheetnames)}）"
    except Exception as e:
        return f"错误: {e}"


# ============================ HTML/Markdown -> PDF ============================

CSS_TEMPLATE = """<style>
@page { size: %(size)s %(orient)s; margin: %(margin)smm; }
body { font-family: "Microsoft YaHei","微软雅黑","PingFang SC","Noto Sans CJK SC",sans-serif; font-size: 11pt; line-height: 1.7; color:#222; }
h1,h2,h3 { color:#0b3d91; margin: 1.1em 0 .5em; } h1{font-size:20pt;border-bottom:2px solid #0b3d91;padding-bottom:4px}
table { border-collapse: collapse; width:100%%; margin:.6em 0; } th,td { border:1px solid #999; padding:5px 8px; }
th { background:#eef2fa; } code,pre { font-family: Consolas,"Courier New",monospace; background:#f5f5f5; }
pre { padding:8px; white-space:pre-wrap; } blockquote{border-left:4px solid #ccc;margin:0;padding:0 12px;color:#555}
img{max-width:100%%}
</style>"""


def _chrome_exe():
    cfg = studio_config().get("browser", {}).get("executable", "")
    cands = [cfg] if cfg else []
    cands += [r"C:\Program Files\Google\Chrome\Application\chrome.exe",
              r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
              os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
              r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
              r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"]
    for c in cands:
        if c and pathlib.Path(c).is_file():
            return c
    return None


def _html_to_pdf_file(html_text: str, out_pdf: pathlib.Path, size="A4", landscape=False, margin=12) -> str:
    chrome = _chrome_exe()
    if not chrome:
        return "未找到 Chrome/Edge"
    css = CSS_TEMPLATE % {"size": size, "orient": "landscape" if landscape else "portrait", "margin": margin}
    if "@page" not in html_text:
        if re.search(r"</head>", html_text, re.I):
            html_text = re.sub(r"</head>", css + "</head>", html_text, count=1, flags=re.I)
        elif re.search(r"<html", html_text, re.I):
            html_text = re.sub(r"(<html[^>]*>)", r"\1<head><meta charset='utf-8'>" + css + "</head>", html_text, count=1, flags=re.I)
        else:
            html_text = f"<!doctype html><html><head><meta charset='utf-8'>{css}</head><body>{html_text}</body></html>"
    work = pathlib.Path(tempfile.mkdtemp(prefix="vibe-pdf-"))
    try:
        src = work / "in.html"
        src.write_text(html_text, encoding="utf-8")
        out_pdf.parent.mkdir(parents=True, exist_ok=True)
        if out_pdf.exists():
            out_pdf.unlink()
        r = subprocess.run([chrome, "--headless=new", "--disable-gpu", "--no-first-run", "--no-pdf-header-footer",
                            f"--user-data-dir={work / 'profile'}", f"--print-to-pdf={out_pdf}", src.as_uri()],
                           capture_output=True, timeout=90, creationflags=NOWIN)
        if not out_pdf.is_file():
            return "PDF 生成失败: " + decode_bytes((r.stderr or b"")[-500:])
        return ""
    except subprocess.TimeoutExpired:
        return "Chrome 生成 PDF 超时"
    finally:
        shutil.rmtree(work, ignore_errors=True)


@mcp.tool(annotations=WR)
def office_html_to_pdf(input_path: str = "", html_or_markdown: str = "", output_path: str = "",
                       is_markdown: bool = False, page_size: str = "A4", landscape: bool = False,
                       margin_mm: int = 12, workspace: str = "") -> str:
    """HTML 或 Markdown 转 PDF（Chrome 无头渲染，完美支持中文/CSS/表格/SVG）。可传 input_path(.html/.md) 或直接传内容。"""
    try:
        if input_path:
            src = W.resolve_target(input_path, workspace)
            text = decode_bytes(src.read_bytes())
            is_markdown = is_markdown or src.suffix.lower() in (".md", ".markdown")
            out = W.resolve_target(output_path, workspace) if output_path else src.with_suffix(".pdf")
        else:
            if not html_or_markdown or not output_path:
                return "需要 input_path，或同时提供 html_or_markdown 与 output_path"
            text = html_or_markdown
            out = W.resolve_target(output_path, workspace)
        if is_markdown:
            import markdown
            body = markdown.markdown(text, extensions=["tables", "fenced_code", "sane_lists"])
            text = f"<!doctype html><html><head><meta charset='utf-8'></head><body>{body}</body></html>"
        err = _html_to_pdf_file(text, out, page_size, landscape, margin_mm)
        if err:
            return "错误: " + err
        audit("office_html_to_pdf", _rel(out))
        return f"已生成 {_rel(out)} ({out.stat().st_size} 字节)"
    except Exception as e:
        return f"错误: {e}"


# ============================ docx -> PDF ============================

@mcp.tool(annotations=WR)
def office_docx_to_pdf(input_path: str, output_path: str = "", workspace: str = "") -> str:
    """Word 转 PDF。优先用本机 Word COM 无损导出；其次 LibreOffice；最后降级为 内容->HTML->Chrome PDF。"""
    try:
        src = W.resolve_target(input_path, workspace)
        if not src.is_file():
            return f"不是文件: {src}"
        out = W.resolve_target(output_path, workspace) if output_path else src.with_suffix(".pdf")
        out.parent.mkdir(parents=True, exist_ok=True)
        if out.exists():
            out.unlink()
        # 1) Word COM
        script = ("$ErrorActionPreference='Stop';$w=$null;try{$w=New-Object -ComObject Word.Application;"
                  "$w.Visible=$false;$w.DisplayAlerts=0;"
                  "$d=$w.Documents.Open($env:VS_IN,$false,$true);$d.ExportAsFixedFormat($env:VS_OUT,17);$d.Close($false)}"
                  "finally{if($w){$w.Quit()}}")
        try:
            env = dict(os.environ, VS_IN=str(src), VS_OUT=str(out))
            subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], env=env,
                           capture_output=True, timeout=120, creationflags=NOWIN)
        except subprocess.TimeoutExpired:
            pass
        if out.is_file():
            audit("office_docx_to_pdf", f"word {_rel(out)}")
            return f"已用 Word 导出 {_rel(out)}"
        # 2) LibreOffice
        so = shutil.which("soffice") or shutil.which("libreoffice")
        if so:
            subprocess.run([so, "--headless", "--convert-to", "pdf", "--outdir", str(out.parent), str(src)],
                           capture_output=True, timeout=120, creationflags=NOWIN)
            lo = out.parent / (src.stem + ".pdf")
            if lo.is_file():
                if lo != out:
                    lo.replace(out)
                return f"已用 LibreOffice 导出 {_rel(out)}"
        # 3) 降级：docx -> HTML -> Chrome
        import docx
        d = docx.Document(str(src))
        html = []
        for p in d.paragraphs:
            if not p.text.strip():
                continue
            st = (p.style.name or "").lower()
            if st.startswith("heading") or st == "title":
                lv = re.findall(r"\d", st)
                html.append(f"<h{lv[0] if lv else 1}>{p.text}</h{lv[0] if lv else 1}>")
            else:
                html.append(f"<p>{p.text}</p>")
        for t in d.tables:
            html.append("<table>" + "".join("<tr>" + "".join(f"<td>{c.text}</td>" for c in r.cells) + "</tr>" for r in t.rows) + "</table>")
        err = _html_to_pdf_file("<html><head><meta charset='utf-8'></head><body>" + "\n".join(html) + "</body></html>", out)
        if err:
            return "错误: " + err
        return f"已降级导出 {_rel(out)}（Word/LibreOffice 不可用，版式为简化版）"
    except Exception as e:
        return f"错误: {e}"


# ============================ PDF 操作 ============================

@mcp.tool(annotations=WR)
def office_pdf_ops(action: str, input_paths: list[str], output_path: str = "", page_range: str = "",
                   workspace: str = "") -> str:
    """PDF 操作。action: merge(合并 input_paths) | split(从首个文件提取 page_range 如 '1-3,5') | info。"""
    try:
        from pypdf import PdfReader, PdfWriter
        files = [W.resolve_target(p, workspace) for p in input_paths]
        if action == "info":
            out = []
            for f in files:
                rd = PdfReader(str(f))
                meta = rd.metadata or {}
                out.append(f"{_rel(f)}: {len(rd.pages)} 页, title={meta.get('/Title', '')}, size={f.stat().st_size}B")
            return "\n".join(out)
        if not output_path:
            return "需要 output_path"
        out = W.resolve_target(output_path, workspace)
        out.parent.mkdir(parents=True, exist_ok=True)
        wr = PdfWriter()
        if action == "merge":
            for f in files:
                for pg in PdfReader(str(f)).pages:
                    wr.add_page(pg)
        elif action == "split":
            rd = PdfReader(str(files[0]))
            for i in _pages(page_range, len(rd.pages)):
                wr.add_page(rd.pages[i])
        else:
            return "action 必须是 merge/split/info"
        with open(out, "wb") as fh:
            wr.write(fh)
        audit("office_pdf_ops", f"{action} -> {_rel(out)}")
        return f"已生成 {_rel(out)}（{len(wr.pages)} 页）"
    except Exception as e:
        return f"错误: {e}"


# ============================ OCR (B5) ============================

def _ocr_images(images: list, lang: str) -> str:
    ps1 = HERE / "winrt_ocr.ps1"
    r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
                        str(ps1), "-ImagePaths", "|".join(str(i) for i in images), "-Lang", lang],
                       capture_output=True, timeout=300, creationflags=NOWIN)
    text = decode_bytes(r.stdout or b"")
    # Windows OCR 对中文会在字之间插空格，去掉 CJK 之间的空格
    text = re.sub(r"(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]) +(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])", "", text)
    return text.strip() or ("OCR 无输出: " + decode_bytes(r.stderr or b"")[-300:])


@mcp.tool(annotations=RO)
def office_ocr(path: str, start_page: int = 1, end_page: int = 10, lang: str = "zh-Hans-CN",
               workspace: str = "") -> str:
    """离线 OCR（Windows 原生引擎，支持中英文）。path 可为图片(png/jpg/bmp)或扫描版 PDF（按页渲染后识别）。"""
    try:
        f = W.resolve_target(path, workspace)
        if not f.is_file():
            return f"不是文件: {f}"
        ext = f.suffix.lower()
        if ext in (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".gif"):
            return _cap(_ocr_images([f], lang))
        if ext == ".pdf":
            import pypdfium2 as pdfium
            pdf = pdfium.PdfDocument(str(f))
            total = len(pdf)
            work = pathlib.Path(tempfile.mkdtemp(prefix="vibe-ocr-"))
            try:
                imgs = []
                for i in range(max(1, start_page) - 1, min(total, end_page)):
                    pdf[i].render(scale=2.0).to_pil().save(work / f"p{i + 1:04d}.png")
                    imgs.append(work / f"p{i + 1:04d}.png")
                return _cap(f"共 {total} 页，识别第 {start_page}-{min(total, end_page)} 页\n" + _ocr_images(imgs, lang))
            finally:
                shutil.rmtree(work, ignore_errors=True)
        return f"不支持的类型: {ext}"
    except Exception as e:
        return f"错误: {e}"


@mcp.tool(annotations=RO)
def office_scan(path: str = ".", workspace: str = "") -> str:
    """扫描目录下的办公文档(docx/xlsx/pptx/pdf/图片)清单及大小。"""
    try:
        base = W.resolve_target(path, workspace)
        exts = {".docx", ".xlsx", ".xlsm", ".pptx", ".pdf", ".png", ".jpg", ".jpeg", ".html"}
        rows = []
        for r, dirs, files in os.walk(base):
            dirs[:] = [d for d in dirs if d.lower() not in {"node_modules", ".git", ".venv", "target", "dist"}]
            for n in sorted(files):
                if pathlib.Path(n).suffix.lower() in exts and not n.startswith("~$"):
                    p = pathlib.Path(r) / n
                    rows.append(f"{_rel(p)}  ({p.stat().st_size}B)")
                    if len(rows) >= 200:
                        return "\n".join(rows) + "\n... 已截断"
        return "\n".join(rows) or "无办公文档"
    except Exception as e:
        return f"错误: {e}"


# ============================ 图片处理 (B4) ============================

@mcp.tool(annotations=WR)
def image_process(action: str, input_path: str, output_path: str = "", width: int = 0, height: int = 0,
                  box: list[int] | None = None, quality: int = 85, format: str = "", workspace: str = "") -> str:
    """图片处理。action: info | resize(width/height，仅给一个则等比) | crop(box=[左,上,右,下]) | compress(quality 1-95) | convert(format=png/jpg/webp/bmp)。"""
    try:
        from PIL import Image
        src = W.resolve_target(input_path, workspace)
        if not src.is_file():
            return f"不是文件: {src}"
        im = Image.open(src)
        if action == "info":
            return f"{_rel(src)}: {im.width}x{im.height} mode={im.mode} format={im.format} size={src.stat().st_size}B"
        if not output_path:
            return "需要 output_path"
        out = W.resolve_target(output_path, workspace)
        out.parent.mkdir(parents=True, exist_ok=True)
        if action == "resize":
            if width and height:
                im = im.resize((width, height), Image.LANCZOS)
            elif width:
                im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
            elif height:
                im = im.resize((round(im.width * height / im.height), height), Image.LANCZOS)
            else:
                return "需要 width 或 height"
        elif action == "crop":
            if not box or len(box) != 4:
                return "需要 box=[左,上,右,下]"
            im = im.crop(tuple(box))
        elif action in ("compress", "convert"):
            pass
        else:
            return "action 必须是 info/resize/crop/compress/convert"
        fmt = (format or out.suffix.lstrip(".") or "png").lower()
        fmt = {"jpg": "jpeg"}.get(fmt, fmt)
        if fmt == "jpeg" and im.mode in ("RGBA", "P", "LA"):
            im = im.convert("RGB")
        kw = {"quality": max(1, min(quality, 95)), "optimize": True} if fmt in ("jpeg", "webp") else {}
        im.save(out, format=fmt.upper(), **kw)
        audit("image_process", f"{action} {_rel(src)} -> {_rel(out)}")
        return f"已生成 {_rel(out)}: {im.width}x{im.height}, {out.stat().st_size}B（原 {src.stat().st_size}B）"
    except Exception as e:
        return f"错误: {e}"


if __name__ == "__main__":
    mcp.run(transport="stdio")
