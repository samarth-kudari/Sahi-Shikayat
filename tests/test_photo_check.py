"""Deterministic pytest suite for P3 fake-photo defence (backend/photo_check.py)."""

from __future__ import annotations

import io
from datetime import datetime, timedelta
from pathlib import Path

from PIL import Image, ImageDraw
from PIL.TiffImagePlugin import IFDRational

from backend.photo_check import PHASH_MAX_DISTANCE, check_photo, verify_proof_of_fix

BENGALURU_LAT = 12.9716
BENGALURU_LNG = 77.5946


def _to_dms_rational(decimal_deg: float) -> tuple[IFDRational, IFDRational, IFDRational]:
    """Convert decimal degrees into EXIF Rational DMS values (deg, min, sec)."""
    abs_val = abs(decimal_deg)
    deg = int(abs_val)
    rem_min = (abs_val - deg) * 60.0
    minutes = int(rem_min)
    sec = round((rem_min - minutes) * 60.0 * 10000)
    return (IFDRational(deg, 1), IFDRational(minutes, 1), IFDRational(sec, 10000))


def _make_sample_jpeg(
    *,
    pattern: str = "road",
    include_exif: bool = True,
    lat: float | None = BENGALURU_LAT,
    lng: float | None = BENGALURU_LNG,
    captured_at: datetime | None = None,
    software: str = "Pixel Camera",
    size: tuple[int, int] = (240, 180),
) -> bytes:
    """Create a small textured sample JPEG image in memory with optional EXIF tags."""
    img = Image.new("RGB", size, (210, 215, 220))
    draw = ImageDraw.Draw(img)

    if pattern == "road":
        # Distinct high-contrast geometry so pHash produces a non-trivial fingerprint.
        draw.rectangle([0, 90, size[0], size[1]], fill=(65, 70, 78))
        draw.ellipse([75, 110, 165, 160], fill=(35, 25, 20), outline=(230, 180, 40), width=4)
        draw.line([(0, 90), (size[0], 90)], fill=(245, 245, 245), width=3)
    elif pattern == "garbage":
        draw.rectangle([0, 0, size[0], size[1]], fill=(180, 200, 175))
        draw.polygon([(20, 160), (90, 50), (190, 160)], fill=(45, 110, 55))
        draw.rectangle([130, 30, 220, 95], fill=(185, 55, 45))

    buf = io.BytesIO()
    if not include_exif:
        img.save(buf, format="JPEG", quality=85)
        return buf.getvalue()

    ts = (captured_at or datetime.now()).strftime("%Y:%m:%d %H:%M:%S")
    exif = Image.Exif()
    exif[0x010F] = "Google"  # Make
    exif[0x0110] = "Pixel 8"  # Model
    if software:
        exif[0x0131] = software  # Software
    exif[0x0132] = ts  # DateTime

    exif_ifd = exif.get_ifd(0x8769)
    exif_ifd[0x9003] = ts  # DateTimeOriginal

    if lat is not None and lng is not None:
        gps_ifd = exif.get_ifd(0x8825)
        gps_ifd[1] = "N" if lat >= 0 else "S"
        gps_ifd[2] = _to_dms_rational(lat)
        gps_ifd[3] = "E" if lng >= 0 else "W"
        gps_ifd[4] = _to_dms_rational(lng)

    img.save(buf, format="JPEG", quality=85, exif=exif.tobytes())
    return buf.getvalue()


def test_clean_recent_photo_scores_100_with_no_flags():
    img_bytes = _make_sample_jpeg(
        captured_at=datetime.now() - timedelta(minutes=20),
        lat=BENGALURU_LAT + 0.0005,  # ~55 m away, within 200 m threshold
        lng=BENGALURU_LNG,
        software="Pixel Camera",
    )

    result = check_photo(img_bytes, BENGALURU_LAT, BENGALURU_LNG, known_hashes=[])

    assert result["flags"] == []
    assert result["score"] == 100
    assert len(result["phash"]) == 16
    assert result["exif"]["camera"] == "Google Pixel 8"
    assert result["exif"]["software"] == "Pixel Camera"
    assert result["exif"]["gps"] is not None
    assert result["exif"]["gps_distance_m"] < 200.0


