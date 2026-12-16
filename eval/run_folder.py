"""Run classify() on every image in a folder and print a formatted summary table."""

from __future__ import annotations

import argparse
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Callable

# Ensure repo root is importable when invoked directly as `python eval/run_folder.py`.
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.classifier import classify  # noqa: E402

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".tiff", ".tif"}


def _truncate(text: str, width: int) -> str:
    """Shorten text to fit fixed-width table columns."""
    if len(text) <= width:
        return text
    return text[: max(1, width - 3)] + "..."


def find_images(folder: Path) -> list[Path]:
    """Return sorted image files inside a directory."""
    return sorted(
        path
        for path in folder.iterdir()
        if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
    )


def format_table(rows: list[dict[str, str]]) -> str:
    """Format classification rows into an aligned plain-text table."""
    headers = [
        ("file", "File", 22),
        ("category", "Category", 13),
        ("severity", "Sev", 3),
        ("danger", "Danger", 6),
        ("confidence", "Conf", 5),
        ("review", "Review", 6),
        ("ms", "Time(ms)", 8),
        ("reason", "Reason", 52),
    ]
    header_line = " | ".join(label.ljust(width) for _, label, width in headers)
    sep_line = "-+-".join("-" * width for _, _, width in headers)
    lines = [header_line, sep_line]
    for row in rows:
        lines.append(
            " | ".join(
                _truncate(row[key], width).ljust(width) for key, _, width in headers
            )
        )
    return "\n".join(lines)


def evaluate_folder(
    folder: Path,
    *,
    default_note: str = "",
    classifier_fn: Callable[[bytes, str], dict] = classify,
) -> tuple[str, list[dict]]:
    """Classify every image in `folder` and return (formatted_report, raw_results)."""
    images = find_images(folder)
    if not images:
        return f"No supported images found in: {folder}", []

    rows: list[dict[str, str]] = []
    results: list[dict] = []
    cat_counts: Counter[str] = Counter()
    danger_count = 0
    review_count = 0

    for image_path in images:
        sidecar = image_path.with_suffix(".txt")
        note = (
            sidecar.read_text(encoding="utf-8").strip()
            if sidecar.exists()
            else default_note
        )
        t0 = time.perf_counter()
        res = classifier_fn(image_path.read_bytes(), note)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        results.append({"file": image_path.name, **res, "elapsed_ms": elapsed_ms})
        cat_counts[res["category"]] += 1
        if res["danger"]:
            danger_count += 1
        if res.get("needs_review"):
            review_count += 1

        rows.append(
            {
                "file": image_path.name,
                "category": str(res["category"]),
                "severity": str(res["severity"]),
                "danger": "YES" if res["danger"] else "no",
                "confidence": f"{res['confidence']:.2f}",
                "review": "YES" if res.get("needs_review") else "no",
                "ms": f"{elapsed_ms:.0f}",
                "reason": str(res["reason"]),
            }
        )

    table = format_table(rows)
    counts_str = ", ".join(f"{cat}={cnt}" for cat, cnt in sorted(cat_counts.items()))
    summary = (
        f"\nProcessed {len(results)} image(s) | danger={danger_count} | "
        f"needs_review={review_count}\nCategories: {counts_str}"
    )
    return f"{table}\n{summary}", results


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(
        description="Run civic issue classifier on every image in a folder."
    )
    parser.add_argument(
        "folder",
        type=Path,
        help="Directory containing test images (optional <image>.txt sidecar supplies note_en).",
    )
    parser.add_argument(
        "--note",
        default="",
        help="Fallback English citizen note used when no .txt sidecar exists.",
    )
    args = parser.parse_args(argv)

    if not args.folder.exists() or not args.folder.is_dir():
        print(f"Error: folder does not exist: {args.folder}", file=sys.stderr)
        return 1

    report, _ = evaluate_folder(args.folder, default_note=args.note)
    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
