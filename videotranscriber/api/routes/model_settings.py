"""Model settings operate only on the authenticated caller."""
from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from fastapi.responses import JSONResponse
from videotranscriber.api.schemas import ModelSettingsInput
from videotranscriber.domain.asr_errors import CloudASRError
from videotranscriber.services import user_models

_MESSAGES = {'billing': '余额不足或额度已用完', 'credential': 'Key 无效或没有权限',
             'transient': '临时故障，请稍后重试', 'invalid': '返回异常'}


class _PrivateValidationRoute(APIRoute):
    def get_route_handler(self):
        original = super().get_route_handler()
        async def handler(request):
            try:
                return await original(request)
            except RequestValidationError:
                # FastAPI's default 422 includes rejected input, potentially the key.
                return JSONResponse(status_code=422, content={'detail': '模型配置格式无效'})
        return handler


def build_model_settings_router(*, shared_ai_available, ai_connectivity_test, guard=None):
    router = APIRouter(prefix='/api/me/model-settings', tags=['models'], route_class=_PrivateValidationRoute)

    @router.get('')
    def get_settings(request: Request):
        user_id = request.state.user['id']
        return {**user_models.get_settings(user_id), 'shared_ai_available': bool(shared_ai_available(user_id))}

    @router.put('/{slot}')
    def save_settings(slot: str, payload: ModelSettingsInput, request: Request):
        try:
            return user_models.save_config(request.state.user['id'], slot, payload.model_dump())
        except ValueError as error:
            raise HTTPException(400, str(error)) from None

    @router.delete('/{slot}')
    def delete_settings(slot: str, request: Request):
        try:
            user_models.delete_config(request.state.user['id'], slot)
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        return {'ok': True}

    @router.post('/{slot}/test')
    def test_settings(slot: str, payload: ModelSettingsInput, request: Request):
        if guard is not None:
            from videotranscriber.services import abuse
            guard(request, 'ai-test', identity=request.state.user['id'],
                  identity_rule=abuse.AI_TEST_PER_ACCOUNT, global_rule=abuse.AI_TEST_GLOBAL)
        try:
            result = user_models.test_config(request.state.user['id'], slot, payload.model_dump(), ai_connectivity_test) or {}
        except CloudASRError as error:
            raise HTTPException(502, dict(kind=error.kind, code=error.code, message=_MESSAGES[error.kind])) from None
        except ValueError as error:
            # Only local input validation may reach this branch; provider errors below
            # are normalized by the service before crossing the HTTP boundary.
            raise HTTPException(400, str(error)) from None
        except Exception:
            raise HTTPException(502, dict(kind='invalid', code='InvalidResponse', message=_MESSAGES['invalid'])) from None
        return {'ok': True, **result}

    @router.post('/{slot}/models')
    def list_models(slot: str, payload: ModelSettingsInput, request: Request):
        if guard is not None:
            from videotranscriber.services import abuse
            guard(request, 'ai-test', identity=request.state.user['id'],
                  identity_rule=abuse.AI_TEST_PER_ACCOUNT, global_rule=abuse.AI_TEST_GLOBAL)
        try:
            return user_models.list_config_models(request.state.user['id'], slot, payload.model_dump())
        except CloudASRError as error:
            raise HTTPException(502, dict(kind=error.kind, code=error.code, message=_MESSAGES[error.kind])) from None
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        except Exception:
            raise HTTPException(502, dict(kind='invalid', code='InvalidResponse', message=_MESSAGES['invalid'])) from None

    return router
