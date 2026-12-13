# -*- coding: utf-8 -*-
"""
Gemini-VibeStudio 3.0 品牌图标生成器
设计方案：曜石双翼星棱 (Obsidian V-Spark)
- 零 numpy 依赖：纯标准库 + Pillow (1024x1024 高精超采样渲染 + SVG 同源输出)
- 标准 Windows 混合 ICO 容器：
  16/24/32/48/64/128px 为 32-bit BGRA DIB BMP (planes=1)
  256px 为 PNG 帧 (wPlanes=1, wBitCount=32)
"""

from __future__ import annotations

import io
import math
import struct
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DESKTOP_ASSETS_DIR = PROJECT_ROOT / "desktop" / "assets"
LAUNCHER_DIR = PROJECT_ROOT / "launcher"

ICON_SIZES = [16, 24, 32, 48, 64, 128, 256]
CANVAS = 1024


def squircle_polygon(size: int, margin: float, power: float = 4.6, steps: int = 240) -> list[tuple[float, float]]:
    """采样高精度超椭圆轮廓点集。"""
    half = size * 0.5
    radius = half - margin
    pts: list[tuple[float, float]] = []
    for i in range(steps):
        theta = (2.0 * math.pi * i) / steps
        c = math.cos(theta)
        s = math.sin(theta)
        denom = (abs(c) ** power + abs(s) ** power) ** (1.0 / power)
        pts.append((half + (radius * c) / denom, half + (radius * s) / denom))
    return pts


def render_squircle_mask(size: int, margin: float, power: float = 4.6) -> Image.Image:
    """用 2x 超采样绘制抗锯齿超椭圆灰度蒙版。"""
    ss = size * 2
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    pts = squircle_polygon(ss, margin * 2.0, power=power, steps=320)
    draw.polygon(pts, fill=255)
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def make_vertical_gradient(size: int, top_rgb: tuple[int, int, int], bot_rgb: tuple[int, int, int], y0: float, y1: float) -> Image.Image:
    """生成指定垂直区间的高精线性渐变 RGB 图像。"""
    grad_1d = Image.new("RGB", (1, size))
    px = grad_1d.load()
    span = max(1.0, y1 - y0)
    for y in range(size):
        t = min(1.0, max(0.0, (y - y0) / span))
        r = int(round(top_rgb[0] * (1.0 - t) + bot_rgb[0] * t))
        g = int(round(top_rgb[1] * (1.0 - t) + bot_rgb[1] * t))
        b = int(round(top_rgb[2] * (1.0 - t) + bot_rgb[2] * t))
        px[0, y] = (r, g, b)
    return grad_1d.resize((size, size), Image.Resampling.NEAREST)


def composite_straight(dst: Image.Image, src_rgb: Image.Image, alpha_mask: Image.Image) -> Image.Image:
    """将 RGB + Alpha 蒙版图层非破坏合成到目标 RGBA 画布。"""
    layer = src_rgb.convert("RGBA")
    layer.putalpha(alpha_mask)
    return Image.alpha_composite(dst, layer)


def render_obsidian_base(size: int = CANVAS) -> Image.Image:
    """绘制深午夜炭蓝超椭圆底座与极细冷月金属微高光。"""
    outer_mask = render_squircle_mask(size, margin=56.0)
    rim_mask = render_squircle_mask(size, margin=58.5)
    fill_mask = render_squircle_mask(size, margin=63.0)

    # 最外圈 2.5px 深炭收边（保障浅色背景边缘锐利）
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    outer_rgb = Image.new("RGB", (size, size), (12, 18, 30))
    canvas = composite_straight(canvas, outer_rgb, outer_mask)

    # 极细 4.5px 冷月金属内高光环（上亮下暗渐变，避免套框感且在黑底 taskbar 保持高级轮廓）
    rim_rgb = make_vertical_gradient(size, (148, 184, 236), (44, 64, 98), 58.5, size - 58.5)
    canvas = composite_straight(canvas, rim_rgb, rim_mask)

    # 底座主体：深午夜炭蓝渐变 + 中心偏上柔和靛蓝聚光
    body_rgb = make_vertical_gradient(size, (19, 28, 47), (7, 10, 18), 63.0, size - 63.0)
    rad = Image.radial_gradient("L")
    rad = ImageChops.invert(rad).resize((size, size), Image.Resampling.BILINEAR)
    g_rgb = Image.new("RGB", (size, size), (44, 78, 138))
    shifted_rad = rad.transform((size, size), Image.Transform.AFFINE, (1.15, 0, -size * 0.075, 0, 1.0, size * 0.14))
    shifted_rad = shifted_rad.point(lambda v: int((v / 255.0) ** 1.75 * 92))
    body_rgba = composite_straight(body_rgb.convert("RGBA"), g_rgb, shifted_rad)

    canvas = composite_straight(canvas, body_rgba.convert("RGB"), fill_mask)
    return canvas


