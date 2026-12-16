"""P3 deduplication stub.

P1 creates this placeholder in the initial skeleton so the pipeline imports cleanly.
P3 replaces this implementation on branch feat/dedupe without changing the signature.
"""


def find_duplicate(new_report: dict, open_tickets: list[dict]) -> dict:
    """Determine whether new_report duplicates an existing open ticket.

    Returns a clearly labelled placeholder until P3 implements spatial + semantic matching.
    """
    _ = (new_report, open_tickets)  # Unused in stub; kept for exact SPEC.md signature.
    return {
        "decision": "new",
        "ticket_id": None,
        "distance_m": None,
        "similarity": 0.0,
        "reasons": ["[PLACEHOLDER STUB] find_duplicate() not yet implemented by P3"],
        "is_placeholder": True,
    }
