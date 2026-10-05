# DeepTutor MCP Learning Tools Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this approved plan in the current session. Steps use checkbox syntax.

**Goal:** Deliver the approved nine-tool MCP integration, reliable reading and retrieval, and complete DeepTutor result handling.

**Architecture:** Extend the existing contract and Library methods without a second task engine or search index. Keep owner scoping before filtering and paging. Preserve the MCP text rendering and expose machine-readable metadata; install an idempotent DeepTutor startup patch.

**Tech Stack:** Bun, TypeScript, Zod, SQLite/Drizzle, MCP SDK; Python in the existing DeepTutor container.

**Spec:** HANDOFF.md, DeepTutor MCP capability proposal approved by the user on 2026-10-03.

## Global Constraints

- Existing six tools remain callable with their old legal arguments; three additions are get_video_context, retry_transcription, generate_video_notes.
- Every query is scoped to userId. Foreign and missing ids both return not_found.
- No .env reads, secrets in outputs, production-data test writes, or new dependencies.
- Source and notes revision metadata must not imply that AI notes are primary evidence.
- Tests use temporary directories and memory databases; new assertions receive mutation checks.

## Review Focus

- Cursor reused with another filter, owner, query, or order must be rejected.
- Rerecorded transcript between pages must fail clearly rather than mix revisions.
- Past-end and gap reads must not return an earlier nonoverlapping paragraph.
- Many title matches must not starve transcript evidence; truncated context must be marked.
- Recovery requests repeated while processing must not enqueue duplicate jobs or overwrite user edits silently.

### Task 1: Library filtering and scoped paged search

**Files:** packages/contract/src/library.ts, packages/core/src/ports/library.ts, packages/core/src/domain/catalog.ts, packages/db/src/search.ts, apps/api/src/library/{library,summaries}.ts, apps/api/src/library/learning.test.ts.
**Interfaces:** Extend Library list queries with platform, transcriptState, dates, dateField and recent_transcript sort. Add optional videoId/cursor to SearchQuery and optional paging metadata to SearchResult. Add transcript date/revision to existing responses compatibly.
- [x] Write and run failing memory-DB tests for completion ordering, owner isolation, bound cursors, scoped search and result pagination.
- [x] Implement filters before paging, completion metadata and parameter-bound search cursors; retain the existing catalog status calculation.
- [x] Run library tests and mutation checks.

### Task 2: Nine MCP tools and reliable reading

**Files:** packages/contract/src/mcp.ts, apps/api/src/mcp/{tools,server,text,transcript-page}.ts, apps/api/src/mcp/learning.test.ts.
**Interfaces:** Add optional list/search fields; expose total/continuation, source/revision and read coverage. Add get_video_context with a bounded notes preview and parsed chapter ranges. Add write tools reusing Library.retry and regenerateNotes.
- [x] Write and run failing real-Library MCP tests for filtering, contextual search, context metadata, reading boundaries/revisions, and recovery behavior.
- [x] Implement handlers and text/structured output, explicitly fail on broken internal pagination, and retain annotations.
- [x] Run MCP tests and mutation checks.

### Task 3: DeepTutor result and instruction handling

**Files:** deploy/deeptutor/{mcp-results.py,test_mcp_results.py,README.md}; server startup patch registration.
**Interfaces:** Preserve the manager's public string-returning call_tool by adding a rich-result variant for MCPToolAdapter. Map isError to ToolResult.success, preserve structuredContent in metadata, and expose continuation/source data once to the model. Consume initialize instructions as tool usage guidance. Preserve transport retry, cancellation and progress.
- [x] Run behavioral regressions against original container source and observe failures.
- [x] Apply an idempotent source-checked patch to a candidate; run regressions, existing MCP tests and mutation checks.

### Task 4: Integration and review
- [x] Run bun run check; correct any compatible-client type impacts.
- [x] Obtain an independent review of the complete change; fix material findings with regression tests.

### Task 5: Deployment and real dialogue
- [x] Deploy a new complete release with rollback retained; install the persistent DeepTutor patch and restart services.
- [x] Probe the actual nine-tool endpoint without exposing credentials; verify auth, ready-video filtering, scoped search, context, transcript pages and revision mismatch.
- [x] Verify a real DeepTutor Chrome conversation uses the new tools and quotes timestamped original evidence.
- [x] Update HANDOFF.md with verified outcomes and remaining limits; remove disposable artifacts.

## Execution Record

- User explicitly authorized implementation of the written proposal, including this round's cross-lane contract/port changes. Execute natively in this conversation.
- Branch: codex/mcp-learning-tools; retain existing cursor fix changes.
- Listing reuses existing owner-scoped status calculation before pagination rather than introducing duplicate SQL job-state rules. Search filters are performed in SQL before LIMIT.
- Local commits/push/merge remain separate from deployment; a complete copy of the current production release can receive the verified source changes as in the preceding fix.

- Tasks 1–4 verified: bun run check 562/562; new TS assertions 18 mutation cases caught, Python 8/8 behavioral tests and 8 mutation cases caught. Original Python source failed 6/8 cases. Independent reviewer found cursor length and search revision race; regressions were observed RED then GREEN and full suite passed.
- Review fix: parameter scopes are fixed SHA-256 digests; Cursor permits 1024 characters for the maximum legal Unicode id. SQL search captures the saved revision and rejects changes before context retrieval. Legacy cursors require an owned anchor.
- Review coverage limits: search pagination observes the current library rather than a locked multi-request snapshot. The internal 100-page guard remains and reports a failure instead of pretending the read ended.
- Production release: /opt/verbatim/releases/e6f4313-mcp-learning-20261003; API health and MCP server version 0.2.0. API and worker active; DeepTutor running. Existing extension bundle retained; no dependency or database migration changes. Previous cursor release retained for rollback.
- Installed /opt/deeptutor/patches/mcp-results.py in existing startup script after the Responses patch; retained original manager/startup/readme in rollback-learning-mcp-20261003. Eight tests pass against installed manager; repeat patch run is byte-identical.
- Live endpoint: unauthenticated 401, nine tools, initialization instructions; ready Bilibili total 1, context ASR revision 3 and three actual chapters with bounded note preview. Scoped search has original speaker and source links. Five transcript pages at max_chars=1000 exactly equal a full read with no duplicates; past-end is empty, revision mismatch and invalid cursor map to unsuccessful DeepTutor ToolResult.
- Real Test workspace dialogue Verbatim MCP读取能力验收: four reading tools used; page 2 from_seconds=55.21, expected_revision=3, max_chars=1000. Timestamped quote and role distinction verified. Live review exposed search text omitting its actual end boundary; a RED/GREEN regression and an additional mutation check cover the fix. Follow-up actual search reports 106.31–137.87 seconds, revision 3, untruncated. Screenshots in the current Codex visualization folder.
- Live inventory only has one video and the chosen search has one hit; multi-item cursor and owner isolation are tested in memory rather than asserted as production evidence. Write-tool recovery, reuse, concurrency and missing-provider behavior tested in isolation; no production video retried or notes overwritten.
- Disposable local, host and container test artifacts removed; source changes verified against the deployed release with a 25-file SHA-256 manifest. Test evidence and real-dialogue screenshots retained in the current Codex visualization folder.
