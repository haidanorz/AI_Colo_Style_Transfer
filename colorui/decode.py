"""在线调色：把已知指纹包应用到一张新照片。

复用 `online_decode` 的完整状态机：
  SessionController + ApiDriver（用户配置的 OpenAI 兼容视觉接口）+ QueueLrPort（Lightroom 插件队列）。

界面的职责只有：校验输入、启动线程、把 session.json 的进度读出来。
"""

from __future__ import annotations

import json
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import artifacts, config

_RUNS: dict[str, dict[str, Any]] = {}
_LOCK = threading.Lock()
MAX_RUNS = 30

TERMINAL = {"completed", "failed"}


class DecodeError(Exception):
    def __init__(self, message: str, code: str = "DECODE_ERROR") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _repo(settings: dict[str, Any]) -> Path:
    repo = Path(str(settings.get("repo_root") or ""))
    if not repo.is_dir():
        raise DecodeError(f"算法仓库路径不存在：{repo}", "REPO_MISSING")
    if str(repo) not in sys.path:
        sys.path.insert(0, str(repo))
    return repo


def _endpoint(settings: dict[str, Any]) -> str:
    raw = str(((settings.get("model") or {}).get("endpoint")) or "").strip().rstrip("/")
    if not raw:
        raise DecodeError("设置里没有填 API 地址", "MODEL_NOT_CONFIGURED")
    return raw if raw.endswith("/chat/completions") else raw + "/chat/completions"


def _model(settings: dict[str, Any]) -> tuple[str, str, str]:
    model = settings.get("model") or {}
    endpoint = _endpoint(settings)
    key = str(model.get("key") or "").strip()
    name = str(model.get("model") or "").strip()
    if not key:
        raise DecodeError("设置里没有填 API Key", "MODEL_NOT_CONFIGURED")
    if not name:
        raise DecodeError("设置里没有填模型名", "MODEL_NOT_CONFIGURED")
    return endpoint, key, name


def readiness(settings: dict[str, Any]) -> dict[str, Any]:
    model = settings.get("model") or {}
    provider = str(model.get("provider") or "api").strip().lower()
    model_ok = bool(str(model.get("endpoint") or "").strip() and str(model.get("key") or "").strip() and str(model.get("model") or "").strip())
    queue = Path(str(settings.get("lr_queue") or ""))
    cap_path = queue / "capabilities.json"
    cap = _read_json(cap_path) if cap_path.is_file() else None
    age = None
    if cap_path.is_file():
        try:
            age = max(0, int(datetime.now(timezone.utc).timestamp() - cap_path.stat().st_mtime))
        except OSError:
            age = None
    mcp_repo = Path(str(settings.get("lr_mcp_repo") or ""))
    lr_ok = bool(queue.is_dir() and isinstance(cap, dict) and cap.get("capabilities"))
    return {
        "provider": provider,
        "model": {
            "ok": True if provider == "workbuddy" else model_ok,
            "provider": provider,
            "endpoint": str(model.get("endpoint") or ""),
            "model": str(model.get("model") or ""),
            "message": (
                "WorkBuddy Agent：界面不直接调用，按钮会复制指令"
                if provider == "workbuddy"
                else ("已配置" if model_ok else "去设置里填 API 地址、模型名与 Key")
            ),
        },
        "lr": {
            "ok": lr_ok,
            "queue_dir": str(queue),
            "plugin_version": (cap or {}).get("plugin_version"),
            "capabilities": (cap or {}).get("capabilities") or [],
            "last_seen_s": age,
            "message": "插件能力文件存在，开始前还会实际探活" if lr_ok else "没有读到插件能力文件：先在 Lightroom 里启动自动化监听",
        },
        "mcp_repo": {
            "ok": (mcp_repo / "ai_color_mcp" / "queue_bridge.py").is_file(),
            "path": str(mcp_repo),
        },
        "packages": len(artifacts.list_packages(settings)),
        "sessions_root": str(settings.get("sessions_root") or ""),
    }


def recent_photos(settings: dict[str, Any], limit: int = 8) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in artifacts.list_sessions(settings):
        photo = item.get("photo")
        if not photo or photo in seen:
            continue
        seen.add(photo)
        out.append({
            "path": photo,
            "name": item.get("photo_name"),
            "thumb": item.get("thumb"),
            "last_session": item.get("id"),
            "last_at": item.get("created_at"),
        })
        if len(out) >= limit:
            break
    return out


def _probe_lightroom(settings: dict[str, Any], photo: str) -> dict[str, Any]:
    """真正走一次 get_settings，确认监听器在跑、照片在目录里。"""
    from online_decode.feedback.lr_port import QueueLrPort

    repo = Path(str(settings.get("lr_mcp_repo") or ""))
    if not (repo / "ai_color_mcp" / "queue_bridge.py").is_file():
        raise DecodeError(f"Lightroom MCP 目录不正确：{repo}", "LR_MCP_MISSING")
    try:
        port = QueueLrPort(repo, timeout=20)
        caps = port.capabilities()
        if not caps.get("plugin_ready"):
            raise DecodeError(
                "Lightroom 插件未就绪；先在 LR 菜单里点 “AI Color: Start Automation Listener…”",
                "LR_NOT_READY",
            )
        outcome = port.get_settings(photo)
        if not outcome.ok:
            raise DecodeError(
                f"Lightroom 读不到这张照片：{outcome.message or outcome.error_code or '未知原因'}；"
                "确认照片已导入当前目录并在 Library 中可见",
                "LR_PHOTO_UNRESOLVED",
            )
        return {"ok": True, "plugin_version": caps.get("plugin_version"), "elapsed": round(outcome.elapsed, 2)}
    except DecodeError:
        raise
    except Exception as exc:  # noqa: BLE001 - 连接/超时都要变成人话
        raise DecodeError(
            f"Lightroom 没有响应：{type(exc).__name__}: {exc}。"
            "确认 LR 已打开、自动化监听已启动，队列目录正确。",
            "LR_PROBE_FAILED",
        ) from exc


