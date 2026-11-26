"""本地只读 Web 服务。"""

from __future__ import annotations

import mimetypes
import platform
import sys
from pathlib import Path
from typing import Any, Awaitable, Callable

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from . import artifacts, build as build_service, config, decode as decode_service, media
from . import __version__

WEB_DIR = Path(__file__).resolve().parent / "web"

# Windows 注册表可能把 .js 映射成 text/plain，浏览器会拒绝执行 ES module。
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/jpeg", ".jpg")


def _json(payload: Any, status: int = 200) -> JSONResponse:
    return JSONResponse(payload, status_code=status)


def _guard(handler: Callable[[Request], Awaitable[Response]]) -> Callable[[Request], Awaitable[Response]]:
    async def wrapped(request: Request) -> Response:
        try:
            return await handler(request)
        except Exception as exc:  # noqa: BLE001 - 本地工具，错误要原样回给界面
            return _json({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status=500)

    return wrapped


def _decode_guard(handler: Callable[[Request], Awaitable[Response]]) -> Callable[[Request], Awaitable[Response]]:
    async def wrapped(request: Request) -> Response:
        try:
            return await handler(request)
        except decode_service.DecodeError as exc:
            return _json({"ok": False, "code": exc.code, "error": exc.message}, status=400)
        except Exception as exc:  # noqa: BLE001
            return _json({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status=500)

    return wrapped


def _build_guard(handler: Callable[[Request], Awaitable[Response]]) -> Callable[[Request], Awaitable[Response]]:
    async def wrapped(request: Request) -> Response:
        try:
            return await handler(request)
        except build_service.BuildError as exc:
            return _json({"ok": False, "code": exc.code, "error": exc.message}, status=400)
        except Exception as exc:  # noqa: BLE001
            return _json({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status=500)

    return wrapped


@_guard
async def health(request: Request) -> Response:
    settings = config.load()
    sessions = Path(str(settings.get("sessions_root") or ""))
    repo = Path(str(settings.get("repo_root") or ""))
    packages = artifacts.list_packages(settings)
    return _json({
        "ok": True,
        "name": "colorui",
        "version": __version__,
        "python": platform.python_version(),
        "executable": sys.executable,
        "config_path": str(config.CONFIG_PATH),
        "checks": {
            "sessions_root": {
                "ok": sessions.is_dir(),
                "path": str(sessions),
                "session_count": len(artifacts.list_sessions(settings)),
            },
            "repo_root": {"ok": repo.is_dir(), "path": str(repo)},
            "lr_mcp_repo": {
                "ok": (Path(str(settings.get("lr_mcp_repo") or "")) / "ai_color_mcp" / "queue_bridge.py").is_file(),
                "path": str(settings.get("lr_mcp_repo") or ""),
            },
            "packages": {"ok": bool(packages), "count": len(packages)},
            "thumbnail": {"ok": media.Image is not None, "message": "Pillow 可用" if media.Image else "Pillow 缺失，原图直出"},
        },
        "plugin": artifacts.plugin_status(settings),
    })


@_guard
async def overview(request: Request) -> Response:
    settings = config.load()
    return _json({"ok": True, **artifacts.overview(settings)})


@_guard
async def sessions(request: Request) -> Response:
    settings = config.load()
    items = artifacts.list_sessions(settings)
    return _json({"ok": True, "total": len(items), "items": items})


@_guard
async def session_detail(request: Request) -> Response:
    settings = config.load()
    sid = request.path_params.get("sid", "")
    data = artifacts.get_session(settings, sid)
    if data is None:
        return _json({"ok": False, "error": f"会话不存在：{sid}"}, status=404)
    return _json({"ok": True, **data})


@_guard
async def session_round(request: Request) -> Response:
    settings = config.load()
    sid = request.path_params.get("sid", "")
    try:
        number = int(request.path_params.get("number", "0"))
    except (TypeError, ValueError):
        return _json({"ok": False, "error": "轮次必须是整数"}, status=400)
    data = artifacts.get_round(settings, sid, number)
    if data is None:
        return _json({"ok": False, "error": f"第 {number} 轮不存在"}, status=404)
    return _json({"ok": True, **data})


@_guard
async def session_report(request: Request) -> Response:
    settings = config.load()
    sid = request.path_params.get("sid", "")
    data = artifacts.get_session(settings, sid)
    if not data:
        return _json({"ok": False, "error": "会话不存在"}, status=404)
    report = Path(str(data.get("root") or "")) / "decode_report.json"
    if not report.is_file():
        return _json({"ok": False, "error": "该会话没有 decode_report.json"}, status=404)
    return FileResponse(
        report,
        media_type="application/json",
        filename=f"{sid}_decode_report.json",
    )


@_guard
async def packages(request: Request) -> Response:
    settings = config.load()
    return _json({"ok": True, "items": artifacts.list_packages(settings)})


@_guard
async def settings_get(request: Request) -> Response:
    return _json({"ok": True, **config.public(config.load())})


@_guard
async def settings_put(request: Request) -> Response:
    body = await request.json()
    if not isinstance(body, dict):
        return _json({"ok": False, "error": "请求体必须是 JSON 对象"}, status=400)
    patch: dict[str, Any] = {}
    for key in ("sessions_root", "repo_root", "lr_queue", "lr_mcp_repo"):
        if key in body:
            patch[key] = str(body[key] or "").strip()
    if "package_roots" in body:
        raw = body["package_roots"]
        if isinstance(raw, str):
            raw = [line for line in raw.splitlines()]
        patch["package_roots"] = [str(item).strip() for item in (raw or []) if str(item).strip()]
    if isinstance(body.get("model"), dict):
        model = {}
        raw_provider = str(body["model"].get("provider") or "api").strip().lower()
        model["provider"] = raw_provider if raw_provider in ("api", "workbuddy") else "api"
        for key in ("endpoint", "model", "key"):
            if key in body["model"]:
                model[key] = str(body["model"][key] or "").strip()
        patch["model"] = model

    saved = config.save(patch)
    warnings = []
    if not Path(str(saved.get("sessions_root") or "")).is_dir():
        warnings.append("会话根目录当前不存在，列表会是空的。")
    if not Path(str(saved.get("repo_root") or "")).is_dir():
        warnings.append("仓库路径不存在，库校验会不可用。")
    return _json({"ok": True, "warnings": warnings, **config.public(saved)})



# ------------------------------ 建档 ------------------------------


@_build_guard
async def build_preflight(request: Request) -> Response:
    body = await request.json()
    data = build_service.preflight(str((body or {}).get("input_dir") or ""))
    return _json({"ok": True, **data})


@_build_guard
async def build_preprocess(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    job = build_service.start_preprocess(
        settings,
        str((body or {}).get("input_dir") or ""),
        str((body or {}).get("output_dir") or ""),
    )
    return _json({"ok": True, "job": job})


@_build_guard
async def build_start(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    summary = build_service.start_build(
        settings,
        str((body or {}).get("input_dir") or ""),
        str((body or {}).get("build_root") or ""),
        limit=int((body or {}).get("limit") or 0),
        overwrite=bool((body or {}).get("overwrite")),
    )
    return _json({"ok": True, **summary})


@_build_guard
async def build_status(request: Request) -> Response:
    settings = config.load()
    root = request.query_params.get("build_root", "")
    return _json({"ok": True, **build_service.build_overview(settings, root)})


@_build_guard
async def build_analyze(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    job = build_service.start_analyze(
        settings,
        str((body or {}).get("build_root") or ""),
        max_images=int((body or {}).get("max_images") or 0),
    )
    return _json({"ok": True, "job": job})


@_build_guard
async def build_finalize(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    return _json({"ok": True, **build_service.finalize(settings, str((body or {}).get("build_root") or ""))})


@_build_guard
async def build_compose(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    data = build_service.compose_only(settings, str((body or {}).get("build_root") or ""))
    return _json({"ok": True, **data})


@_build_guard
async def build_package(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    data = build_service.package(
        settings,
        str((body or {}).get("build_root") or ""),
        str((body or {}).get("out_dir") or ""),
        overwrite=bool((body or {}).get("overwrite")),
    )
    return _json({"ok": True, **data})


@_build_guard
async def build_job(request: Request) -> Response:
    job = build_service.get_job(request.path_params.get("jid", ""))
    if not job:
        return _json({"ok": False, "error": "任务不存在或已被清理"}, status=404)
    return _json({"ok": True, "job": job})


@_build_guard
async def build_job_cancel(request: Request) -> Response:
    job = build_service.cancel_job(request.path_params.get("jid", ""))
    return _json({"ok": True, "job": job})



# ------------------------------ 调色 ------------------------------


@_decode_guard
async def decode_readiness(request: Request) -> Response:
    settings = config.load()
    data = decode_service.readiness(settings)
    data["recent_photos"] = decode_service.recent_photos(settings)
    data["packages"] = artifacts.list_packages(settings)
    return _json({"ok": True, **data})


@_decode_guard
async def decode_start(request: Request) -> Response:
    body = await request.json()
    settings = config.load()
    data = decode_service.start(
        settings,
        str((body or {}).get("photo") or ""),
        str((body or {}).get("package") or ""),
        intent=str((body or {}).get("intent") or ""),
        max_rounds=int((body or {}).get("max_rounds") or 3),
        strength=float((body or {}).get("strength") or 1.0),
    )
    return _json({"ok": True, **data})


@_decode_guard
async def decode_run(request: Request) -> Response:
    record = decode_service.run_status(request.path_params.get("sid", ""))
    if not record:
        return _json({"ok": False, "error": "没有这个运行记录"}, status=404)
    return _json({"ok": True, "run": record})


async def index(request: Request) -> Response:
    target = WEB_DIR / "index.html"
    if not target.is_file():
        return HTMLResponse("<h1>colorui</h1><p>缺少 web/index.html</p>", status_code=500)
    return HTMLResponse(target.read_text(encoding="utf-8"))


async def fallback(request: Request) -> Response:
    if request.url.path.startswith("api/"):
        return _json({"ok": False, "error": "接口不存在"}, status=404)
    return await index(request)


@_guard
async def media_route(request: Request) -> Response:
    settings = config.load()
    raw = request.query_params.get("path", "")
    width_raw = request.query_params.get("w")
    width = None
    if width_raw:
        try:
            width = int(width_raw)
        except ValueError:
            return _json({"ok": False, "error": "w 必须是整数"}, status=400)
    return media.media_response(settings, raw, width)


def create_app() -> Starlette:
    routes = [
        Route("/api/health", health),
        Route("/api/overview", overview),
        Route("/api/sessions", sessions),
        Route("/api/sessions/{sid}", session_detail),
        Route("/api/sessions/{sid}/rounds/{number}", session_round),
        Route("/api/sessions/{sid}/report", session_report),
        Route("/api/packages", packages),
        Route("/api/media", media_route),
        Route("/api/settings", settings_get, methods=["GET"]),
        Route("/api/settings", settings_put, methods=["PUT"]),
        Route("/api/build/preflight", build_preflight, methods=["POST"]),
        Route("/api/build/preprocess", build_preprocess, methods=["POST"]),
        Route("/api/build/start", build_start, methods=["POST"]),
        Route("/api/build/status", build_status),
        Route("/api/build/analyze", build_analyze, methods=["POST"]),
        Route("/api/build/finalize", build_finalize, methods=["POST"]),
        Route("/api/build/compose", build_compose, methods=["POST"]),
        Route("/api/build/package", build_package, methods=["POST"]),
        Route("/api/build/jobs/{jid}", build_job),
        Route("/api/build/jobs/{jid}/cancel", build_job_cancel, methods=["POST"]),
        Route("/api/decode/readiness", decode_readiness),
        Route("/api/decode/start", decode_start, methods=["POST"]),
        Route("/api/decode/runs/{sid}", decode_run),
        Mount("/static", app=StaticFiles(directory=str(WEB_DIR)), name="static"),
        Route("/{path:path}", fallback),
    ]
    return Starlette(routes=routes)
