"""AI content controllers and summary background worker."""

from __future__ import annotations

import asyncio
import json
import queue
import hashlib
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from videotranscriber.api.schemas import (
    QuestionInput,
    SummaryUpdateInput,
    TranslateInput,
    TranslationVisibilityInput,
)
from videotranscriber.services import abuse
from videotranscriber.services.ai import AIServiceError


@dataclass(frozen=True)
class ContentRouteDependencies:
    """Dependencies supplied by the web application."""

    get_task: Any
    update_task: Any
    raise_write_conflict: Any
    client_ai_config: Any
    shared_ai_config: Any
    summary_templates: Any
    local_notes: Any
    notes_workload: Any
    generate_notes: Any
    classify_notes_summary: Any
    latest_summary_job: Any
    reserve_summary_job: Any
    summary_active_limit: Any
    summary_queue_limit: Any
    summary_executor: Any
    run_summary_job: Any
    summary_runner_id: Any
    claim_summary_job: Any
    heartbeat_summary_job: Any
    fail_summary_job: Any
    update_summary_job_progress: Any
    get_summary_evidence: Any
    save_summary_evidence: Any
    complete_summary_job: Any
    normalize_target_lang: Any
    reserve_translation_generation: Any
    translate_segments: Any
    merge_translations: Any
    semantic_paragraphs: Any
    ai_connectivity_test: Any
    answer_question: Any
    get_chat_thread: Any
    list_chat_messages: Any
    append_chat_turn: Any
    user_retention_hours: Any
    # 花钱的接口用它过闸;不通过就抛 429(带 Retry-After)。见 services/abuse.py。
    guard: Any


_ALIASES = {
    "en": "en", "en-us": "en", "en-gb": "en", "zh": "zh", "zh-cn": "zh",
    "zh-sg": "zh", "zh-hans": "zh", "zh-hant": "zh-Hant",
    "zh-tw": "zh-Hant", "zh-hk": "zh-Hant", "zh-mo": "zh-Hant",
    "ja": "ja", "ja-jp": "ja", "ko": "ko", "ko-kr": "ko",
}
_S = set(
    "这来为国后发里说时过个会对还没让从与并进开关点见学问题总结应该"
    "务实现机体级线动长门两几种样东风书话视频转录译简网数据设计划验听"
    "读写给间将选层经达边场内外处产运组术论认识处则仅项"
)
_T = set(
    "這來為國後發裡說時過個會對還沒讓從與並進開關點見學問題總結應該"
    "務實現機體級線動長門兩幾種樣東風書話視頻轉錄譯簡網數據設計劃驗聽"
    "讀寫給間將選層經達邊場內外處產運組術論認識處則僅項"
)


