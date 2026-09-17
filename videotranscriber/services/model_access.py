"""Resolve explicit user AI configuration before opt-in shared credentials."""
import os

from videotranscriber.repositories import accounts, settings
from videotranscriber.services import user_models


def shared_config():
    stored = settings.get_shared_ai_config()
    if stored:
        return stored
    key = os.getenv("AI_API_KEY", "").strip()
    if not key:
        return None
    return {"key": key, "base_url": os.getenv("AI_BASE_URL", "").strip(),
            "model": os.getenv("AI_MODEL", "").strip()}


def shared_allowed(user_id):
    if not user_id:
        return False
    user = accounts.get_user(user_id)
    return bool(user and (user.get("role") == "admin" or settings.get_setting("shared_ai_for_all") == "true"))


def shared_ai_available(user_id):
    return shared_allowed(user_id) and bool(shared_config())


def resolve_ai_config(user_id, shared_loader=None):
    personal = user_models.get_user_ai_config(user_id)
    if personal:
        return personal
    return (shared_loader or shared_config)() if shared_allowed(user_id) else None
