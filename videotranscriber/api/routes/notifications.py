"""Notifications are scoped to the authenticated user, including administrators."""
from fastapi import APIRouter, Request
from videotranscriber.services import asr_notices


def build_notifications_router():
    router = APIRouter(prefix="/api/notifications", tags=["notifications"])

    @router.get("")
    def notifications(request: Request):
        return asr_notices.notifications(request.state.user["id"])

    @router.post("/read")
    def read(request: Request):
        return asr_notices.mark_read(request.state.user["id"])

    return router
