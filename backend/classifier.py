"""P2 AI classification stub.

P1 creates this placeholder in the initial skeleton so the pipeline imports cleanly.
P2 replaces this implementation on branch feat/ai without changing the signature.
"""


def classify(image_bytes: bytes, note_en: str) -> dict:
    """Classify a civic complaint image and English note.

    Returns a clearly labelled placeholder until P2 wires Gemini classification.
    """
    _ = (image_bytes, note_en)  # Unused in stub; kept for exact SPEC.md signature.
    return {
        "category": "unclear",
        "severity": 1,
        "danger": False,
        "confidence": 0.0,
        "reason": "[PLACEHOLDER STUB] classify() not yet implemented by P2",
        "is_placeholder": True,
    }
