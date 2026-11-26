"""本地配置：数据源路径、处理方式与模型接口。"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

PKG_DIR = Path(__file__).resolve().parent
WORKSPACE = PKG_DIR.parent
# 两种布局都支持：colorui 与算法包平级，或 colorui 就在仓库根目录下。
_SIBLING_REPO = WORKSPACE / "基于先验图片的AI自动风格化调色修图"
DEFAULT_REPO = _SIBLING_REPO if _SIBLING_REPO.is_dir() else WORKSPACE
DEFAULT_EXAMPLES = DEFAULT_REPO / "examples"
DEFAULT_MCP_REPO = WORKSPACE / "AI-generated-xmp-file-interface-plugin-for-lightroom-cc" / "mcp"
CONFIG_PATH = PKG_DIR / "config.json"
CACHE_DIR = PKG_DIR / "cache"
THUMB_DIR = CACHE_DIR / "thumbs"


def defaults() -> dict[str, Any]:
    home = Path.home()
    return {
        "sessions_root": str(home / "Pictures" / "Lightroom" / "online_decode_sessions" / "sessions"),
        "package_roots": [str(WORKSPACE)] + ([str(DEFAULT_EXAMPLES)] if DEFAULT_EXAMPLES.is_dir() else []),
        "repo_root": str(DEFAULT_REPO),
        "lr_queue": str(home / "Pictures" / "Lightroom" / "AI-XMP-Color-Importer.lrdevplugin" / "queue"),
        "lr_mcp_repo": str(DEFAULT_MCP_REPO) if DEFAULT_MCP_REPO.is_dir() else "",
        "model": {"provider": "api", "endpoint": "", "model": "", "key": ""},
    }


def _merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = {**out[key], **value}
        else:
            out[key] = value
    return out


def load() -> dict[str, Any]:
    data: dict[str, Any] = {}
    if CONFIG_PATH.is_file():
        try:
            raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                data = raw
        except (OSError, ValueError):
            data = {}
    return _merge(defaults(), data)


def save(patch: dict[str, Any]) -> dict[str, Any]:
    current = load()
    merged = _merge(current, patch)
    merged["package_roots"] = [str(item) for item in (merged.get("package_roots") or []) if str(item).strip()]
    if not merged["package_roots"]:
        merged["package_roots"] = defaults()["package_roots"]
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, CONFIG_PATH)
    return merged


def public(settings: dict[str, Any]) -> dict[str, Any]:
    """给前端的视图：密钥只回显尾四位。"""
    model = dict(settings.get("model") or {})
    model.setdefault("provider", "api")
    key = str(model.pop("key", "") or "")
    model["has_key"] = bool(key)
    model["key_hint"] = ("…" + key[-4:]) if len(key) >= 4 else ("…" if key else "")
    return {
        "sessions_root": settings.get("sessions_root", ""),
        "package_roots": list(settings.get("package_roots") or []),
        "repo_root": settings.get("repo_root", ""),
        "lr_queue": settings.get("lr_queue", ""),
        "lr_mcp_repo": settings.get("lr_mcp_repo", ""),
        "model": model,
        "workspace": str(WORKSPACE),
        "config_path": str(CONFIG_PATH),
    }