def polygon_gradient_layer(
    size: int,
    points: list[tuple[float, float]],
    top_rgb: tuple[int, int, int],
    bot_rgb: tuple[int, int, int],
    y0: float,
    y1: float,
    accent_points: list[tuple[float, float]] | None = None,
    accent_alpha: int = 0,
) -> Image.Image:
    """绘制带有垂直渐变及可选微折面高光的高精多边形图层。"""
    ss = size * 2
    mask = Image.new("L", (ss, ss), 0)
    ImageDraw.Draw(mask).polygon([(x * 2.0, y * 2.0) for x, y in points], fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)

    grad_rgb = make_vertical_gradient(size, top_rgb, bot_rgb, y0, y1)
    layer = grad_rgb.convert("RGBA")
    layer.putalpha(mask)

    if accent_points and accent_alpha > 0:
        amask = Image.new("L", (ss, ss), 0)
        ImageDraw.Draw(amask).polygon([(x * 2.0, y * 2.0) for x, y in accent_points], fill=accent_alpha)
        amask = amask.resize((size, size), Image.Resampling.LANCZOS)
        amask = ImageChops.darker(amask, mask)
        highlight = Image.new("RGBA", (size, size), (248, 252, 255, 255))
        highlight.putalpha(amask)
        layer = Image.alpha_composite(layer, highlight)

    return layer


def build_four_point_spark_points(
    cx: float, cy: float, outer_r_v: float, outer_r_h: float, inner_r: float
) -> list[tuple[float, float]]:
    """生成平滑纤锐的四芒星贝塞尔曲线轮廓点集。"""
    curves = [
        ((cx, cy - outer_r_v), (cx + inner_r * 0.28, cy - inner_r * 0.85), (cx + inner_r * 0.85, cy - inner_r * 0.28), (cx + outer_r_h, cy)),
        ((cx + outer_r_h, cy), (cx + inner_r * 0.85, cy + inner_r * 0.28), (cx + inner_r * 0.28, cy + inner_r * 0.85), (cx, cy + outer_r_v)),
        ((cx, cy + outer_r_v), (cx - inner_r * 0.28, cy + inner_r * 0.85), (cx - inner_r * 0.85, cy + inner_r * 0.28), (cx - outer_r_h, cy)),
        ((cx - outer_r_h, cy), (cx - inner_r * 0.85, cy - inner_r * 0.28), (cx - inner_r * 0.28, cy - inner_r * 0.85), (cx, cy - outer_r_v)),
    ]
    pts: list[tuple[float, float]] = []
    steps = 40
    for p0, p1, p2, p3 in curves:
        for i in range(steps):
            t = i / steps
            mt = 1.0 - t
            x = (mt**3) * p0[0] + 3 * (mt**2) * t * p1[0] + 3 * mt * (t**2) * p2[0] + (t**3) * p3[0]
            y = (mt**3) * p0[1] + 3 * (mt**2) * t * p1[1] + 3 * mt * (t**2) * p2[1] + (t**3) * p3[1]
            pts.append((x, y))
    return pts


