"""Validated HTTP request payloads, kept separate from route handlers."""

from __future__ import annotations

import uuid
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class McpTokenCreateInput(BaseModel):
    """名称的实际规则(去空白、1–40 字、无控制字符)在 services.mcp_tokens 里校验。"""

    model_config = ConfigDict(extra="forbid")
    name: str = Field(default="", max_length=200)


class ModelSettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    provider: str = Field(default="openai_compatible", max_length=32)
    base_url: str = Field(default="", max_length=4096)
    model: str = Field(default="", max_length=100)
    key: str = Field(default="", max_length=512)


# 每一个上限都只为一件事:**没有反代时应用也不会被一个请求体撑爆**。
# 生产前面确实有 nginx 的 client_max_body_size,但那是部署配置,会漂、会被换掉;
# 字段长度跟着代码走,换谁在前面都还在。数值取「真实内容的几倍」,不卡正常使用。
class URLTaskInput(BaseModel):
    url: str = Field(max_length=4096)
    language: str = Field(default="auto", max_length=32)


class TranscriptImportInput(BaseModel):
    """External subtitle import: structured segments take priority over pasted text."""

    model_config = ConfigDict(extra="forbid")
    url: str = Field(default="", max_length=4096)
    title: str = Field(default="", max_length=500)
    # 一部长片的字幕纯文本也就几百 KB;4 MB 是给它留的几倍余量。
    text: str = Field(default="", max_length=4_000_000)
    segments: list = Field(default_factory=list, max_length=50_000)
    language: str = Field(default="auto", max_length=32)
    subtitle_origin: Literal["", "ai", "manual"] = ""


class DouyinAudioImportInput(BaseModel):
    """Browser-captured Douyin metadata; the signed audio URL is never persisted."""

    model_config = ConfigDict(extra="forbid")
    source_url: str = Field(min_length=1, max_length=2048)
    video_id: str = Field(min_length=8, max_length=32)
    title: str = Field(default="", max_length=500)
    duration: float = Field(gt=0)
    audio_url: str = Field(min_length=1)
    language: str = Field(default="auto", max_length=32)


class XiaoeAudioImportInput(BaseModel):
    """Browser-captured Xiaoe metadata; the signed audio URL is never persisted."""

    model_config = ConfigDict(extra="forbid")
    source_url: str = Field(min_length=1, max_length=2048)
    video_id: str = Field(min_length=8, max_length=82)
    title: str = Field(default="", max_length=500)
    duration: float = Field(gt=0)
    audio_url: str = Field(min_length=1)
    language: str = Field(default="auto", max_length=32)


class StorageSettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    retention_days: int = Field(ge=1, le=3650)


class StorageCleanupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: str = Field(max_length=32)


class TaskStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class TaskTitleUpdateInput(BaseModel):
    """Rename one owned task without changing its transcript or derived content."""

    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=500)
    expected_title_revision: int = Field(ge=0)


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # 320 是邮箱地址的理论上限(本地部分 64 + @ + 域名 255)。
    email: str = Field(max_length=320)
    # 密码真正的规则是 10–200(services/authentication.validate_password),
    # 这里留到 1024 是为了让「太长了」仍然由那句中文提示来回答,而不是一个
    # 光秃秃的 422;同时又不至于让人把一兆字节灌进 PBKDF2。
    password: str = Field(max_length=1024)


class RegisterInput(LoginInput):
    invite: str = Field(default="", max_length=128)


class PasswordChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str = Field(max_length=1024)
    new_password: str = Field(max_length=1024)


class UserStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str = Field(max_length=32)


class BulkDeleteUserTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=64)
    status: str = Field(pattern="^(pending|approved|disabled|rejected)$")


class BulkDeleteUsersInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    users: list[BulkDeleteUserTarget] = Field(min_length=1, max_length=200)


class RegistrationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    open: bool
    max_users: int = Field(ge=1, le=200)


class ExtensionDownloadInput(BaseModel):
    """站长填的扩展下载地址。

    地址本身的合法性（只许 http(s)、必须带域名）由 storage 在写入时校验——
    那是唯一的写入口，挡在那儿比在每个调用方各挡一次可靠。
    """

    model_config = ConfigDict(extra="forbid")
    url: str = Field(max_length=2000)
    label: str = Field(default="", max_length=40)
    version: str = Field(default="", max_length=24)
    note: str = Field(default="", max_length=200)


class InviteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(default="", max_length=60)
    max_uses: int = Field(default=1, ge=1, le=50)
    ttl_days: Optional[int] = Field(default=7, ge=1, le=90)


class SharedAIInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = ""
    base_url: str = ""
    model: str = ""
    shared_for_all: bool = False


class QuestionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: str = Field(min_length=1, max_length=4000)
    thread_id: Optional[str] = Field(default=None, max_length=64)
    focus_time: Optional[float] = Field(default=None, ge=0)
    focus_label: Optional[str] = Field(default=None, max_length=240)


class ConversationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(default="新对话", max_length=80)


class SegmentUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # 一条字幕是一句话。5 万字符已经比任何一句都长几个数量级,
    # 但足以挡住「往一行里塞一兆」这种把数据库撑大的玩法。
    text: str = Field(max_length=50_000)
    expected_content_revision: int = Field(ge=0)


class SummaryUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # 长视频的笔记撑死几万字;20 万字符留了足够余量。
    summary_md: str = Field(max_length=200_000)
    expected_content_revision: int = Field(ge=0)
    expected_summary_signature: str = Field(pattern=r"^[0-9a-f]{24}$")


class MindmapNodeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=80)
    text: str = Field(default="", max_length=4000)


class MindmapPositionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dx: float = Field(ge=-50000, le=50000)
    dy: float = Field(ge=-50000, le=50000)


class MindmapUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nodes: dict[str, MindmapNodeInput] = Field(default_factory=dict, max_length=200)
    positions: dict[str, MindmapPositionInput] = Field(default_factory=dict, max_length=200)
    source_signature: str = Field(pattern=r"^[0-9a-f]{24}$")
    expected_mindmap_revision: int = Field(ge=0)


class TranslateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: int = Field(default=0, ge=0)
    count: int = Field(default=16, ge=1, le=50)
    target_lang: str = Field(default="zh", max_length=24)
    translation_generation: str = Field(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=16,
        max_length=64,
        pattern=r"^[A-Za-z0-9_-]+$",
    )
    begin_translation: bool = True


class TranslationVisibilityInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    translation_visible: bool
