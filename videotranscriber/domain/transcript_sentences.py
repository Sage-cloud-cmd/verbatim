"""Sentence boundaries shared by local and cloud word alignment."""

_SENTENCE_PUNCT = "，。！？；,.!?;"


def _sentence_boundary(text: str, next_text: str) -> bool:
    punctuation = {p for p in _SENTENCE_PUNCT if p in text}
    first = next_text.lstrip()[:1]
    if punctuation == {"."} and first and ("a" <= first <= "z" or "0" <= first <= "9"):
        return False
    return bool(punctuation)