def test_missing_exif_is_soft_signal_only():
    img_bytes = _make_sample_jpeg(include_exif=False)

    result = check_photo(img_bytes, BENGALURU_LAT, BENGALURU_LNG, known_hashes=[])

    codes = [f["code"] for f in result["flags"]]
    assert codes == ["NO_EXIF"]
    assert "no EXIF" in result["flags"][0]["reason"]
    assert 70 <= result["score"] < 100
    assert result["exif"] == {}
    assert len(result["phash"]) == 16


def test_photo_reused_flagged_within_hamming_distance_8():
    original_bytes = _make_sample_jpeg(pattern="road", include_exif=True)
    first_res = check_photo(original_bytes, BENGALURU_LAT, BENGALURU_LNG, known_hashes=[])
    known = [first_res["phash"]]

    # Exact duplicate should match (distance 0).
    exact_res = check_photo(original_bytes, BENGALURU_LAT, BENGALURU_LNG, known_hashes=known)
    assert "PHOTO_REUSED" in [f["code"] for f in exact_res["flags"]]

    # Resized & re-compressed copy of the same photo (like a WhatsApp forward) should match within <= 8.
    with Image.open(io.BytesIO(original_bytes)) as img:
        resized = img.resize((160, 120))
        buf = io.BytesIO()
        resized.save(buf, format="JPEG", quality=60)
        recompressed_bytes = buf.getvalue()

    reused_res = check_photo(recompressed_bytes, BENGALURU_LAT, BENGALURU_LNG, known_hashes=known)
    reused_codes = [f["code"] for f in reused_res["flags"]]
    assert "PHOTO_REUSED" in reused_codes
    assert f"<= {PHASH_MAX_DISTANCE}" in reused_res["flags"][0]["reason"]
    assert reused_res["score"] <= 50

    # A visually distinct issue photo must not be flagged as reused.
    other_bytes = _make_sample_jpeg(pattern="garbage", include_exif=True)
    unique_res = check_photo(other_bytes, BENGALURU_LAT, BENGALURU_LNG, known_hashes=known)
    assert "PHOTO_REUSED" not in [f["code"] for f in unique_res["flags"]]


def test_gps_mismatch_flagged_above_200m_and_supports_south_west():
    # ~1.1 km north of claimed coordinates -> should trigger GPS_MISMATCH.
    far_bytes = _make_sample_jpeg(lat=BENGALURU_LAT + 0.01, lng=BENGALURU_LNG)
    far_res = check_photo(far_bytes, BENGALURU_LAT, BENGALURU_LNG)
    assert [f["code"] for f in far_res["flags"]] == ["GPS_MISMATCH"]
    assert "200 m" in far_res["flags"][0]["reason"]

    # Southern/Western hemisphere matching coordinates within 50 m -> no mismatch.
    sw_bytes = _make_sample_jpeg(lat=-33.8688, lng=-70.6693)
    sw_res = check_photo(sw_bytes, -33.8689, -70.6693)
    assert sw_res["flags"] == []
    assert sw_res["exif"]["gps"]["lat"] < 0
    assert sw_res["exif"]["gps"]["lng"] < 0


def test_old_photo_flagged_beyond_24_hours():
    old_bytes = _make_sample_jpeg(captured_at=datetime.now() - timedelta(hours=36))
    result = check_photo(old_bytes, BENGALURU_LAT, BENGALURU_LNG)

    assert [f["code"] for f in result["flags"]] == ["OLD_PHOTO"]
    assert "older than 24 hours" in result["flags"][0]["reason"]
    assert result["score"] == 80


def test_edited_software_flagged():
    edited_bytes = _make_sample_jpeg(software="Adobe Photoshop 2025 (Macintosh)")
    result = check_photo(edited_bytes, BENGALURU_LAT, BENGALURU_LNG)

    assert [f["code"] for f in result["flags"]] == ["EDITED_SOFTWARE"]
    assert "Adobe Photoshop" in result["flags"][0]["reason"]
    assert result["score"] == 80


