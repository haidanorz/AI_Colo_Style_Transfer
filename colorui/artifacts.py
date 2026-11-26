"""只读资产解析：会话、指纹包、插件状态。

原则：这里只读现有产物，不重算任何统计量，也不写入 build / package / session 目录。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config

_SID_RE = re.compile(r"^[A-Za-z0-9_\-]{3,80}$")
_CACHE: dict[str, tuple[int, Any]] = {}


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _cached_json(path: Path) -> Any:
    try:
        stamp = path.stat().st_mtime_ns
    except OSError:
        return None
    key = str(path)
    hit = _CACHE.get(key)
    if hit and hit[0] == stamp:
        return hit[1]
    data = _read_json(path)
    _CACHE[key] = (stamp, data)
    return data


def _path(value: Any) -> Path | None:
    if not value:
        return None
    try:
        return Path(str(value))
    except (OSError, ValueError):
        return None


def _basename(value: Any) -> str:
    if not value:
        return ""
    return os.path.basename(str(value).replace("\\", "/"))


def _iso(value: Any) -> str | None:
    return str(value) if value else None


def _parse_ts(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def _duration(start: Any, end: Any) -> int | None:
    a, b = _parse_ts(start), _parse_ts(end)
    if not a or not b:
        return None
    return max(0, int((b - a).total_seconds()))


def _round_preview(sdir: Path, entry: dict[str, Any]) -> str | None:
    local = ((entry.get("render") or {}).get("local_path")) or None
    candidate = _path(local)
    if candidate and candidate.is_file():
        return str(candidate)
    try:
        no = int(entry.get("round") or 0)
    except (TypeError, ValueError):
        return None
    fallback = sdir / "rounds" / f"r{no:02d}" / "preview.jpg"
    return str(fallback) if fallback.is_file() else None


def _original_preview(sdir: Path, data: dict[str, Any]) -> str | None:
    direct = sdir / "rounds" / "r00_original.jpg"
    if direct.is_file():
        return str(direct)
    fallback = _path((data.get("baseline") or {}).get("preview"))
    if fallback and fallback.is_file():
        return str(fallback)
    return None


def _final_path(data: dict[str, Any]) -> Path | None:
    path = _path((data.get("final") or {}).get("path"))
    return path if path and path.is_file() else None


def allowed_roots(settings: dict[str, Any]) -> list[Path]:
    roots: list[Path] = []
    for key in ("sessions_root", "repo_root"):
        raw = settings.get(key)
        if raw:
            try:
                roots.append(Path(str(raw)).resolve())
            except OSError:
                pass
    for raw in settings.get("package_roots") or []:
        try:
            roots.append(Path(str(raw)).resolve())
        except OSError:
            pass
    return roots


def is_allowed(target: Path, settings: dict[str, Any]) -> bool:
    try:
        resolved = target.resolve()
    except OSError:
        return False
    for root in allowed_roots(settings):
        try:
            if resolved.is_relative_to(root):
                return True
        except (ValueError, OSError):
            continue
    return False


def sessions_root(settings: dict[str, Any]) -> Path:
    return Path(str(settings.get("sessions_root") or ""))


def _session_dir(settings: dict[str, Any], sid: str) -> Path | None:
    if not _SID_RE.match(sid or ""):
        return None
    root = sessions_root(settings)
    candidate = root / sid
    return candidate if candidate.is_dir() else None


def _summary(sdir: Path, data: dict[str, Any]) -> dict[str, Any]:
    rounds = data.get("rounds") or []
    best = data.get("best") or {}
    fp = data.get("fingerprint") or {}
    errors = data.get("errors") or []
    warnings = data.get("warnings") or []
    return {
        "id": data.get("session_id") or sdir.name,
        "photo": data.get("photo"),
        "photo_name": _basename(data.get("photo")) or sdir.name,
        "status": data.get("status") or "unknown",
        "substep": data.get("substep"),
        "created_at": _iso(data.get("created_at")),
        "updated_at": _iso(data.get("updated_at")),
        "duration_s": _duration(data.get("created_at"), data.get("updated_at")),
        "max_rounds": data.get("max_rounds"),
        "rounds_used": len(rounds),
        "stop_reason": data.get("stop_reason"),
        "best_round": best.get("round"),
        "has_final": _final_path(data) is not None,
        "fingerprint_id": fp.get("fingerprint_id"),
        "package_status": fp.get("status"),
        "application_ready": bool(fp.get("application_ready")),
        "intent": data.get("user_intent"),
        "warnings": len(warnings),
        "errors": len(errors),
        "thumb": _original_preview(sdir, data),
    }


def list_sessions(settings: dict[str, Any]) -> list[dict[str, Any]]:
    root = sessions_root(settings)
    if not root.is_dir():
        return []
    items: list[dict[str, Any]] = []
    for child in root.iterdir():
        if not child.is_dir():
            continue
        payload = _cached_json(child / "session.json")
        if not isinstance(payload, dict):
            continue
        try:
            items.append(_summary(child, payload))
        except Exception:
            continue
    items.sort(key=lambda item: item.get("created_at") or "", reverse=True)
    return items


def get_session(settings: dict[str, Any], sid: str) -> dict[str, Any] | None:
    sdir = _session_dir(settings, sid)
    if not sdir:
        return None
    data = _cached_json(sdir / "session.json")
    if not isinstance(data, dict):
        return None

    summary = _summary(sdir, data)
    rounds = data.get("rounds") or []
    scene = _cached_json(sdir / "scene.json")
    brief = _cached_json(sdir / "creative_brief.json")
    report = _cached_json(sdir / "decode_report.json")

    round_items: list[dict[str, Any]] = []
    for entry in rounds:
        evaluation = entry.get("evaluation") or {}
        metrics = entry.get("metrics") or {}
        ledger = entry.get("ledger") or {}
        try:
            no = int(entry.get("round") or 0)
        except (TypeError, ValueError):
            no = 0
        round_items.append({
            "round": no,
            "ok": bool(entry.get("ok")),
            "error": entry.get("error"),
            "warnings": entry.get("warnings") or [],
            "improvement": evaluation.get("improvement"),
            "decision": evaluation.get("decision"),
            "is_best": no == summary.get("best_round"),
            "verdicts": {
                "style": (evaluation.get("style_alignment") or {}).get("verdict"),
                "branch": (evaluation.get("branch_alignment") or {}).get("verdict"),
                "technical": (evaluation.get("technical_quality") or {}).get("verdict"),
                "content": (evaluation.get("content_preservation") or {}).get("verdict"),
            },
            "metrics": {
                "clip_high": metrics.get("clip_high_ratio"),
                "clip_low": metrics.get("clip_low_ratio"),
                "luma_p50": (metrics.get("luma") or {}).get("p50"),
                "luma_corr": (metrics.get("vs_baseline") or {}).get("luma_corr"),
                "delta_mean": (metrics.get("vs_baseline") or {}).get("delta_mean"),
            },
            "rejected": len(ledger.get("rejected") or []),
            "preview": _round_preview(sdir, entry),
        })

    baseline = data.get("baseline") or {}
    final = data.get("final") or {}
    final_path = _final_path(data)

    brief_view = None
    if isinstance(brief, dict):
        refs = brief.get("parameter_references") or {}
        brief_view = {
            "branch_rationale": brief.get("branch_rationale"),
            "preserve": brief.get("preserve") or [],
            "goals": brief.get("goals") or [],
            "avoid": brief.get("avoid") or [],
            "uncertainties": brief.get("uncertainties") or [],
            "user_intent": brief.get("user_intent"),
            "style_strength": brief.get("style_strength"),
            "max_rounds": brief.get("max_rounds"),
            "references": [
                {
                    "key": key,
                    "logical": val.get("logical"),
                    "value": val.get("value"),
                    "unit": val.get("unit"),
                    "evidence_level": val.get("evidence_level"),
                    "ref": val.get("ref"),
                }
                for key, val in list(refs.items())[:24]
                if isinstance(val, dict)
            ],
        }

    scene_view = None
    if isinstance(scene, dict):
        narrative = scene.get("narrative") or {}
        scene_view = {
            "observation": scene.get("observation") or {},
            "decision": scene.get("decision") or {},
            "narrative": {
                "summary": narrative.get("summary"),
                "mood": narrative.get("mood"),
                "color_language": narrative.get("color_language"),
            } if isinstance(narrative, dict) else {},
        }
    elif isinstance(brief, dict):
        scene_view = {"observation": (brief.get("scene") or {}).get("observation") or {}, "decision": {}, "narrative": {}}

    report_view = None
    if isinstance(report, dict):
        report_view = {
            "ok": report.get("ok"),
            "status": report.get("status"),
            "stop_reason": report.get("stop_reason"),
            "rounds_used": report.get("rounds_used"),
            "pilot_only": report.get("pilot_only"),
            "application_ready": report.get("application_ready"),
            "warnings": report.get("warnings") or [],
            "errors": report.get("errors") or [],
        }

    return {
        **summary,
        "root": str(sdir),
        "baseline": {
            "settings_hash": baseline.get("settings_hash"),
            "settings_count": len(baseline.get("settings") or {}),
            "complete": (baseline.get("snapshot") or {}).get("complete"),
            "captured_at": baseline.get("captured_at"),
            "preview": _original_preview(sdir, data),
        },
        "final": {
            "path": str(final_path) if final_path else None,
            "width": final.get("width"),
            "height": final.get("height"),
            "bytes": final.get("bytes"),
            "best_round": final.get("best_round"),
            "exported_at": final.get("exported_at"),
            "settings_hash": final.get("settings_hash"),
        },
        "scene": scene_view,
        "brief": brief_view,
        "rounds": round_items,
        "report": report_view,
        "warnings": data.get("warnings") or [],
        "errors": data.get("errors") or [],
        "mode": data.get("mode"),
        "style_strength": data.get("style_strength"),
    }


def get_round(settings: dict[str, Any], sid: str, number: int) -> dict[str, Any] | None:
    sdir = _session_dir(settings, sid)
    if not sdir:
        return None
    data = _cached_json(sdir / "session.json")
    if not isinstance(data, dict):
        return None
    entry = None
    for item in data.get("rounds") or []:
        try:
            if int(item.get("round") or 0) == number:
                entry = item
                break
        except (TypeError, ValueError):
            continue
    if entry is None:
        return None

    rdir = sdir / "rounds" / f"r{number:02d}"
    plan = _read_json(rdir / "plan.json") if (rdir / "plan.json").is_file() else None
    ledger = _read_json(rdir / "param_ledger.json") if (rdir / "param_ledger.json").is_file() else (entry.get("ledger") or None)
    evaluation = _read_json(rdir / "evaluation.json") if (rdir / "evaluation.json").is_file() else (entry.get("evaluation") or None)
    metrics = _read_json(rdir / "metrics.json") if (rdir / "metrics.json").is_file() else (entry.get("metrics") or None)

    files = []
    if rdir.is_dir():
        for child in sorted(rdir.iterdir()):
            if child.is_file():
                files.append({"name": child.name, "bytes": child.stat().st_size})

    xmp_values = ((entry.get("xmp") or {}).get("values")) or {}

    return {
        "round": number,
        "ok": bool(entry.get("ok")),
        "error": entry.get("error"),
        "warnings": entry.get("warnings") or [],
        "started_at": entry.get("started_at"),
        "finished_at": entry.get("finished_at"),
        "xmp_values": xmp_values,
        "plan": {
            "expected_effects": (plan or {}).get("expected_effects") or [],
            "has_xmp": bool((plan or {}).get("xmp")),
        } if isinstance(plan, dict) else None,
        "ledger": {
            "entries": (ledger or {}).get("entries") or [],
            "rejected": (ledger or {}).get("rejected") or [],
            "warnings": (ledger or {}).get("warnings") or [],
            "auto_added": (ledger or {}).get("auto_added") or [],
            "written_values": (ledger or {}).get("written_values") or {},
            "anchor_usage": (ledger or {}).get("anchor_usage") or {},
        } if isinstance(ledger, dict) else None,
        "evaluation": evaluation if isinstance(evaluation, dict) else None,
        "metrics": metrics if isinstance(metrics, dict) else None,
        "render": entry.get("render") or {},
        "snapshot": entry.get("snapshot") or {},
        "files": files,
    }


def _package_dirs(settings: dict[str, Any]) -> list[Path]:
    found: list[Path] = []
    seen: set[str] = set()
    for raw in settings.get("package_roots") or []:
        root = Path(str(raw))
        if not root.is_dir():
            continue
        candidates: list[Path] = []
        if (root / "package_manifest.json").is_file():
            candidates.append(root)
        else:
            try:
                children = list(root.iterdir())
            except OSError:
                continue
            for child in children:
                if not child.is_dir():
                    continue
                if (child / "package_manifest.json").is_file():
                    candidates.append(child)
                    continue
                try:
                    grandchildren = list(child.iterdir())
                except OSError:
                    continue
                for grand in grandchildren:
                    if grand.is_dir() and (grand / "package_manifest.json").is_file():
                        candidates.append(grand)
        for cand in candidates:
            key = str(cand.resolve())
            if key not in seen:
                seen.add(key)
                found.append(cand)
    found.sort(key=lambda item: str(item).lower())
    return found


def list_packages(settings: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for pdir in _package_dirs(settings):
        manifest = _cached_json(pdir / "package_manifest.json")
        fingerprint = _cached_json(pdir / "fingerprint.json")
        profile = _cached_json(pdir / "profile.json")
        if not isinstance(manifest, dict) or not isinstance(fingerprint, dict):
            continue
        buckets = []
        for bid, meta in (fingerprint.get("buckets") or {}).items():
            if not isinstance(meta, dict):
                continue
            buckets.append({
                "id": bid,
                "bucket_status": meta.get("bucket_status"),
                "n_core": meta.get("n_core"),
                "parameters": len(meta.get("parameters") or {}),
            })
        buckets.sort(key=lambda item: item["id"])
        profile = profile if isinstance(profile, dict) else {}
        items.append({
            "path": str(pdir),
            "name": pdir.name,
            "package_id": manifest.get("package_id"),
            "package_hash": manifest.get("package_hash"),
            "fingerprint_id": fingerprint.get("fingerprint_id") or manifest.get("fingerprint_id"),
            "fingerprint_hash": fingerprint.get("fingerprint_hash") or manifest.get("fingerprint_hash"),
            "created_at": manifest.get("created_at"),
            "status": fingerprint.get("status") or manifest.get("status") or "unknown",
            "application_ready": bool(fingerprint.get("application_ready")),
            "schema_version": fingerprint.get("fingerprint_schema_version"),
            "file_count": len(manifest.get("files") or []),
            "buckets": buckets,
            "style_name": profile.get("style_name"),
            "submitted_images": (profile.get("dataset") or {}).get("submitted_images"),
            "global_parameters": (profile.get("dataset") or {}).get("global_parameters"),
            "insufficient": len(fingerprint.get("insufficient_evidence") or []) if isinstance(fingerprint.get("insufficient_evidence"), list) else None,
        })
    return items


def verify_package(settings: dict[str, Any], target: str) -> dict[str, Any]:
    root = Path(str(target))
    known = {str(p.resolve()) for p in _package_dirs(settings)}
    try:
        resolved = str(root.resolve())
    except OSError:
        resolved = ""
    if resolved not in known:
        return {"ok": False, "error": {"code": "NOT_A_PACKAGE", "message": "该路径不是已发现的指纹包"}}

    manifest = _read_json(root / "package_manifest.json") or {}
    files = []
    all_ok = True
    for item in manifest.get("files") or []:
        rel = item.get("path")
        want = item.get("sha256") or ""
        entry = {"path": rel, "ok": False, "want": want, "got": None, "bytes": None}
        try:
            file_path = root / str(rel)
            entry["bytes"] = file_path.stat().st_size
            digest = hashlib.sha256()
            with file_path.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(chunk)
            entry["got"] = digest.hexdigest()
            entry["ok"] = entry["got"] == want
        except OSError as exc:
            entry["error"] = str(exc)
        if not entry["ok"]:
            all_ok = False
        files.append(entry)

    library: dict[str, Any] = {"ok": None, "message": "未执行库校验"}
    repo = Path(str(settings.get("repo_root") or ""))
    if repo.is_dir():
        if str(repo) not in sys.path:
            sys.path.insert(0, str(repo))
        try:
            from online_decode.errors import DecodeError  # type: ignore
            from online_decode.fingerprint.resolver import verify_package as lib_verify  # type: ignore

            info = lib_verify(root)
            library = {
                "ok": True,
                "message": "库校验通过（逐文件哈希 + 指纹自哈希 + package_hash）",
                "bucket_ids": list(getattr(info, "bucket_ids", []) or []),
            }
        except Exception as exc:  # noqa: BLE001 - 需要把库的错误原文显示出来
            library = {"ok": False, "message": str(exc)}
    else:
        library = {"ok": None, "message": f"仓库路径不存在：{repo}"}

    return {
        "ok": bool(all_ok and (library.get("ok") is not False)),
        "path": str(root),
        "package_id": manifest.get("package_id"),
        "package_hash": manifest.get("package_hash"),
        "fingerprint_id": manifest.get("fingerprint_id"),
        "files": files,
        "library": library,
    }


def plugin_status(settings: dict[str, Any]) -> dict[str, Any]:
    queue = Path(str(settings.get("lr_queue") or ""))
    cap_path = queue / "capabilities.json"
    payload = _read_json(cap_path) if cap_path.is_file() else None
    age = None
    if cap_path.is_file():
        try:
            age = max(0, int(datetime.now(timezone.utc).timestamp() - cap_path.stat().st_mtime))
        except OSError:
            age = None
    return {
        "queue_dir": str(queue),
        "queue_exists": queue.is_dir(),
        "capabilities": payload if isinstance(payload, dict) else None,
        "last_seen_s": age,
    }


def overview(settings: dict[str, Any]) -> dict[str, Any]:
    sessions = list_sessions(settings)
    packages = list_packages(settings)
    statuses: dict[str, int] = {}
    for item in sessions:
        statuses[item["status"]] = statuses.get(item["status"], 0) + 1
    return {
        "sessions": {
            "total": len(sessions),
            "with_rounds": sum(1 for item in sessions if item["rounds_used"] > 0),
            "with_final": sum(1 for item in sessions if item["has_final"]),
            "statuses": statuses,
        },
        "recent": sessions[:6],
        "packages": packages,
        "plugin": plugin_status(settings),
        "sessions_root": str(sessions_root(settings)),
    }
