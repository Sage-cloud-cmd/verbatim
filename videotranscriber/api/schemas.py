"""Validated HTTP request payloads, kept separate from route handlers."""

from __future__ import annotations

import uuid
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class URLTaskInput(BaseModel):
    url: str
    language: str = "auto"


class TranscriptImportInput(BaseModel):
    """External subtitle import: structured segments take priority over pasted text."""

    model_config = ConfigDict(extra="forbid")
    url: str = ""
    title: str = ""
    text: str = ""
    segments: list = Field(default_factory=list)
    language: str = "auto"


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
    retention_days: int


class StorageCleanupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: str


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
    email: str
    password: str


class RegisterInput(LoginInput):
    invite: str = Field(default="", max_length=128)


class PasswordChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str
    new_password: str


class UserStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str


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
    text: str
    expected_content_revision: int = Field(ge=0)


class SummaryUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    summary_md: str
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
