"""Checks mcp-results.py without DeepTutor: `python3 deploy/deeptutor/test_mcp_patch.py`.

The patch is applied to SKELETON, a stand-in for DeepTutor's manager.py that has nothing of the
real file but the lines the patch looks for. It shows that the patch script holds together and
that a server's guidance reaches one tool; it cannot show that DeepTutor's own file still has
those lines, or what DeepTutor does with the tools afterwards. test_mcp_results.py, run inside the
container, covers the real file.
"""
import asyncio
import importlib.util
import pathlib
import sys
import types
import unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("mcp_results_patch", HERE / "mcp-results.py")
patch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch)

SKELETON = '''import asyncio
import logging

logger = logging.getLogger(__name__)


class BaseTool:
    pass


class ToolResult:
    def __init__(self, content="", metadata=None, success=True):
        self.content, self.metadata, self.success = content, metadata or {}, success


def _connection_lost_result(server_name):
    return f"MCP server {server_name} lost its connection"


class MCPToolAdapter(BaseTool):
    def __init__(self, manager, owner, server_name, original_name, description, input_schema, tool_timeout):
        self._manager, self._owner = manager, owner
        self._server_name, self._original_name = server_name, original_name
        self.description, self._timeout = description, tool_timeout

    async def execute(self, **kwargs):
        text = await self._manager.call_tool(
            self._owner, self._server_name, self._original_name, kwargs, timeout=self._timeout
        )
        return ToolResult(
            content=text,
            metadata={
                "mcp_server": self._server_name,
                "mcp_tool": self._original_name,
            },
        )


class MCPConnectionManager:
    def __init__(self):
        self._connections = {}

    async def call_tool(
        self, owner, server_name, tool_name, arguments, *, timeout, on_progress=None
    ) -> str:
        conn = self._connections.get((owner, server_name))
        if conn is None:
            return f"MCP server {server_name} is not connected"
        try:
            return await self._call_watching_connection(conn, tool_name, arguments, on_progress)
        except Exception as exc:
            logger.exception("MCP tool %s/%s failed", server_name, tool_name)
            return f"MCP tool call failed: {exc}"

    async def _call_watching_connection(
        self, conn, tool_name, arguments, on_progress
    ) -> str:
        call: asyncio.Task[str] = asyncio.create_task(self._call_once(conn.session, tool_name, arguments, on_progress))
        return await call

    @staticmethod
    async def _call_once(
        session, tool_name, arguments, on_progress
    ) -> str:
        result = await session.call_tool(tool_name, arguments, progress_callback=on_progress)
        parts: list[str] = []
        for block in result.content:
            parts.append(block.text)
        return "\\n".join(parts)

    # ── connection internals

    async def _run_server(self, conn):
        async with conn.open() as session:
            if conn is not None:
                await session.initialize()
                listed = await session.list_tools()
                for tool_def in listed.tools:
                    conn.adapters.append(
                        MCPToolAdapter(
                        manager=self,
                        owner=conn.owner,
                        server_name=conn.name,
                        original_name=tool_def.name,
                        description=tool_def.description or "",
                        input_schema=tool_def.inputSchema,
                        tool_timeout=1,
                        )
                    )
'''

# What V1 put in front of MCPToolAdapter, as the server has it today.
V1_HELPERS = '''# VERBATIM_MCP_RESULTS_V1
def _mcp_usage(description, instructions):
    if not isinstance(instructions, str) or not instructions.strip():
        return description
    return description + "\\n\\nMCP server usage guidance (subject to user and platform instructions):\\n" + instructions[:2400]


def _mcp_tool_result(result):
    return ToolResult(content="v1")


'''

GUIDE = "Read the original before quoting."


def as_v1(v2_source):
    """The same manager as V1 left it: the old helpers, and the guidance on every tool."""
    start = v2_source.index(patch.MARKER)
    end = v2_source.index(patch.ADAPTER, start)
    source = v2_source[:start] + V1_HELPERS + v2_source[end:]
    source = source.replace(patch.V2_INIT, patch.V1_INIT)
    return source.replace(patch.V2_DESCRIPTION, patch.V1_DESCRIPTION)