def render_master_icon() -> Image.Image:
    """合成 1024x1024 曜石双翼星棱主图标。"""
    canvas = render_obsidian_base(CANVAS)

    # 1. 克制的冰蓝环境微光，烘托星棱主体
    halo = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    ImageDraw.Draw(halo).ellipse((240, 210, 784, 790), fill=(96, 165, 250, 34))
    halo = halo.filter(ImageFilter.GaussianBlur(radius=68))
    canvas = Image.alpha_composite(canvas, halo)

    # 2. 左翼：铂金冷白折棱
    left_wing = [
        (218.0, 358.0),
        (352.0, 358.0),
        (512.0, 672.0),
        (512.0, 816.0),
        (468.0, 816.0),
    ]
    left_facet = [
        (218.0, 358.0),
        (298.0, 358.0),
        (488.0, 786.0),
        (468.0, 816.0),
    ]
    left_layer = polygon_gradient_layer(
        CANVAS,
        left_wing,
        top_rgb=(255, 255, 255),
        bot_rgb=(210, 224, 244),
        y0=358.0,
        y1=816.0,
        accent_points=left_facet,
        accent_alpha=38,
    )

    # 3. 右翼：微晶冰蓝折棱
    right_wing = [
        (806.0, 358.0),
        (672.0, 358.0),
        (512.0, 672.0),
        (512.0, 816.0),
        (556.0, 816.0),
    ]
    right_facet = [
        (806.0, 358.0),
        (726.0, 358.0),
        (536.0, 786.0),
        (556.0, 816.0),
    ]
    right_layer = polygon_gradient_layer(
        CANVAS,
        right_wing,
        top_rgb=(176, 218, 255),
        bot_rgb=(86, 152, 244),
        y0=358.0,
        y1=816.0,
        accent_points=right_facet,
        accent_alpha=42,
    )

    canvas = Image.alpha_composite(canvas, right_layer)
    canvas = Image.alpha_composite(canvas, left_layer)

    # 居中交接暗折痕
    crease = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    ImageDraw.Draw(crease).line([(512, 672), (512, 816)], fill=(38, 66, 114, 110), width=4)
    canvas = Image.alpha_composite(canvas, crease)

    # 4. 正上方四芒星 (Spark)：保留呼吸间隙，小尺寸不粘连
    spark_cx, spark_cy = 512.0, 314.0
    spark_glow = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    ImageDraw.Draw(spark_glow).ellipse(
        (spark_cx - 120, spark_cy - 120, spark_cx + 120, spark_cy + 120),
        fill=(147, 197, 253, 84),
    )
    spark_glow = spark_glow.filter(ImageFilter.GaussianBlur(radius=32))
    canvas = Image.alpha_composite(canvas, spark_glow)

    spark_pts = build_four_point_spark_points(
        cx=spark_cx, cy=spark_cy, outer_r_v=134.0, outer_r_h=128.0, inner_r=43.0
    )
    spark_layer = polygon_gradient_layer(
        CANVAS,
        spark_pts,
        top_rgb=(255, 255, 255),
        bot_rgb=(219, 236, 255),
        y0=spark_cy - 134.0,
        y1=spark_cy + 134.0,
    )
    canvas = Image.alpha_composite(canvas, spark_layer)

    # 按最外围 squircle 裁切，清理高斯光晕溢出边缘的半透明噪点
    clip_mask = render_squircle_mask(CANVAS, margin=56.0)
    final_alpha = ImageChops.darker(canvas.getchannel("A"), clip_mask)
    canvas.putalpha(final_alpha)
    return canvas


