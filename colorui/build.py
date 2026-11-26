"""建档（离线）编排：预处理 / 逐图分析 / 收口 / 打包。

与只读页面的边界不同：这里会写用户指定的输出目录与构建目录，并且会调用
**用户在设置里自己配置的** OpenAI 兼容视觉接口。不内置任何 API。

复用既有实现，不重写算法：
  - offline_preprocess.run.run
  - offline_profile.agent_flow.start_build / list_tasks / submit_batch / finalize_build / build_status
  - offline_profile.fingerprint_package.export_fingerprint_package
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from . import config

JOB_DIR = config.PKG_DIR / "ui_jobs"
MAX_JOBS = 30
_JOBS: dict[str, "Job"] = {}
_ORDER: list[str] = []
_LOCK = threading.Lock()


class BuildError(Exception):
    def __init__(self, message: str, code: str = "BUILD_ERROR") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class Cancelled(Exception):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _repo(settings: dict[str, Any]) -> Path:
    repo = Path(str(settings.get("repo_root") or ""))
    if not repo.is_dir():
        raise BuildError(f"算法仓库路径不存在：{repo}", "REPO_MISSING")
    if str(repo) not in sys.path:
        sys.path.insert(0, str(repo))
    return repo


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


class Job:
    def __init__(self, kind: str, meta: dict[str, Any]) -> None:
        self.id = "job_" + uuid.uuid4().hex[:10]
        self.kind = kind
        self.status = "running"
        self.started_at = _now()
        self.finished_at: str | None = None
        self.done = 0
        self.total = 0
        self.ok = 0
        self.failed = 0
        self.message = ""
        self.log: list[str] = []
        self.result: Any = None
        self.error: str | None = None
        self.cancel = threading.Event()
        self.meta = meta

    def note(self, message: str) -> None:
        text = str(message).strip()
        if not text:
            return
        self.message = text
        self.log.append(f"{_now()[11:19]} {text}")
        if len(self.log) > 300:
            del self.log[:100]

    def snapshot(self) -> dict[str, Any]:
        total = self.total
        progress = (self.done / total) if total else 0.0
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "done": self.done,
            "total": total,
            "ok": self.ok,
            "failed": self.failed,
            "progress": round(min(1.0, max(0.0, progress)), 4),
            "message": self.message,
            "log": self.log[-40:],
            "result": self.result,
            "error": self.error,
            "meta": self.meta,
        }

    def persist(self) -> None:
        try:
            JOB_DIR.mkdir(parents=True, exist_ok=True)
            target = JOB_DIR / f"{self.id}.json"
            tmp = target.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.snapshot(), ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, target)
        except OSError:
            pass


def _spawn(kind: str, meta: dict[str, Any], worker: Callable[[Job], Any]) -> Job:
    job = Job(kind, meta)

    def run() -> None:
        try:
            result = worker(job)
            job.result = result
            if job.status == "running":
                job.status = "done"
        except Cancelled:
            job.status = "cancelled"
            job.note("已取消")
        except Exception as exc:  # noqa: BLE001 - 错误原文要显示给用户
            job.status = "failed"
            job.error = f"{type(exc).__name__}: {exc}"
            job.note(job.error)
        finally:
            job.finished_at = _now()
            job.persist()

    with _LOCK:
        _JOBS[job.id] = job
        _ORDER.append(job.id)
        while len(_ORDER) > MAX_JOBS:
            old = _ORDER.pop(0)
            _JOBS.pop(old, None)
    job.persist()
    thread = threading.Thread(target=run, name=f"colorui-{job.id}", daemon=True)
    thread.start()
    return job


def get_job(job_id: str) -> dict[str, Any] | None:
    job = _JOBS.get(job_id)
    return job.snapshot() if job else None


def preflight(input_dir: str) -> dict[str, Any]:
    """检查目录：是预处理输出，还是一堆原始成片。"""
    root = Path(str(input_dir or "")).expanduser()
    if not root.is_dir():
        raise BuildError(f"目录不存在：{root}", "INPUT_INVALID")
    manifest = root / "manifest.jsonl"
    if manifest.is_file():
        total = ready = error = skipped = 0
        samples: list[str] = []
        try:
            with manifest.open("r", encoding="utf-8") as handle:
                for line in handle:
                    line = line.strip()
                    if not line:
                        continue
                    total += 1
                    try:
                        row = json.loads(line)
                    except ValueError:
                        continue
                    status = row.get("status")
                    if status == "ready":
                        ready += 1
                    elif status == "error":
                        error += 1
                    else:
                        skipped += 1
                    if len(samples) < 3:
                        samples.append(Path(str(row.get("source_path") or "")).name)
        except OSError as exc:
            raise BuildError(f"读取 manifest 失败：{exc}", "MANIFEST_INVALID") from exc
        return {
            "kind": "preprocessed",
            "input_dir": str(root),
            "total": total,
            "ready": ready,
            "error": error,
            "skipped": skipped,
            "samples": samples,
        }

    supported = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp"}
    count = 0
    samples = []
    for path in root.rglob("*"):
        if path.is_file() and path.suffix.lower() in supported:
            count += 1
            if len(samples) < 3:
                samples.append(path.name)
    return {
        "kind": "raw",
        "input_dir": str(root),
        "total": count,
        "ready": 0,
        "error": 0,
        "skipped": 0,
        "samples": samples,
    }


def cancel_job(job_id: str) -> dict[str, Any]:
    job = _JOBS.get(job_id)
    if not job:
        raise BuildError("任务不存在", "JOB_MISSING")
    job.cancel.set()
    job.note("收到取消请求")
    return job.snapshot()


# ------------------------------ 预处理 ------------------------------


def start_preprocess(settings: dict[str, Any], input_dir: str, output_dir: str, *, limit: int = 0) -> dict[str, Any]:
    _repo(settings)
    src = Path(str(input_dir or "")).expanduser()
    out = Path(str(output_dir or "")).expanduser()
    if not src.is_dir():
        raise BuildError(f"源目录不存在：{src}", "INPUT_INVALID")
    if src.resolve() == out.resolve():
        raise BuildError("输出目录不能等于源目录", "OUTPUT_INVALID")
    if out.is_dir() and any(out.iterdir()):
        raise BuildError("输出目录非空，请换一个目录或先清空", "OUTPUT_NOT_EMPTY")

    total_hint = 0
    try:
        total_hint = int(preflight(str(src)).get("total") or 0)
    except BuildError:
        total_hint = 0

    def worker(job: Job) -> dict[str, Any]:
        from offline_preprocess.run import run as preprocess_run

        job.total = total_hint

        def progress(message: str) -> None:
            job.note(message)
            text = str(message)
            match = re.search(r"\[(\d+)\s*/\s*(\d+)\]", text)
            if match:
                job.done = int(match.group(1))
                job.total = int(match.group(2))
            elif re.match(r"^\[(ok|error|reuse|duplicate_exact)\]", text):
                job.done = min(job.total, job.done + 1) if job.total else job.done + 1

        job.note(f"开始预处理：{src} -> {out}")
        result = preprocess_run(str(src), str(out), progress=progress)
        report = result.get("report") or result
        summary = {
            "output_dir": str(out),
            "manifest_total": report.get("manifest_total") or report.get("total"),
            "error_count": report.get("error_count"),
            "ready": report.get("ready") or report.get("ready_count"),
        }
        job.total = job.total or int(summary.get("manifest_total") or 0)
        job.done = job.total
        job.note("预处理完成")
        return summary

    job = _spawn("preprocess", {"input_dir": str(src), "output_dir": str(out)}, worker)
    return job.snapshot()


# ------------------------------ 启动构建 ------------------------------


def _model_label(settings: dict[str, Any]) -> str:
    data = settings.get("model") or {}
    if str(data.get("provider") or "api").strip().lower() == "workbuddy":
        return "workbuddy-agent"
    model = str(data.get("model") or "").strip()
    return f"ui:{model}" if model else "ui:unconfigured"


def start_build(
    settings: dict[str, Any],
    input_dir: str,
    build_root: str,
    *,
    limit: int = 0,
    overwrite: bool = False,
) -> dict[str, Any]:
    _repo(settings)
    from offline_profile.agent_flow import start_build as flow_start

    src = Path(str(input_dir or "")).expanduser()
    root = Path(str(build_root or "")).expanduser()
    if not src.is_dir():
        raise BuildError(f"预处理输出目录不存在：{src}", "INPUT_INVALID")
    if not (src / "manifest.jsonl").is_file():
        raise BuildError("该目录没有 manifest.jsonl，不是预处理输出；请先跑预处理", "INPUT_INVALID")

    try:
        summary = flow_start(
            str(src),
            str(root),
            limit=max(0, int(limit)),
            overwrite=bool(overwrite),
            agent_model=_model_label(settings),
            agent_version="colorui-0.2",
        )
    except Exception as exc:  # noqa: BLE001
        raise BuildError(str(exc), "BUILD_START_FAILED") from exc
    return summary


def _build_status(build_root: str) -> dict[str, Any]:
    from offline_profile.agent_flow import build_status as flow_status

    return flow_status(build_root)


def _submitted_count(root: Path) -> int:
    count = 0
    try:
        with (root / "mcp" / "tasks.jsonl").open("r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                task = json.loads(line)
                if task.get("status") == "submitted" and task.get("normalized_path"):
                    path = root / task["normalized_path"]
                    if path.is_file():
                        count += 1
    except (OSError, ValueError):
        return 0
    return count


def build_overview(settings: dict[str, Any], build_root: str) -> dict[str, Any]:
    _repo(settings)
    root = Path(str(build_root or "")).expanduser()
    if not root.is_dir():
        raise BuildError(f"构建目录不存在：{root}", "BUILD_ROOT_INVALID")
    status = _build_status(str(root))
    report = _read_json(root / "run_report.json") or {}
    profile = _read_json(root / "profile.json") or {}
    buckets = []
    for bucket_id, entry in (profile.get("buckets") or {}).items():
        buckets.append({
            "id": bucket_id,
            "bucket_status": entry.get("bucket_status") or entry.get("status"),
            "n_core": entry.get("n_core"),
            "n_train": entry.get("n_train"),
            "n_holdout": entry.get("n_holdout"),
            "deltas": len(entry.get("deltas") or {}),
        })
    buckets.sort(key=lambda item: str(item["id"]))
    counts = status.get("counts") or {}
    task_count = int(status.get("task_count") or 0)
    profile_ready = (root / "profile.json").is_file() and (root / "global_signature.json").is_file()
    analysis = report.get("analysis") or {}
    coverage = analysis.get("coverage")
    if coverage is None and task_count:
        coverage = round((counts.get("submitted") or 0) / task_count, 6)
    return {
        "build_root": str(root),
        "build_id": status.get("build_id"),
        "status": status.get("status"),
        "task_count": task_count,
        "counts": counts,
        "created_at": status.get("created_at"),
        "updated_at": status.get("updated_at"),
        "finalized": (status.get("status") == "finalized"),
        "profile_ready": profile_ready,
        "needs_compose": (status.get("status") == "finalized") and not profile_ready,
        "coverage": coverage,
        "coverage_ok": analysis.get("coverage_ok") if analysis else None,
        "warnings": report.get("warnings") or [],
        "buckets": buckets,
        "dataset": profile.get("dataset"),
        "small_sample": bool(profile.get("small_sample")),
        "application_ready": profile.get("application_ready"),
    }


# ------------------------------ 自动分析 ------------------------------


def _endpoint(settings: dict[str, Any]) -> str:
    raw = str(((settings.get("model") or {}).get("endpoint")) or "").strip().rstrip("/")
    if not raw:
        raise BuildError("设置里没有填 API 地址", "MODEL_NOT_CONFIGURED")
    if raw.endswith("/chat/completions"):
        return raw
    return raw + "/chat/completions"


def _model_config(settings: dict[str, Any]) -> tuple[str, str, str]:
    model = settings.get("model") or {}
    endpoint = _endpoint(settings)
    key = str(model.get("key") or "").strip()
    name = str(model.get("model") or "").strip()
    if not key:
        raise BuildError("设置里没有填 API Key", "MODEL_NOT_CONFIGURED")
    if not name:
        raise BuildError("设置里没有填模型名", "MODEL_NOT_CONFIGURED")
    return endpoint, key, name


def _image_data_uri(path: str, max_edge: int = 1568) -> str:
    try:
        from PIL import Image, ImageOps

        with Image.open(path) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((max_edge, max_edge))
            buffer = io.BytesIO()
            image.save(buffer, "JPEG", quality=88, optimize=True)
            payload = buffer.getvalue()
    except Exception:  # noqa: BLE001 - 没有 Pillow 时退回原图
        payload = Path(path).read_bytes()
    return "data:image/jpeg;base64," + base64.b64encode(payload).decode("ascii")


def _extract_json(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z]*\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except ValueError:
        pass
    start, end = raw.find("{"), raw.rfind("}")
    if 0 <= start < end:
        data = json.loads(raw[start : end + 1])
        if isinstance(data, dict):
            return data
    raise BuildError("模型输出不是 JSON 对象", "MODEL_OUTPUT_INVALID")


def _content_text(payload: dict[str, Any]) -> str:
    choices = payload.get("choices") or []
    if not choices:
        raise BuildError("模型响应没有 choices", "MODEL_RESPONSE_INVALID")
    content = ((choices[0] or {}).get("message") or {}).get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
    raise BuildError("模型响应 content 为空", "MODEL_RESPONSE_INVALID")


def call_model(settings: dict[str, Any], task: dict[str, Any], repair: str | None = None) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    endpoint, key, model = _model_config(settings)
    prompt_path = Path(str(task.get("prompt_path") or ""))
    preview_path = Path(str(task.get("preview_path") or ""))
    if not prompt_path.is_file():
        raise BuildError(f"提示词文件不存在：{prompt_path}", "PROMPT_MISSING")
    if not preview_path.is_file():
        raise BuildError(f"预览图不存在：{preview_path}", "PREVIEW_MISSING")

    prompt = prompt_path.read_text(encoding="utf-8")
    if repair:
        prompt += f"\n\nREPAIR NOTE\n上一次输出无法通过校验：{repair}\n只输出一个 JSON 对象，不要任何解释。"

    body = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": _image_data_uri(str(preview_path))}},
                ],
            }
        ],
        "temperature": 0.2,
        "max_tokens": 4000,
    }
    request = urllib.request.Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")[:400]
        except OSError:
            pass
        raise BuildError(f"API HTTP {exc.code}：{detail}", f"API_HTTP_{exc.code}") from exc
    except urllib.error.URLError as exc:
        raise BuildError(f"API 连接失败：{exc.reason}", "API_UNREACHABLE") from exc

    text = _content_text(payload)
    return _extract_json(text)


def start_analyze(settings: dict[str, Any], build_root: str, *, max_images: int = 0) -> dict[str, Any]:
    _repo(settings)
    if str((settings.get("model") or {}).get("provider") or "api").strip().lower() == "workbuddy":
        raise BuildError(
            "当前是 WorkBuddy Agent 模式：请在 WorkBuddy 里用 profile_tasks / profile_submit 完成分析，再回本页刷新",
            "AGENT_MODE",
        )
    _model_config(settings)  # 先校验，别等线程里才报错
    from offline_profile.agent_flow import list_tasks, submit_batch

    root = Path(str(build_root or "")).expanduser()
    overview = build_overview(settings, root)
    if overview["finalized"]:
        raise BuildError("该构建已经 finalize，不能再分析", "BUILD_FINALIZED")

    def worker(job: Job) -> dict[str, Any]:
        first = list_tasks(str(root), status="open", limit=1)
        counts = first.get("counts") or {}
        job.total = int(overview.get("task_count") or 0)
        job.done = int(counts.get("submitted") or 0) + int(counts.get("invalid") or 0)
        job.ok = int(counts.get("submitted") or 0)
        job.failed = int(counts.get("invalid") or 0)
        job.note(f"待分析 {first.get('remaining', 0)} 张，总任务 {job.total} 张")

        processed = 0
        skipped: set[str] = set()
        consecutive_failures = 0
        while not job.cancel.is_set():
            if max_images and processed >= max_images:
                job.note(f"达到本次上限 {max_images} 张")
                break
            open_batch = list_tasks(str(root), status="open", limit=10)
            tasks = [task for task in open_batch.get("tasks") or [] if task["image_id"] not in skipped]
            if not tasks:
                break
            task = tasks[0]
            job.note(f"分析 {task['image_id']}")
            try:
                try:
                    analysis = call_model(settings, task)
                except BuildError as exc:
                    if exc.code in ("API_HTTP_401", "API_HTTP_403"):
                        raise
                    job.note(f"{task['image_id']} 首次失败，重试一次：{exc.message}")
                    analysis = call_model(settings, task, repair=exc.message)
                result = submit_batch(str(root), [{"image_id": task["image_id"], "analysis": analysis}])
                item = (result.get("results") or [{}])[0]
                if item.get("accepted"):
                    job.ok += 1
                    job.done += 1
                    processed += 1
                    consecutive_failures = 0
                    job.note(f"{task['image_id']} 通过校验")
                else:
                    job.failed += 1
                    job.done += 1
                    skipped.add(task["image_id"])
                    consecutive_failures += 1
                    job.note(f"{task['image_id']} 校验失败：{item.get('error')}")
                    if consecutive_failures >= 3:
                        raise BuildError(
                            f"连续 {consecutive_failures} 张未通过校验，停止；先检查模型是否能按契约输出 JSON",
                            "ANALYZE_ABORTED",
                        )
            except BuildError as exc:
                skipped.add(task["image_id"])
                consecutive_failures += 1
                job.note(f"{task['image_id']} 放弃：{exc.message}")
                if consecutive_failures >= 3:
                    raise BuildError(f"连续 {consecutive_failures} 张失败，停止：{exc.message}", "ANALYZE_ABORTED") from exc
            except Exception as exc:  # noqa: BLE001
                skipped.add(task["image_id"])
                consecutive_failures += 1
                job.note(f"{task['image_id']} 异常：{type(exc).__name__}: {exc}")
                if consecutive_failures >= 3:
                    raise BuildError(f"连续 {consecutive_failures} 张异常，停止：{exc}", "ANALYZE_ABORTED") from exc
            time.sleep(0.2)

        if job.cancel.is_set():
            raise Cancelled()
        final = build_overview(settings, root)
        job.note(f"本轮结束：通过 {job.ok} / 失败 {job.failed}")
        return {"overview": final, "skipped": sorted(skipped)}

    job = _spawn("analyze", {"build_root": str(root)}, worker)
    return job.snapshot()


# ------------------------------ 收口与打包 ------------------------------


def finalize(settings: dict[str, Any], build_root: str) -> dict[str, Any]:
    _repo(settings)
    from offline_profile.agent_flow import finalize_build as flow_finalize
    from offline_profile.profile_compose import compose

    root = Path(str(build_root or "")).expanduser()
    try:
        summary = flow_finalize(str(root))
    except Exception as exc:  # noqa: BLE001
        raise BuildError(str(exc), "FINALIZE_FAILED") from exc

    # finalize_build 只做分桶/划分/清单；profile.json 与 global_signature.json
    # 由 profile_compose 生成。少了这一步，package 一定报“缺 profile.json”。
    warnings = list(summary.get("warnings") or [])
    try:
        composed = compose(str(root))
        if composed.get("blocked"):
            composed = compose(str(root), allow_underfilled=True)
            warnings.append("分析覆盖不足，已按 allow_underfilled 生成 draft 档案")
        profile = composed.get("profile") or {}
        signature = composed.get("global_signature") or {}
        if not (profile.get("buckets") or signature.get("parameters")):
            submitted = int((summary.get("counts") or {}).get("normalized") or 0)
            if 0 < submitted <= 20:
                composed = compose(str(root), small_sample=True, allow_underfilled=True)
                warnings.append(
                    f"小样本模式：{submitted} 张全部归入 small_sample 单桶（pilot 全局基线）"
                )
    except Exception as exc:  # noqa: BLE001
        raise BuildError(f"分桶完成，但聚合失败：{exc}", "COMPOSE_FAILED") from exc

    if composed.get("blocked"):
        raise BuildError("聚合仍被覆盖门槛挡住；先补足分析再收口", "COMPOSE_BLOCKED")

    summary["warnings"] = warnings
    profile = composed.get("profile") or {}
    signature = composed.get("global_signature") or {}
    return {
        "summary": summary,
        "compose": {
            "shape": profile.get("profile_shape"),
            "parameters": len(signature.get("parameters") or {}),
            "buckets": sorted((profile.get("buckets") or {}).keys()),
            "small_sample": bool(profile.get("small_sample")),
        },
        "overview": build_overview(settings, root),
    }


def compose_only(settings: dict[str, Any], build_root: str, *, allow_underfilled: bool = True) -> dict[str, Any]:
    """给“已 finalize 但缺 profile.json”的构建补聚合。

    历史构建可能只跑了 agent_flow.finalize_build（分桶/划分），没有跑
    profile_compose，结果状态显示已收口、却没有桶和全局签名，打包必然失败。
    """
    _repo(settings)
    from offline_profile.profile_compose import compose

    root = Path(str(build_root or "")).expanduser()
    if not (root / "manifest.jsonl").is_file():
        raise BuildError(f"不是构建目录：{root}", "BUILD_ROOT_INVALID")
    try:
        result = compose(str(root))
        if result.get("blocked"):
            result = compose(str(root), allow_underfilled=bool(allow_underfilled))
        profile = result.get("profile") or {}
        signature = result.get("global_signature") or {}
        if not (profile.get("buckets") or signature.get("parameters")):
            submitted = _submitted_count(root)
            if 0 < submitted <= 20:
                result = compose(str(root), small_sample=True, allow_underfilled=True)
    except Exception as exc:  # noqa: BLE001
        raise BuildError(f"聚合失败：{exc}", "COMPOSE_FAILED") from exc
    if result.get("blocked"):
        raise BuildError("聚合仍被覆盖门槛挡住；先补足分析再收口", "COMPOSE_BLOCKED")

    profile = result.get("profile") or {}
    signature = result.get("global_signature") or {}
    return {
        "compose": {
            "shape": profile.get("profile_shape"),
            "parameters": len(signature.get("parameters") or {}),
            "buckets": sorted((profile.get("buckets") or {}).keys()),
            "small_sample": bool(profile.get("small_sample")),
        },
        "overview": build_overview(settings, root),
    }


def package(settings: dict[str, Any], build_root: str, out_dir: str, *, overwrite: bool = False) -> dict[str, Any]:
    _repo(settings)
    from offline_profile.fingerprint_package import export_fingerprint_package

    root = Path(str(build_root or "")).expanduser()
    out = Path(str(out_dir or "")).expanduser()
    if not (root / "profile.json").is_file():
        state = _read_json(root / "mcp" / "state.json") or {}
        if state.get("status") == "finalized":
            raise BuildError(
                "构建已 finalize，但缺 profile.json；请先点「补生成档案（聚合）」",
                "PROFILE_MISSING",
            )
        raise BuildError("构建还没有 finalize（缺 profile.json）", "NOT_FINALIZED")
    profile = _read_json(root / "profile.json") or {}
    signature = _read_json(root / "global_signature.json") or {}
    if not (profile.get("buckets") or signature.get("parameters")):
        raise BuildError(
            "没有形成任何桶或全局签名，不能生成有意义的指纹包；请增加训练图或补足分析",
            "PROFILE_EMPTY",
        )
    if out.resolve() == root.resolve():
        raise BuildError("包目录不能等于构建目录", "OUTPUT_INVALID")
    try:
        result = export_fingerprint_package(str(root), str(out), overwrite=bool(overwrite))
    except Exception as exc:  # noqa: BLE001
        raise BuildError(str(exc), "PACKAGE_FAILED") from exc

    verdict: dict[str, Any] = {"ok": None, "message": ""}
    try:
        from online_decode.fingerprint.resolver import verify_package as lib_verify

        lib_verify(out)
        verdict = {"ok": True, "message": "库校验通过（逐文件哈希 + 指纹自哈希 + package_hash）"}
    except Exception as exc:  # noqa: BLE001
        verdict = {"ok": False, "message": str(exc)}

    return {
        "out_dir": str(out),
        "package_id": result.get("package_id"),
        "package_hash": result.get("package_hash"),
        "fingerprint_id": result.get("fingerprint_id"),
        "status": result.get("status"),
        "application_ready": result.get("application_ready"),
        "files": len(result.get("files") or []),
        "verify": verdict,
    }
