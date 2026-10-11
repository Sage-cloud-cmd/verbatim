"""Behavioral regression suite; run inside the existing DeepTutor container."""
import asyncio
import importlib.util
import os
import sys
import types
import unittest
from unittest.mock import patch

from mcp.types import CallToolResult, TextContent

path = os.environ.get("DT_MCP_MANAGER_PATH", "/app/deeptutor/services/mcp/manager.py")
spec = importlib.util.spec_from_file_location("deeptutor.services.mcp.manager_regression", path)
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)


class Session:
    def __init__(self, result):
        self.result = result
        self.arguments = None
        self.progress = None
    async def call_tool(self, name, arguments, progress_callback):
        self.arguments = arguments
        self.progress = progress_callback
        if isinstance(self.result, BaseException):
            raise self.result
        return self.result


def manager(result):
    obj = module.MCPConnectionManager.__new__(module.MCPConnectionManager)
    session = Session(result)
    obj._connections = {("alice", "verbatim"): types.SimpleNamespace(session=session, status="connected", task=None)}
    return obj, session


def adapter(obj):
    return module.MCPToolAdapter(manager=obj, owner="alice", server_name="verbatim", original_name="get_transcript", description="Original transcript", input_schema={"type": "object", "properties": {}}, tool_timeout=1)


class Results(unittest.IsolatedAsyncioTestCase):
    async def test_tool_error_is_unsuccessful_with_actionable_text(self):
        obj, _ = manager(CallToolResult(content=[TextContent(type="text", text="Use the exact next_cursor")], isError=True))
        result = await adapter(obj).execute(cursor=":first:")
        self.assertEqual((result.success, "next_cursor" in result.content, result.metadata.get("mcp_is_error")), (False, True, True))

    async def test_structured_controls_reach_model_once_without_copying_original(self):
        structured = {"paragraphs": [{"text": "UNIQUE ORIGINAL"}], "next_from_seconds": 45, "transcript_revision": 3, "complete": False}
        obj, session = manager(CallToolResult(content=[TextContent(type="text", text="[00:00] UNIQUE ORIGINAL")], structuredContent=structured))
        result = await adapter(obj).execute(video_id="own")
        self.assertEqual((result.success, result.metadata.get("mcp_structured_content"), "45" in result.content, "transcript_revision" in result.content, result.content.count("UNIQUE ORIGINAL"), session.arguments), (True, structured, True, True, 1, {"video_id": "own"}))

    async def test_structured_only_payload_is_readable(self):
        obj, _ = manager(CallToolResult(content=[], structuredContent={"answer": "structured-only"}))
        result = await adapter(obj).execute()
        self.assertEqual((result.success, "structured-only" in result.content), (True, True))

    async def test_transport_failure_is_unsuccessful_without_exception_details(self):
        obj, _ = manager(RuntimeError("private transport detail"))
        result = await adapter(obj).execute()
        self.assertEqual((result.success, "private transport detail" in result.content), (False, False))

    async def test_disconnected_server_is_unsuccessful(self):
        obj, _ = manager(CallToolResult(content=[]))
        obj._connections.clear()
        result = await adapter(obj).execute()
        self.assertEqual((result.success, "not connected" in result.content), (False, True))

    async def test_legacy_string_api_and_progress_callback_remain_supported(self):
        obj, session = manager(CallToolResult(content=[TextContent(type="text", text="legacy text")]))
        async def progress(*args):
            pass
        text = await obj.call_tool("alice", "verbatim", "read", {"limit": 1}, timeout=1, on_progress=progress)
        self.assertEqual((type(text), "legacy text" in str(text), session.progress is progress), (str, True, True))

    async def test_initialize_instructions_reach_the_model_once_on_the_first_tool(self):
        class InitSession:
            def __init__(self, *_args): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *_args): pass
            async def initialize(self): return types.SimpleNamespace(instructions="Read original before quoting")
            async def list_tools(self): return types.SimpleNamespace(tools=[
                types.SimpleNamespace(name="read", description="Read transcript", inputSchema={"type": "object"}),
                types.SimpleNamespace(name="list", description="List videos", inputSchema={"type": "object"}),
            ])
        obj, _ = manager(CallToolResult(content=[]))
        async def transport(*args, **kwargs): return None, None
        obj._open_transport = transport
        conn = types.SimpleNamespace(name="verbatim", owner="alice", config=types.SimpleNamespace(tool_timeout=1, tool_allowed=lambda *_: True), shutdown=asyncio.Event(), session=None, adapters=[])
        ready = asyncio.get_running_loop().create_future()
        with patch("mcp.ClientSession", InitSession):
            task = asyncio.create_task(obj._run_server(conn, ready))
            await asyncio.wait_for(ready, 1)
            descriptions = [adapter.get_definition().description for adapter in conn.adapters]
            conn.shutdown.set()
            await task
        copies = [description.count("Read original before quoting") for description in descriptions]
        self.assertEqual((copies, "Read transcript" in descriptions[0], "List videos" in descriptions[1]), ([1, 0], True, True))

    async def test_turn_cancellation_still_cancels_inflight_call(self):
        started, cancelled = asyncio.Event(), asyncio.Event()
        class Pending(Session):
            async def call_tool(self, *args, **kwargs):
                started.set()
                try: await asyncio.Event().wait()
                finally: cancelled.set()
        obj, _ = manager(None)
        obj._connections[("alice", "verbatim")].session = Pending(None)
        task = asyncio.create_task(adapter(obj).execute())
        await started.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError): await task
        self.assertTrue(cancelled.is_set())


if __name__ == "__main__":
    unittest.main()