def start(
    settings: dict[str, Any],
    photo: str,
    package: str,
    *,
    intent: str = "",
    max_rounds: int = 3,
    strength: float = 1.0,
) -> dict[str, Any]:
    _repo(settings)
    if str((settings.get("model") or {}).get("provider") or "api").strip().lower() == "workbuddy":
        raise DecodeError(
            "当前是 WorkBuddy Agent 模式：请在 WorkBuddy 聊天里用 decode_start / decode_next / decode_submit 跑会话",
            "AGENT_MODE",
        )
    endpoint, key, model = _model(settings)

    photo_path = Path(str(photo or "")).expanduser()
    if not photo_path.is_file():
        raise DecodeError(f"照片不存在：{photo_path}", "PHOTO_MISSING")
    if photo_path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".cr2", ".cr3", ".nef", ".arw", ".dng", ".raf", ".orf"}:
        raise DecodeError(f"不支持的照片格式：{photo_path.suffix}", "PHOTO_UNSUPPORTED")

    pkg_dir = Path(str(package or "")).expanduser()
    known = {str(Path(item["path"]).resolve()) for item in artifacts.list_packages(settings)}
    try:
        resolved = str(pkg_dir.resolve())
    except OSError:
        resolved = ""
    if resolved not in known:
        raise DecodeError("指纹包不在已发现列表中，先在包页面确认路径", "PACKAGE_MISSING")

    try:
        from online_decode.fingerprint.resolver import verify_package

        pkg = verify_package(pkg_dir)
    except Exception as exc:  # noqa: BLE001
        raise DecodeError(f"指纹包校验失败：{exc}", "PACKAGE_INVALID") from exc

    try:
        rounds = int(max_rounds)
    except (TypeError, ValueError):
        raise DecodeError("轮数必须是整数", "CONFIG_INVALID") from None
    if not 1 <= rounds <= 5:
        raise DecodeError("轮数只能在 1–5 之间", "CONFIG_INVALID")
    strength_value = max(0.0, min(1.5, float(strength)))

    probe = _probe_lightroom(settings, str(photo_path))

    from online_decode.state import make_session_id

    session_id = make_session_id()
    sessions_root = Path(str(settings.get("sessions_root") or ""))
    workspace = sessions_root.parent

    record = {
        "session_id": session_id,
        "status": "running",
        "photo": str(photo_path),
        "package": str(pkg_dir),
        "package_id": pkg.manifest.get("package_id"),
        "started_at": _now(),
        "finished_at": None,
        "error": None,
        "probe": probe,
    }
    with _LOCK:
        _RUNS[session_id] = record
        while len(_RUNS) > MAX_RUNS:
            _RUNS.pop(next(iter(_RUNS)))

    def worker() -> None:
        try:
            from online_decode.config import Config
            from online_decode.drivers.api_driver import ApiDriver
            from online_decode.feedback.lr_port import QueueLrPort
            from online_decode.session import SessionController

            cfg = Config(
                max_rounds=rounds,
                min_rounds=rounds,
                driver="api",
                workspace=workspace,
                mcp_repo=Path(str(settings.get("lr_mcp_repo") or "")),
            )
            cfg.validate()
            port = QueueLrPort(cfg.mcp_repo, timeout=240)
            driver = ApiDriver(url=endpoint, key=key, model=model, timeout=240)
            controller = SessionController(cfg, port, driver)
            report = controller.run(
                str(photo_path),
                str(pkg_dir),
                user_intent=intent.strip() or None,
                strength=strength_value,
                session_id=session_id,
            )
            record["status"] = "done" if report.get("ok") else "failed"
            record["error"] = None if report.get("ok") else json.dumps(report.get("error"), ensure_ascii=False)
        except Exception as exc:  # noqa: BLE001
            record["status"] = "failed"
            record["error"] = f"{type(exc).__name__}: {exc}"
        finally:
            record["finished_at"] = _now()

    thread = threading.Thread(target=worker, name=f"colorui-{session_id}", daemon=True)
    thread.start()

    return {
        "session_id": session_id,
        "workspace": str(workspace),
        "package": {
            "path": str(pkg_dir),
            "package_id": pkg.manifest.get("package_id"),
            "status": pkg.status,
            "application_ready": pkg.application_ready,
        },
        "max_rounds": rounds,
        "style_strength": strength_value,
    }


def run_status(session_id: str) -> dict[str, Any] | None:
    record = _RUNS.get(session_id)
    return dict(record) if record else None