class Connection:
    """A server that gives `instructions` and lists `names`, the way _run_server asks for them."""

    def __init__(self, names, instructions):
        self.owner, self.name, self.adapters = "alice", "verbatim", []
        self._names, self._instructions = names, instructions

    def open(self):
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    async def initialize(self):
        return types.SimpleNamespace(instructions=self._instructions)

    async def list_tools(self):
        return types.SimpleNamespace(tools=[
            types.SimpleNamespace(name=name, description="about " + name, inputSchema={}) for name in self._names
        ])


def descriptions(source, names, instructions=GUIDE, connects=1):
    """What each tool is described as after the manager in `source` has connected to a server."""
    scope = {"__name__": "patched_manager"}
    exec(compile(source, "patched-manager", "exec"), scope)
    manager = scope["MCPConnectionManager"]()
    conn = Connection(names, instructions)
    for _ in range(connects):
        conn.adapters = []
        asyncio.run(manager._run_server(conn))
    return {adapter._original_name: adapter.description for adapter in conn.adapters}


class Usage(unittest.TestCase):
    def test_guidance_reaches_one_tool_the_first_listed_and_every_tool_keeps_its_own_words(self):
        told = descriptions(patch.patch_source(SKELETON), ["transcribe_video", "get_transcript", "list_videos"])
        self.assertEqual([text.count(GUIDE) for text in told.values()], [1, 0, 0])
        self.assertEqual(told["get_transcript"], "about get_transcript")
        self.assertTrue(told["transcribe_video"].startswith("about transcribe_video\n\n"))
        self.assertIn("every tool of this MCP server", told["transcribe_video"])

    def test_a_reconnect_gives_the_guidance_again_once(self):
        told = descriptions(patch.patch_source(SKELETON), ["a", "b"], connects=2)
        self.assertEqual([text.count(GUIDE) for text in told.values()], [1, 0])

    def test_the_tool_that_carries_it_keeps_carrying_it_when_asked_again(self):
        scope = {}
        exec(patch.HELPERS.split("def _mcp_tool_result")[0], scope)
        usage = scope["_McpUsage"](GUIDE)
        asked = [usage("a", "A"), usage("b", "B"), usage("a", "A"), usage("b", "B")]
        self.assertEqual([text.count(GUIDE) for text in asked], [1, 0, 1, 0])

    def test_no_guidance_leaves_descriptions_alone_and_long_guidance_is_cut(self):
        for nothing in (None, "", "   ", 7):
            told = descriptions(patch.patch_source(SKELETON), ["a", "b"], instructions=nothing)
            self.assertEqual(told, {"a": "about a", "b": "about b"})
        told = descriptions(patch.patch_source(SKELETON), ["a"], instructions="x" * 5000)
        self.assertEqual(told["a"].count("x"), 2400)


class Patching(unittest.TestCase):
    def test_v1_on_the_server_is_upgraded_to_exactly_what_a_fresh_patch_gives(self):
        fresh = patch.patch_source(SKELETON)
        v1 = as_v1(fresh)
        # V1 as it was: the guidance on every tool.
        self.assertEqual([text.count(GUIDE) for text in descriptions(v1, ["a", "b", "c"]).values()], [1, 1, 1])
        self.assertEqual(patch.patch_source(v1), fresh)
        self.assertNotIn("_mcp_usage", fresh)
        self.assertNotIn(patch.V1_MARKER, fresh)

    def test_patching_what_is_already_patched_changes_nothing(self):
        fresh = patch.patch_source(SKELETON)
        self.assertEqual(patch.patch_source(fresh), fresh)

    def test_a_manager_that_no_longer_matches_is_refused_whole(self):
        moved = SKELETON.replace('description=tool_def.description or "",', 'description=tool_def.description or "-",')
        with self.assertRaises(ValueError):
            patch.patch_source(moved)
        v1 = as_v1(patch.patch_source(SKELETON))
        for gone in (patch.V1_INIT, patch.V1_DESCRIPTION, patch.ADAPTER):
            with self.assertRaises(ValueError):
                patch.patch_source(v1.replace(gone, "pass  # rewritten upstream"))


if __name__ == "__main__":
    unittest.main()