def _sig(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()[:24]


def _same_language(item: dict, target: str) -> str | None:
    source = _ALIASES.get(
        str(item.get("language") or "").strip().replace("_", "-").lower()
    )
    if source:
        return source if source == target else None
    if target not in {"zh", "zh-Hant", "en", "ja", "ko"}:
        return None
    text = " ".join(
        str(segment.get("text") or "") for segment in item.get("segments") or []
    ).strip()[:6000]
    if len(text) < 80:
        return None
    latin, cjk, kana, hangul = (
        len(re.findall(pattern, text))
        for pattern in (
            r"[A-Za-z]", r"[\u4e00-\u9fff]", r"[\u3040-\u30ff]", r"[\uac00-\ud7af]"
        )
    )
    scripts = latin + cjk + kana + hangul
    if (
        scripts < 70
        or len(re.findall(r"\d", text)) > scripts * 0.25
        or re.search(
            r"(?:=>|\{\s*\}|</?[a-z][^>]*>|\b(?:const|function|class|import)\s+\w+)",
            text,
            re.I,
        )
    ):
        return None
    if target in {"zh", "zh-Hant"}:
        if cjk < 70 or kana or hangul or cjk / scripts < .82:
            return None
        simplified = sum(char in _S for char in text)
        traditional = sum(char in _T for char in text)
        if target == "zh" and simplified >= 12 and simplified >= traditional * 6 + 6:
            return "zh"
        if target == "zh-Hant" and traditional >= 12 and traditional >= simplified * 6 + 6:
            return "zh-Hant"
        return None
    if target == "en":
        words = re.findall(r"[A-Za-z]{2,}", text.lower())
        common = {
            "the", "and", "that", "this", "with", "for", "from", "have",
            "you", "are", "was", "not", "your", "they", "what", "about", "into",
        }
        if latin / scripts >= 0.92 and len(words) >= 18:
            return "en" if sum(word in common for word in words) >= 3 else None
        return None
    if target == "ja":
        return "ja" if kana >= 24 and (kana + cjk) / scripts >= 0.88 and not hangul else None
    return "ko" if hangul >= 24 and hangul / scripts >= 0.88 and not kana else None


def locally_detect_same_language(segments: list[dict], target: str) -> str | None:
    """Detect a same-language request when metadata is unavailable."""
    return _same_language({"segments": segments}, target)


def _meta(item: dict, d: ContentRouteDependencies) -> dict:
    return {
        "content_revision": int(item.get("content_revision") or 0),
        "mindmap_revision": int(item.get("mindmap_revision") or 0),
        "mindmap_source_signature": _sig(item.get("summary_md") or ""),
        "summary_mode": d.classify_notes_summary(
            item.get("title") or "转录总结", item.get("segments") or [], item.get("summary_md") or ""
        ),
    }


def _thread_public(thread: dict, revision: int) -> dict:
    expires_at = datetime.fromisoformat(thread["expires_at"]).astimezone(timezone.utc)
    remaining = max(0, int((expires_at - datetime.now(timezone.utc)).total_seconds()))
    source = int(thread.get("content_revision") or 0)
    return {
        **thread,
        "content_revision": source,
        "stale": source != revision,
        "remaining_seconds": remaining,
        "expires_soon": remaining <= 86400,
    }


def _heartbeat(job_id: str, done: threading.Event, d: ContentRouteDependencies) -> None:
    while not done.wait(20):
        if not d.heartbeat_summary_job(job_id, d.summary_runner_id()):
            return


def run_summary_job(job_id: str, config: dict[str, str], d: ContentRouteDependencies) -> None:
    runner = d.summary_runner_id()
    job = d.claim_summary_job(job_id, runner)
    if not job:
        return
    done = threading.Event()
    beat = threading.Thread(
        target=_heartbeat,
        args=(job_id, done, d),
        name=f"summary-heartbeat-{job_id[:8]}",
        daemon=True,
    )
    beat.start()
    try:
        item = d.get_task(job["task_id"], owner_id=job["owner_id"])
        stale = not item or int(item.get("content_revision") or 0) != int(job.get("content_revision") or 0)
        if not item or item.get("status") != "success" or not item.get("segments") or stale:
            d.fail_summary_job(job_id, runner, "任务内容已变化；请刷新后重新生成")
            return
        def progress(stage: str, completed: int, total: int) -> None:
            if not d.update_summary_job_progress(
                job_id,
                runner,
                stage=stage,
                completed_steps=completed,
                total_steps=total,
            ):
                raise AIServiceError("后台任务已停止或账号状态已变化")
        def get_evidence(index: int, total: int, signature: str) -> str | None:
            return d.get_summary_evidence(
                job["task_id"], job["owner_id"],
                content_revision=int(job["content_revision"]), template=job["template"],
                chunk_index=index, chunk_total=total, chunk_signature=signature,
            )
        def save_evidence(index: int, total: int, signature: str, evidence: str) -> None:
            if not d.save_summary_evidence(
                job["task_id"], job["owner_id"],
                content_revision=int(job["content_revision"]), template=job["template"],
                chunk_index=index, chunk_total=total, chunk_signature=signature,
                evidence=evidence,
            ):
                raise AIServiceError("任务内容已变化，分段分析未保存")
        notes = d.generate_notes(
            item.get("title") or "转录总结", item["segments"],
            template=job["template"], ai_config=config, on_progress=progress,
            evidence_get=get_evidence, evidence_save=save_evidence,
        )
        if not d.complete_summary_job(
            job_id,
            runner,
            summary_md=notes.get("summary_md") or "",
            chapters=notes.get("chapters") or item.get("chapters") or [],
        ):
            d.fail_summary_job(
                job_id, runner, "生成期间字幕、笔记或账号状态发生变化；原有内容未被覆盖"
            )
    except AIServiceError as error:
        d.fail_summary_job(
            job_id, runner, f"{error}。已完成的分段分析仍会保留，点击重新生成可继续"
        )
    except Exception:
        d.fail_summary_job(
            job_id, runner, "后台生成遇到意外错误；原有笔记未被覆盖，已完成的分段分析仍会保留"
        )
    finally:
        done.set()
        beat.join(timeout=2)


def build_content_router(d: ContentRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["content"])

    @router.get("/api/tasks/{task_id}/summary-job")
    def job(task_id: str, request: Request) -> dict:
        owner = request.state.user["id"]
        if not d.get_task(task_id, owner_id=owner):
            raise HTTPException(404, "任务不存在")
        return {"job": d.latest_summary_job(task_id, owner)}

    @router.post("/api/tasks/{task_id}/summary")
    def summary(task_id: str, request: Request, template: str = "general", scope: str = "all"):
        owner = request.state.user["id"]
        item = d.get_task(task_id, owner_id=owner)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success" or not item.get("segments"):
            raise HTTPException(409, "任务尚无成功转录，不能生成")
        if template not in d.summary_templates():
            raise HTTPException(400, "总结模板无效")
        rev = int(item.get("content_revision") or 0)
        title = item.get("title") or "转录总结"
        if scope == "chapters":
            try:
                notes = d.local_notes(title, item["segments"], template=template)
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
            updated = d.update_task(
                task_id, expected_owner_id=owner,
                expected_content_revision=rev, chapters=notes["chapters"],
            )
            if not updated:
                d.raise_write_conflict(owner, "字幕已被修改，本次生成基于旧内容，未保存；请重新生成")
            return {**notes, **_meta(updated, d)}
        config = d.client_ai_config(request) or d.shared_ai_config(request)
        try:
            workload = d.notes_workload(item["segments"])
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        if workload["background"] and config:
            try:
                record, created = d.reserve_summary_job(
                    task_id,
                    owner,
                    template=template,
                    content_revision=rev,
                    expected_summary_md=item.get("summary_md") or "",
                    total_steps=int(workload["total_steps"]),
                    active_limit=d.summary_active_limit(),
                    global_limit=d.summary_queue_limit(),
                )
            except ValueError as error:
                status = 429 if "已有一个长视频" in str(error) or "队列已满" in str(error) else 409
                raise HTTPException(status, str(error)) from error
            if created:
                d.summary_executor().submit(d.run_summary_job, record["id"], dict(config))
            return JSONResponse({"job": record, "background": True, "created": created}, status_code=202)
        try:
            notes = d.generate_notes(title, item["segments"], template=template, ai_config=config)
        except AIServiceError as error:
            raise HTTPException(
                502, f"AI 笔记生成失败：{error}；原有笔记未被覆盖，请检查 AI 设置后重试"
            ) from error
        if not notes.get("chapters"):
            notes["chapters"] = item.get("chapters") or []
        updated = d.update_task(
            task_id,
            expected_owner_id=owner,
            expected_content_revision=rev,
            expected_summary_md=item.get("summary_md") or "",
            chapters=notes["chapters"],
            summary_md=notes["summary_md"],
            mindmap={},
        )
        if not updated:
            d.raise_write_conflict(owner, "字幕或笔记已被修改，本次生成基于旧内容，未保存；请重新生成")
        return {**notes, **_meta(updated, d)}

    @router.patch("/api/tasks/{task_id}/summary")
    def update_summary(task_id: str, payload: SummaryUpdateInput, request: Request) -> dict:
        owner = request.state.user["id"]
        item = d.get_task(task_id, owner_id=owner)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success":
            raise HTTPException(409, "任务尚未成功，不能编辑笔记")
        if payload.expected_content_revision != int(item.get("content_revision") or 0):
            raise HTTPException(409, "字幕已变化，这份笔记编辑基于旧字幕，未保存；请刷新后重试")
        if payload.expected_summary_signature != _sig(item.get("summary_md") or ""):
            raise HTTPException(409, "笔记已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试")
        text = payload.summary_md.strip()
        if not text:
            raise HTTPException(400, "笔记内容不能为空")
        if len(text) > 50000:
            raise HTTPException(400, "笔记内容不能超过 50000 字符")
        updated = d.update_task(
            task_id,
            expected_owner_id=owner,
            expected_content_revision=payload.expected_content_revision,
            expected_summary_md=item.get("summary_md") or "",
            summary_md=text,
            mindmap={},
        )
        if not updated:
            d.raise_write_conflict(owner, "字幕或笔记已变化，本次编辑未保存；请刷新后重试")
        return {"summary_md": updated["summary_md"], "updated_at": updated["updated_at"], **_meta(updated, d)}

    @router.post("/api/tasks/{task_id}/translate")
    def translate(task_id: str, payload: TranslateInput, request: Request) -> dict:
        owner = request.state.user["id"]
        item = d.get_task(task_id, owner_id=owner)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success" or not item.get("segments"):
            raise HTTPException(409, "任务尚无成功转录，不能翻译")
        lang, _ = d.normalize_target_lang(payload.target_lang)
        source = _same_language(item, lang)
        if source:
            return {
                "skipped": True,
                "reason": "same_language",
                "source_language": source,
                "target": lang,
                "translations": [],
                "done": True,
            }
        config = d.client_ai_config(request) or d.shared_ai_config(request)
        if not config:
            raise HTTPException(
                400, "翻译需要 AI：本站未配置共享 AI，请返回首页，在侧栏「AI 设置」中填写个人 API Key"
            )
        rev = int(item.get("content_revision") or 0)
        if not d.reserve_translation_generation(
            task_id,
            lang,
            payload.translation_generation,
            begin_translation=payload.begin_translation,
            expected_owner_id=owner,
            expected_content_revision=rev,
        ):
            d.raise_write_conflict(owner, "字幕或翻译操作已变化，本批次未执行；请按当前语言重新翻译")
        total = len(item["segments"])
        start = max(0, min(payload.start, total))
        try:
            result = d.translate_segments(
                item["segments"][start:start + payload.count],
                ai_config=config,
                batch_size=payload.count,
                target_lang=payload.target_lang,
            )
        except AIServiceError as error:
            raise HTTPException(
                502, f"翻译失败：{error}；请返回首页检查「AI 设置」中的接口地址、模型名和 Key"
            ) from error
        translations = result["translations"]
        if str(result.get("target") or lang) != lang:
            raise HTTPException(502, "翻译服务返回了与请求不一致的目标语言")
        if not d.merge_translations(
            task_id,
            start,
            translations,
            lang,
            payload.translation_generation,
            expected_owner_id=owner,
            expected_content_revision=rev,
        ):
            d.raise_write_conflict(owner, "字幕或翻译操作已变化，本次结果未保存；请按当前语言重新翻译")
        return {
            "start": start,
            "translations": translations,
            "total": total,
            "done": start + len(translations) >= total,
            "target": lang,
            "translation_generation": payload.translation_generation,
        }

    @router.patch("/api/tasks/{task_id}/translation-visibility")
    def visibility(task_id: str, payload: TranslationVisibilityInput, request: Request) -> dict:
        updated = d.update_task(
            task_id,
            expected_owner_id=request.state.user["id"],
            translation_visible=payload.translation_visible,
        )
        if not updated:
            d.raise_write_conflict(request.state.user["id"], "任务状态已变化，本次显示偏好未保存；请刷新重试")
        return {"translation_visible": updated["translation_visible"], "updated_at": updated["updated_at"]}

    @router.post("/api/tasks/{task_id}/paragraphs")
    def paragraphs(task_id: str, request: Request) -> dict:
        owner = request.state.user["id"]
        item = d.get_task(task_id, owner_id=owner)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success" or not item.get("segments"):
            raise HTTPException(409, "任务尚无成功转录，不能分段")
        config = d.client_ai_config(request) or d.shared_ai_config(request)
        if not config:
            raise HTTPException(400, "智能分段需要 AI：本站未配置共享 AI，请返回首页，在侧栏「AI 设置」中填写个人 API Key")
        try:
            output = d.semantic_paragraphs(item["segments"], ai_config=config)
        except AIServiceError as error:
            raise HTTPException(502, f"智能分段失败：{error}；已保留现有分段") from error
        updated = d.update_task(
            task_id,
            expected_owner_id=owner,
            expected_content_revision=int(item.get("content_revision") or 0),
            paragraphs=output,
        )
        if not updated:
            d.raise_write_conflict(owner, "字幕已被修改，本次分段基于旧内容，未保存；请重新分段")
        return {"paragraphs": output, "count": len(output)}

    @router.post("/api/ai/test")
    def ai_test(request: Request) -> dict:
        # 没填自己 key 的人测的是**站长的**共享额度,而这个接口每调一次就
        # 真发一次上游请求。正常人点「测试连接」一天也就几次;这道闸既拦住
        # 刷额度,也拦住拿它当对外发请求的跳板。
        d.guard(
            request, "ai-test",
            identity=str(request.state.user["id"]),
            identity_rule=abuse.AI_TEST_PER_ACCOUNT,
            global_rule=abuse.AI_TEST_GLOBAL,
        )
        config = d.client_ai_config(request)
        shared = False
        if not config:
            config = d.shared_ai_config(request)
            if not config:
                raise HTTPException(400, "请先填写 API Key 再测试（本站未配置共享 AI）")
            shared = True
        started = time.monotonic()
        try:
            output = d.ai_connectivity_test(config)
        except AIServiceError as error:
            raise HTTPException(502, str(error)) from error
        return {
            **output,
            "ok": True,
            "shared": shared,
            "latency_ms": int((time.monotonic() - started) * 1000),
        }

    @router.post("/api/tasks/{task_id}/questions")
    def question(task_id: str, payload: QuestionInput, request: Request) -> dict:
        owner = request.state.user["id"]
        # 每一次追问都是一次真实的模型调用,默认烧的是共享额度。40 次 / 10 分钟
        # 比任何人真的读一份笔记时会问的都多,脚本却一眼就撞上。
        d.guard(
            request, "question",
            identity=str(owner),
            identity_rule=abuse.QUESTION_PER_ACCOUNT,
            global_rule=abuse.QUESTION_GLOBAL,
        )
        item = d.get_task(task_id, owner_id=owner)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success" or not item.get("segments"):
            raise HTTPException(409, "任务尚无成功转录，不能问答")
        revision = int(item.get("content_revision") or 0)
        thread = (
            d.get_chat_thread(payload.thread_id, task_id=task_id, owner_id=owner)
            if payload.thread_id
            else None
        )
        if payload.thread_id and not thread:
            raise HTTPException(404, "对话不存在或已过期")
        if thread and int(thread.get("content_revision") or 0) != revision:
            raise HTTPException(409, "这段对话基于旧字幕，已转为只读；请新建对话后继续提问")
        history = (
            d.list_chat_messages(thread["id"], task_id=task_id, owner_id=owner, limit=10)
            if thread
            else []
        )
        focus = (
            {
                "time": payload.focus_time or 0,
                "label": payload.focus_label or "当前视频片段",
            }
            if payload.focus_time is not None or payload.focus_label
            else None
        )
        try:
            config = d.client_ai_config(request) or d.shared_ai_config(request)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error

        def complete(on_delta=None, cancelled=None):
            try:
                answer_args = {
                    "ai_config": config,
                    **({"history": history, "focus": focus} if history or focus else {}),
                }
                output = d.answer_question(payload.question, item["segments"], **answer_args, **({"on_delta": on_delta} if on_delta else {}))
                if cancelled is not None and cancelled.is_set():
                    raise InterruptedError("client disconnected")
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
            followups = [
                str(value)[:240] for value in output.get("followups", []) if str(value).strip()
            ][:2]
            citations = output.get("citations", [])
            if not isinstance(citations, list):
                citations = []
            turn = d.append_chat_turn(
                thread_id=thread["id"] if thread else None,
                task_id=task_id,
                owner_id=owner,
                title=payload.question[:36],
                user_content=payload.question,
                assistant_content=output["answer"],
                user_citations=[payload.focus_time] if payload.focus_time is not None else [],
                citations=citations,
                followups=followups,
                expected_content_revision=revision,
                retention_hours=d.user_retention_hours(request.state.user),
            )
            errors = {
                "owner_inactive": (403, "账号已不可用，本次问答未保存"),
                "task_missing": (409, "字幕已被修改，本次回答基于旧内容，未保存；请重新提问"),
                "task_stale": (409, "字幕已被修改，本次回答基于旧内容，未保存；请重新提问"),
                "thread_missing": (409, "对话已在其他页面删除，本次问答未保存；请新建对话后重试"),
                "thread_stale": (409, "这段对话基于旧字幕，已转为只读；请新建对话后继续提问"),
            }
            if turn["status"] in errors:
                raise HTTPException(*errors[turn["status"]])
            return {
                **output,
                "followups": followups,
                "citations": citations,
                "thread": _thread_public(turn["thread"], revision),
                "user_message": turn["user_message"],
                "assistant_message": turn["assistant_message"],
            }

        if "text/event-stream" not in request.headers.get("accept", ""):
            return complete()

        async def events():
            cancelled = threading.Event()
            pending = queue.Queue(maxsize=32)

            def emit(kind, value):
                while not cancelled.is_set():
                    try:
                        pending.put((kind, value), timeout=0.1)
                        return
                    except queue.Full:
                        continue
                raise InterruptedError("client disconnected")

            def produce():
                try:
                    result = complete(lambda text: emit("delta", {"text": text}) if text else None, cancelled)
                    emit("done", result)
                except InterruptedError:
                    pass
                except HTTPException as error:
                    emit("error", {"status": error.status_code, "detail": error.detail})
                except Exception:
                    if not cancelled.is_set():
                        emit("error", {"status": 500, "detail": "回答未完成，请重试；本次未保存"})

            work = asyncio.create_task(asyncio.to_thread(produce))
            try:
                yield ": connected\n\n"
                while not cancelled.is_set():
                    if await request.is_disconnected():
                        break
                    try:
                        kind, value = pending.get_nowait()
                    except queue.Empty:
                        await asyncio.sleep(0.025)
                        continue
                    yield f"event: {kind}\ndata: {json.dumps(value, ensure_ascii=True)}\n\n"
                    if kind in {"done", "error"}:
                        break
            finally:
                cancelled.set()
                # urllib may still be in its bounded read; don't hold up disconnect handling.
                work.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

        return StreamingResponse(events(), media_type="text/event-stream", headers={
            "Cache-Control": "no-cache", "X-Accel-Buffering": "no",
        })

    return router
