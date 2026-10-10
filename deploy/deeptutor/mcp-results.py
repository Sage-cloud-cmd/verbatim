"""Idempotent startup patch for DeepTutor 1.6.12 MCP result handling.

V2 differs from V1 in one thing: a server's usage guidance (the `instructions` of its initialize
result) reaches the model once, on the first tool the server lists, instead of being appended to
every tool description. With Verbatim's 11 tools V1 sent the same text 11 times on every model
request. A manager already patched with V1 is upgraded in place.
"""
from pathlib import Path
import os

MARKER = "# VERBATIM_MCP_RESULTS_V2"
V1_MARKER = "# VERBATIM_MCP_RESULTS_V1"
ADAPTER = "class MCPToolAdapter(BaseTool):"

HELPERS = '''# VERBATIM_MCP_RESULTS_V2
class _McpUsage:
    """One server's usage guidance, carried by one tool: the first it is asked about."""

    def __init__(self, instructions):
        text = instructions.strip() if isinstance(instructions, str) else ""
        self._text = text[:2400]
        self._carrier = None

    def __call__(self, name, description):
        if not self._text:
            return description
        if self._carrier is None:
            self._carrier = name
        if name != self._carrier:
            return description
        return description + "\\n\\nUsage guidance for every tool of this MCP server (given once, here; subject to user and platform instructions):\\n" + self._text


def _mcp_tool_result(result):
    import json
    from mcp import types

    parts = []
    for block in result.content:
        if isinstance(block, types.TextContent):
            parts.append(block.text)
        elif isinstance(block, types.ImageContent):
            parts.append("[MCP image omitted]")
        else:
            parts.append(str(block))
    structured = getattr(result, "structuredContent", None)
    is_error = bool(getattr(result, "isError", False))
    metadata = {"mcp_is_error": is_error}
    if structured is not None:
        metadata["mcp_structured_content"] = structured
        if not parts:
            raw = json.dumps(structured, ensure_ascii=False)
            parts.append(raw[:20000] + ("\\n[Structured output truncated; request a smaller page.]" if len(raw) > 20000 else ""))
        elif isinstance(structured, dict):
            keys = ("next_cursor", "next_from_seconds", "has_more", "complete", "transcript_revision", "origin", "returned_range", "total", "chapters_truncated", "can_retry_transcription", "transcript_info")
            controls = {key: structured[key] for key in keys if key in structured}
            video = structured.get("video")
            if isinstance(video, dict):
                controls["video"] = {key: video[key] for key in ("video_id", "transcribed_at") if key in video}
            notes = structured.get("notes")
            if isinstance(notes, dict):
                controls["notes"] = {key: notes[key] for key in ("revision", "stale", "edited", "truncated", "updated_at") if key in notes}
            hits = structured.get("hits")
            if isinstance(hits, list):
                controls["hits"] = [{key: hit[key] for key in ("video_id", "transcript_revision", "context_truncated") if key in hit} for hit in hits if isinstance(hit, dict)]
            if controls:
                parts.append("MCP result metadata: " + json.dumps(controls, ensure_ascii=False))
    content = "\\n".join(parts) or "(no output)"
    if is_error:
        content = "[MCP tool error]\\n" + content
    return ToolResult(content=content, metadata=metadata, success=not is_error)


'''

# Where the guidance is wired in: as upstream has it, as V1 left it, and as V2 wants it.
INIT = "                await session.initialize()"
V1_INIT = "                initialized = await session.initialize()"
V2_INIT = V1_INIT + '\n                _usage = _McpUsage(getattr(initialized, "instructions", None))'
DESCRIPTION = '                        description=tool_def.description or "",'
V1_DESCRIPTION = '                        description=_mcp_usage(tool_def.description or "", getattr(initialized, "instructions", None)),'
V2_DESCRIPTION = '                        description=_usage(tool_def.name, tool_def.description or ""),'


def replace_once(source, before, after):
    if source.count(before) != 1:
        raise ValueError("upstream source no longer matches a guarded patch location")
    return source.replace(before, after, 1)