def test_invalid_or_empty_bytes_handled_gracefully():
    empty_res = check_photo(b"", BENGALURU_LAT, BENGALURU_LNG)
    assert empty_res["score"] == 0
    assert empty_res["phash"] == ""
    assert empty_res["flags"][0]["code"] == "NO_EXIF"

    bad_res = check_photo(b"not-an-image", BENGALURU_LAT, BENGALURU_LNG)
    assert bad_res["score"] == 0
    assert bad_res["phash"] == ""
    assert bad_res["flags"][0]["code"] == "NO_EXIF"


def test_seed_sample_images_exist_and_are_under_300kb():
    seed_dir = Path("seed")
    sample_files = sorted(seed_dir.glob("*.jpg"))
    assert len(sample_files) >= 2
    for path in sample_files:
        assert path.stat().st_size < 300 * 1024
        res = check_photo(path.read_bytes(), BENGALURU_LAT, BENGALURU_LNG)
        assert len(res["phash"]) == 16
        assert 0 <= res["score"] <= 100


def test_proof_of_fix_accepts_within_30m_and_visual_match():
    before_bytes = _make_sample_jpeg(pattern="road", lat=BENGALURU_LAT, lng=BENGALURU_LNG)
    after_bytes = _make_sample_jpeg(
        pattern="road",
        lat=BENGALURU_LAT + 0.00015,  # ~16.7 m north (< 30 m)
        lng=BENGALURU_LNG,
    )

    def confirm_same_location(_before: bytes, _after: bytes, _prompt: str) -> dict:
        return {"same_location": True, "reason": "Same bus stop curb now patched."}

    res = verify_proof_of_fix(
        after_bytes,
        BENGALURU_LAT,
        BENGALURU_LNG,
        before_bytes,
        judge_fn=confirm_same_location,
    )
    assert res["accepted"] is True
    assert res["status"] == "accepted"
    assert res["visual_match"] is True
    assert res["distance_m"] < 30.0


def test_proof_of_fix_routes_to_needs_review_when_far_or_mismatch_or_no_gps():
    before_bytes = _make_sample_jpeg(pattern="road", lat=BENGALURU_LAT, lng=BENGALURU_LNG)

    # 1. Beyond 30 m -> needs_review without accepting closure
    far_after = _make_sample_jpeg(
        pattern="road",
        lat=BENGALURU_LAT + 0.0005,  # ~55 m (> 30 m)
        lng=BENGALURU_LNG,
    )
    far_res = verify_proof_of_fix(
        far_after,
        BENGALURU_LAT,
        BENGALURU_LNG,
        before_bytes,
        judge_fn=lambda *_args: {"same_location": True, "reason": "Same road"},
    )
    assert far_res["accepted"] is False
    assert far_res["status"] == "needs_review"
    assert far_res["distance_m"] > 30.0

    # 2. Within 30 m, but visual judge says different street -> needs_review
    near_after = _make_sample_jpeg(pattern="garbage", lat=BENGALURU_LAT, lng=BENGALURU_LNG)
    mismatch_res = verify_proof_of_fix(
        near_after,
        BENGALURU_LAT,
        BENGALURU_LNG,
        before_bytes,
        judge_fn=lambda *_args: {"same_location": False, "reason": "Different street corner."},
    )
    assert mismatch_res["accepted"] is False
    assert mismatch_res["status"] == "needs_review"
    assert mismatch_res["visual_match"] is False

    # 3. Missing EXIF GPS -> needs_review
    no_exif_after = _make_sample_jpeg(include_exif=False)
    no_gps_res = verify_proof_of_fix(
        no_exif_after,
        BENGALURU_LAT,
        BENGALURU_LNG,
        before_bytes,
        judge_fn=lambda *_args: {"same_location": True, "reason": "Same"},
    )
    assert no_gps_res["accepted"] is False
    assert no_gps_res["status"] == "needs_review"