def build_dib_bmp_bytes(img: Image.Image) -> bytes:
    """将 RGBA 图像编码为 Windows ICO 标准 32-bit BGRA DIB BMP（不含文件头，含 AND 掩码）。"""
    w, h = img.size
    flipped = img.convert("RGBA").transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    r_ch, g_ch, b_ch, a_ch = flipped.split()
    bgra = Image.merge("RGBA", (b_ch, g_ch, r_ch, a_ch)).tobytes()

    alpha_bytes = a_ch.tobytes()
    and_stride = ((w + 31) // 32) * 4
    and_rows = bytearray()
    for y in range(h):
        row_bits = bytearray(and_stride)
        row_offset = y * w
        for x in range(w):
            if alpha_bytes[row_offset + x] == 0:
                row_bits[x >> 3] |= 0x80 >> (x & 7)
        and_rows.extend(row_bits)

    bi_size_image = len(bgra) + len(and_rows)
    header = struct.pack(
        "<IiiHHIIiiII",
        40,
        w,
        h * 2,
        1,
        32,
        0,
        bi_size_image,
        0,
        0,
        0,
        0,
    )
    return header + bgra + bytes(and_rows)


def downsample_frame(master: Image.Image, target_size: int) -> Image.Image:
    """针对中小尺寸图标优化降采样锐度，保持边缘干净锐利。"""
    frame = master.resize((target_size, target_size), Image.Resampling.LANCZOS)
    if target_size <= 32:
        frame = frame.filter(ImageFilter.UnsharpMask(radius=0.65, percent=45, threshold=2))
    elif target_size <= 64:
        frame = frame.filter(ImageFilter.UnsharpMask(radius=0.8, percent=25, threshold=3))
    return frame


def save_windows_ico(master: Image.Image, ico_path: Path, sizes: list[int] = ICON_SIZES) -> None:
    """写出标准混合多帧 Windows .ico（<=128px 为 DIB BMP，256px 为 PNG）。"""
    payloads: list[tuple[int, bytes]] = []
    for sz in sizes:
        frame = downsample_frame(master, sz)
        if sz >= 256:
            buf = io.BytesIO()
            frame.save(buf, format="PNG", optimize=True)
            payloads.append((sz, buf.getvalue()))
        else:
            payloads.append((sz, build_dib_bmp_bytes(frame)))

    count = len(payloads)
    offset = 6 + 16 * count
    out = bytearray(struct.pack("<HHH", 0, 1, count))
    data_blobs = bytearray()

    for sz, blob in payloads:
        bw = 0 if sz >= 256 else sz
        bh = 0 if sz >= 256 else sz
        entry = struct.pack(
            "<BBBBHHII",
            bw,
            bh,
            0,
            0,
            1,
            32,
            len(blob),
            offset,
        )
        out.extend(entry)
        data_blobs.extend(blob)
        offset += len(blob)

    ico_path.parent.mkdir(parents=True, exist_ok=True)
    ico_path.write_bytes(bytes(out) + bytes(data_blobs))


def build_svg_source() -> str:
    """生成与光栅图标视觉 100% 同源的高精 SVG 矢量图标（viewBox 0 0 256 256）。"""
    pts: list[str] = []
    steps = 96
    r = 114.0
    p = 4.6
    for i in range(steps):
        theta = (2.0 * math.pi * i) / steps
        c = math.cos(theta)
        s = math.sin(theta)
        denom = (abs(c) ** p + abs(s) ** p) ** (1.0 / p)
        x = 128.0 + (r * c) / denom
        y = 128.0 + (r * s) / denom
        pts.append(f"{'M' if i == 0 else 'L'}{x:.2f},{y:.2f}")
    squircle_d = " ".join(pts) + " Z"

    left_d = "M54.50,89.50 L88.00,89.50 L128.00,168.00 L128.00,204.00 L117.00,204.00 Z"
    right_d = "M201.50,89.50 L168.00,89.50 L128.00,168.00 L128.00,204.00 L139.00,204.00 Z"
    cx, cy, rv, rh, ir = 128.0, 78.5, 33.5, 32.0, 10.75
    spark_d = (
        f"M{cx:.2f},{cy - rv:.2f} "
        f"C{cx + ir * 0.28:.2f},{cy - ir * 0.85:.2f} {cx + ir * 0.85:.2f},{cy - ir * 0.28:.2f} {cx + rh:.2f},{cy:.2f} "
        f"C{cx + ir * 0.85:.2f},{cy + ir * 0.28:.2f} {cx + ir * 0.28:.2f},{cy + ir * 0.85:.2f} {cx:.2f},{cy + rv:.2f} "
        f"C{cx - ir * 0.28:.2f},{cy + ir * 0.85:.2f} {cx - ir * 0.85:.2f},{cy + ir * 0.28:.2f} {cx - rh:.2f},{cy:.2f} "
        f"C{cx - ir * 0.85:.2f},{cy - ir * 0.28:.2f} {cx - ir * 0.28:.2f},{cy - ir * 0.85:.2f} {cx:.2f},{cy - rv:.2f} Z"
    )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" fill="none">
  <defs>
    <radialGradient id="obsidianBg" cx="50%" cy="35%" r="68%">
      <stop offset="0%" stop-color="#1E2C47" />
      <stop offset="55%" stop-color="#0D1422" />
      <stop offset="100%" stop-color="#070A11" />
    </radialGradient>
    <linearGradient id="rimStroke" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#86ADDF" stop-opacity="0.72" />
      <stop offset="100%" stop-color="#2D4263" stop-opacity="0.55" />
    </linearGradient>
    <linearGradient id="leftWingGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" />
      <stop offset="100%" stop-color="#D2E0F4" />
    </linearGradient>
    <linearGradient id="rightWingGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#B0DAFF" />
      <stop offset="100%" stop-color="#5698F4" />
    </linearGradient>
    <linearGradient id="sparkGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" />
      <stop offset="100%" stop-color="#DBECFF" />
    </linearGradient>
  </defs>
  <path d="{squircle_d}" fill="url(#obsidianBg)" stroke="url(#rimStroke)" stroke-width="3.2" />
  <path d="{right_d}" fill="url(#rightWingGrad)" />
  <path d="{left_d}" fill="url(#leftWingGrad)" />
  <line x1="128" y1="166.5" x2="128" y2="202.5" stroke="#264272" stroke-opacity="0.45" stroke-width="1.2" />
  <path d="{spark_d}" fill="url(#sparkGrad)" />
</svg>
"""


def main() -> None:
    DESKTOP_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    LAUNCHER_DIR.mkdir(parents=True, exist_ok=True)

    master = render_master_icon()

    ico_desktop = DESKTOP_ASSETS_DIR / "app-icon.ico"
    ico_launcher = LAUNCHER_DIR / "icon.ico"
    png_512 = DESKTOP_ASSETS_DIR / "app-icon.png"
    png_64 = DESKTOP_ASSETS_DIR / "app-icon-64.png"
    svg_path = DESKTOP_ASSETS_DIR / "app-icon.svg"

    save_windows_ico(master, ico_desktop)
    save_windows_ico(master, ico_launcher)

    downsample_frame(master, 512).save(png_512, format="PNG", optimize=True)
    downsample_frame(master, 64).save(png_64, format="PNG", optimize=True)
    svg_path.write_text(build_svg_source(), encoding="utf-8")

    print(f"[OK] Generated {ico_desktop}")
    print(f"[OK] Generated {ico_launcher}")
    print(f"[OK] Generated {png_512}")
    print(f"[OK] Generated {png_64}")
    print(f"[OK] Generated {svg_path}")


if __name__ == "__main__":
    main()
