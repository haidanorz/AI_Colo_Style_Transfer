"""图片服务：只允许白名单根目录下的图片，按需生成缩略图。"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

from starlette.responses import FileResponse, JSONResponse

from . import artifacts, config

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}

try:  # 缩略图是可选的：没有 Pillow 也能跑，只是原图直出
    from PIL import Image, ImageOps
except Exception:  # noqa: BLE001
    Image = None  # type: ignore[assignment]
    ImageOps = None  # type: ignore[assignment]


def error(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"ok": False, "error": message}, status_code=status)


def _thumbnail(source: Path, width: int) -> Path | None:
    if Image is None or ImageOps is None:
        return None
    try:
        stamp = source.stat().st_mtime_ns
    except OSError:
        return None
    key = hashlib.sha1(f"{source.resolve()}|{stamp}|{width}".encode("utf-8")).hexdigest()[:24]
    config.THUMB_DIR.mkdir(parents=True, exist_ok=True)
    target = config.THUMB_DIR / f"{key}.jpg"
    if target.is_file() and target.stat().st_size > 0:
        return target
    try:
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image)
            if image.mode not in ("RGB", "L"):
                image = image.convert("RGB")
            ratio = width / max(1, image.width)
            if ratio < 1:
                height = max(1, int(round(image.height * ratio)))
                image = image.resize((width, height), Image.LANCZOS)
            tmp = target.with_suffix(".tmp")
            image.save(tmp, "JPEG", quality=84, optimize=True, progressive=True)
            os.replace(tmp, target)
        return target
    except Exception:  # noqa: BLE001 - 解码失败就退回原图
        return None


def media_response(settings: dict, raw_path: str, width: int | None) -> FileResponse | JSONResponse:
    if not raw_path:
        return error("缺少 path 参数")
    try:
        source = Path(raw_path)
    except (OSError, ValueError):
        return error("路径非法")

    if not source.is_file():
        return error(f"文件不存在：{source.name}", status=404)
    if source.suffix.lower() not in IMAGE_SUFFIXES:
        return error("只允许读取图片文件", status=415)
    if not artifacts.is_allowed(source, settings):
        return error("路径不在允许的根目录内", status=403)

    served = source
    if width:
        width = max(64, min(2400, int(width)))
        thumb = _thumbnail(source, width)
        if thumb:
            served = thumb

    return FileResponse(
        served,
        headers={"Cache-Control": "public, max-age=600"},
    )