def upgrade_v1(source):
    """A manager patched with V1: new helpers, and the guidance wired the V2 way."""
    start = source.index(V1_MARKER)
    end = source.index(ADAPTER, start)
    source = source[:start] + HELPERS + source[end:]
    source = replace_once(source, V1_INIT, V2_INIT)
    return replace_once(source, V1_DESCRIPTION, V2_DESCRIPTION)


def patch_upstream(source):
    source = replace_once(source, ADAPTER, HELPERS + ADAPTER)
    source = replace_once(source, "        text = await self._manager.call_tool(", "        result = await self._manager.call_tool_result(")
    source = replace_once(source, '''        return ToolResult(
            content=text,
            metadata={
                "mcp_server": self._server_name,
                "mcp_tool": self._original_name,
            },
        )''', '''        result.metadata.update({"mcp_server": self._server_name, "mcp_tool": self._original_name})
        return result''')
    start = source.index("    async def call_tool(\n")
    end = source.index("    async def _call_watching_connection(\n", start)
    method = source[start:end]
    method = replace_once(method, "    async def call_tool(\n", "    async def call_tool_result(\n")
    method = replace_once(method, "    ) -> str:", "    ) -> ToolResult:")
    lines = []
    for line in method.splitlines():
        stripped = line.strip()
        if stripped.startswith("return f\"") or stripped.startswith('return "') or stripped.startswith("return _connection_lost_result("):
            expression = stripped[len("return "):].replace(": {exc}", "")
            line = line[:len(line) - len(line.lstrip())] + "return ToolResult(content=" + expression + ", success=False)"
        if 'logger.exception("MCP tool %s/%s failed", server_name, tool_name)' in line:
            line = line.replace('logger.exception("MCP tool %s/%s failed", server_name, tool_name)', 'logger.warning("MCP tool %s/%s failed: %s", server_name, tool_name, type(exc).__name__)')
        lines.append(line)
    wrapper = '''    async def call_tool(self, owner, server_name, tool_name, arguments, *, timeout, on_progress=None) -> str:
        """Compatibility API for callers expecting plain text."""
        result = await self.call_tool_result(owner, server_name, tool_name, arguments, timeout=timeout, on_progress=on_progress)
        return result.content

'''
    source = source[:start] + wrapper + "\n".join(lines) + "\n\n" + source[end:]
    start = source.index("    async def _call_once(\n")
    end = source.index("    # ── connection internals", start)
    method = source[start:end]
    method = replace_once(method, "    ) -> str:", "    ) -> ToolResult:")
    method = method[:method.index("        parts: list[str] = []")] + "        return _mcp_tool_result(result)\n\n"
    source = source[:start] + method + source[end:]
    source = replace_once(source, INIT, V2_INIT)
    source = replace_once(source, DESCRIPTION, V2_DESCRIPTION)
    # These annotations describe the same rich result now returned through the unchanged watcher.
    start = source.index("    async def _call_watching_connection(\n")
    end = source.index("    @staticmethod\n    async def _call_once(", start)
    method = source[start:end].replace(") -> str:", ") -> ToolResult:").replace('asyncio.Task[str]', 'asyncio.Task[ToolResult]')
    return source[:start] + method + source[end:]


def patch_source(source):
    if MARKER in source:
        return source
    source = upgrade_v1(source) if V1_MARKER in source else patch_upstream(source)
    compile(source, "patched-mcp-manager", "exec")
    return source


if __name__ == "__main__":
    path = Path(os.environ.get("DT_MCP_MANAGER_PATH", "/app/deeptutor/services/mcp/manager.py"))
    try:
        original = path.read_text()
        patched = patch_source(original)
        if patched != original:
            path.write_text(patched)
        print("[local-patch] MCP rich results and usage guidance ready")
    except (OSError, ValueError, SyntaxError):
        print("[local-patch] WARNING: MCP result patch skipped; inspect upstream manager before upgrading")
