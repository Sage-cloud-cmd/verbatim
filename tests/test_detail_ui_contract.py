from html.parser import HTMLParser
from pathlib import Path

ROOT = Path("/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/plan_video_transcriber")
HTML = (ROOT / "static/detail.html").read_text(encoding="utf-8")
JS = (ROOT / "static/detail.js").read_text(encoding="utf-8")


class IdParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.attrs = {}

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if values.get("id"):
            self.attrs[values["id"]] = (tag, values)


def ids():
    parser = IdParser()
    parser.feed(HTML)
    return parser.attrs


def test_detail_has_persistent_status_error_and_independent_controls():
    nodes = ids()
    assert nodes["task-status"][1].get("role") == "status"
    assert nodes["page-error"][1].get("role") == "alert"
    assert "generate-summary" in nodes and "disabled" in nodes["generate-summary"][1]
    assert "generate-chapters" in nodes and "disabled" in nodes["generate-chapters"][1]
    assert "disabled" in nodes["question"][1]


def test_state_matrix_and_empty_segments_gate_all_content_actions():
    assert "function canUseContent(task)" in JS
    assert "task.status==='success'&&Array.isArray(task.segments)&&task.segments.length>0" in JS
    for selector in ("#generate-summary", "#generate-chapters", "#summary-template", "#question"):
        assert selector in JS
    assert "task.status==='failed'" in JS
    assert "任务成功但转录片段为空" in JS


def test_loading_and_failure_clear_previous_task_content():
    assert JS.count("resetTaskContent()") >= 2
    assert "state.task=null" in JS
    assert "renderMarkdown('')" in JS
    assert "renderChapters([])" in JS
    assert "renderSegments([])" in JS
    assert "showPageError(error.message)" in JS


def test_success_restores_persisted_summary_and_ordered_chapters():
    assert "renderMarkdown(task.summary_md||'')" in JS
    assert "renderChapters(task.chapters||[])" in JS
    assert ".sort((a,b)=>Number(a.start||0)-Number(b.start||0))" in JS


def test_summary_chapters_question_are_gated_and_api_errors_visible():
    assert JS.count("if(!canUseContent(state.task))") >= 2
    assert "generateContent('summary')" in JS
    assert "generateContent('chapters')" in JS
    assert "showPageError(error.message)" in JS
    assert "/questions`" in JS


def test_existing_export_contract_remains_available():
    for fmt in ('data-export="txt"', 'data-export="srt"', 'data-export="vtt"', 'data-export="md"'):
        assert fmt in HTML
    assert "downloadExport(format)" in JS
