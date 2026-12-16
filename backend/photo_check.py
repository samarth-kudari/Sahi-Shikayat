"""P3 fake-photo check stub.

P1 creates this placeholder in the initial skeleton so the pipeline imports cleanly.
P3 replaces this implementation on branch feat/dedupe without changing the signature.
"""


def check_photo(
    image_bytes: bytes,
    claimed_lat: float,
    claimed_lng: float,
    known_hashes: list[str] | None = None,
) -> dict:
    """Inspect uploaded image metadata, GPS consistency, and perceptual hash reuse.

    Returns a clearly labelled placeholder until P3 implements EXIF + imagehash checks.
    """
    _ = (image_bytes, claimed_lat, claimed_lng, known_hashes)
    return {
        "flags": [],
        "score": 100,
        "exif": {
            "_placeholder": "[PLACEHOLDER STUB] check_photo() not yet implemented by P3",
        },
        "phash": "",
        "is_placeholder": True,
    }
