"""Evaluate classify() on a folder labelled via labels.csv and emit a Markdown report."""

from __future__ import annotations

import argparse
import csv
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable

# Ensure repo root is importable when invoked directly as `python eval/eval_labelled.py`.
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.classifier import (  # noqa: E402
    DANGER_CATEGORIES,
    VALID_CATEGORIES,
    classify,
)

_IMAGE_COL_CANDIDATES = ("filename", "file", "image", "image_path", "path")
_CATEGORY_COL_CANDIDATES = ("category", "label", "true_category", "ground_truth")
_NOTE_COL_CANDIDATES = ("note_en", "note", "text")
_DANGER_COL_CANDIDATES = ("danger", "is_danger")


def _pick_column(fieldnames: list[str], candidates: tuple[str, ...]) -> str | None:
    """Find the first matching CSV header name case-insensitively."""
    lower_map = {name.strip().lower(): name for name in fieldnames if name}
    for cand in candidates:
        if cand in lower_map:
            return lower_map[cand]
    return None


def _parse_optional_bool(raw: str | None) -> bool | None:
    """Parse CSV danger flag strings; return None when empty."""
    if raw is None or not raw.strip():
        return None
    val = raw.strip().lower()
    if val in ("true", "1", "yes", "y"):
        return True
    if val in ("false", "0", "no", "n"):
        return False
    raise ValueError(f"Unrecognized boolean value in labels CSV: {raw!r}")


def load_labelled_rows(folder: Path, labels_path: Path) -> list[dict[str, Any]]:
    """Load labelled image rows from `labels.csv` inside `folder`."""
    if not labels_path.exists():
        raise FileNotFoundError(f"Labels CSV not found: {labels_path}")

    with labels_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError(f"Labels CSV has no header row: {labels_path}")

        img_col = _pick_column(reader.fieldnames, _IMAGE_COL_CANDIDATES)
        cat_col = _pick_column(reader.fieldnames, _CATEGORY_COL_CANDIDATES)
        note_col = _pick_column(reader.fieldnames, _NOTE_COL_CANDIDATES)
        danger_col = _pick_column(reader.fieldnames, _DANGER_COL_CANDIDATES)

        if not img_col or not cat_col:
            raise ValueError(
                f"CSV must contain image ({_IMAGE_COL_CANDIDATES}) and "
                f"category ({_CATEGORY_COL_CANDIDATES}) columns; got {reader.fieldnames}"
            )

        rows: list[dict[str, Any]] = []
        for idx, raw_row in enumerate(reader, start=2):
            rel_path = (raw_row.get(img_col) or "").strip()
            true_cat = (raw_row.get(cat_col) or "").strip().lower()
            if not rel_path and not true_cat:
                continue  # Ignore trailing blank CSV lines.
            if true_cat not in VALID_CATEGORIES:
                raise ValueError(
                    f"Invalid category {true_cat!r} on row {idx} of {labels_path}. "
                    f"Expected one of {VALID_CATEGORIES}."
                )

            img_path = Path(rel_path)
            if not img_path.is_absolute():
                candidate = folder / img_path
                img_path = candidate if candidate.exists() else labels_path.parent / img_path
            if not img_path.exists() or not img_path.is_file():
                raise FileNotFoundError(
                    f"Image referenced on row {idx} not found: {rel_path!r}"
                )

            note_text = (raw_row.get(note_col) or "").strip() if note_col else ""
            if not note_text:
                sidecar = img_path.with_suffix(".txt")
                if sidecar.exists():
                    note_text = sidecar.read_text(encoding="utf-8").strip()

            explicit_danger = (
                _parse_optional_bool(raw_row.get(danger_col)) if danger_col else None
            )
            true_danger = (
                explicit_danger
                if explicit_danger is not None
                else (true_cat in DANGER_CATEGORIES)
            )

            rows.append(
                {
                    "file": rel_path,
                    "path": img_path,
                    "true_category": true_cat,
                    "true_danger": true_danger,
                    "note": note_text,
                }
            )

    if not rows:
        raise ValueError(f"No labelled samples found in {labels_path}")
    return rows


def _fmt_ratio(num: int, den: int) -> str:
    """Format a precision/recall fraction cleanly with percentage and raw counts."""
    if den == 0:
        return "N/A (0/0)"
    return f"{(num / den) * 100:.1f}% ({num}/{den})"


def compute_metrics(
    records: list[dict[str, Any]],
    *,
    include_all_categories: bool = False,
) -> dict[str, Any]:
    """Compute per-category precision/recall, overall accuracy, danger recall, and confusions."""
    total = len(records)
    correct = sum(1 for r in records if r["true_category"] == r["pred_category"])

    tp: Counter[str] = Counter()
    fp: Counter[str] = Counter()
    fn: Counter[str] = Counter()
    confusions: Counter[tuple[str, str]] = Counter()
    confusion_examples: dict[tuple[str, str], list[str]] = defaultdict(list)

    danger_actual = 0
    danger_flagged_tp = 0
    danger_cat_actual = 0
    danger_cat_tp = 0

    for rec in records:
        yt = rec["true_category"]
        yp = rec["pred_category"]
        if yt == yp:
            tp[yt] += 1
        else:
            fp[yp] += 1
            fn[yt] += 1
            confusions[(yt, yp)] += 1
            if len(confusion_examples[(yt, yp)]) < 3:
                confusion_examples[(yt, yp)].append(rec["file"])

        if rec["true_danger"]:
            danger_actual += 1
            if rec["pred_danger"]:
                danger_flagged_tp += 1

        if yt in DANGER_CATEGORIES:
            danger_cat_actual += 1
            if yp in DANGER_CATEGORIES:
                danger_cat_tp += 1

    categories_to_show = list(VALID_CATEGORIES) if include_all_categories else [
        cat
        for cat in VALID_CATEGORIES
        if (tp[cat] + fp[cat] + fn[cat]) > 0
    ]

    per_category = []
    for cat in categories_to_show:
        c_tp = tp[cat]
        c_fp = fp[cat]
        c_fn = fn[cat]
        support = c_tp + c_fn
        predicted = c_tp + c_fp
        per_category.append(
            {
                "category": cat,
                "tp": c_tp,
                "predicted": predicted,
                "support": support,
                "precision": (c_tp / predicted) if predicted else None,
                "recall": (c_tp / support) if support else None,
            }
        )

    top_mistakes = [
        {
            "true_category": yt,
            "pred_category": yp,
            "count": cnt,
            "examples": confusion_examples[(yt, yp)],
        }
        for (yt, yp), cnt in confusions.most_common(5)
    ]

    return {
        "total": total,
        "correct": correct,
        "accuracy": (correct / total) if total else 0.0,
        "per_category": per_category,
        "danger_actual": danger_actual,
        "danger_flagged_tp": danger_flagged_tp,
        "danger_recall": (danger_flagged_tp / danger_actual) if danger_actual else None,
        "danger_cat_actual": danger_cat_actual,
        "danger_cat_tp": danger_cat_tp,
        "danger_cat_recall": (
            (danger_cat_tp / danger_cat_actual) if danger_cat_actual else None
        ),
        "review_count": sum(1 for r in records if r.get("needs_review")),
        "top_mistakes": top_mistakes,
    }


def format_markdown_report(metrics: dict[str, Any]) -> str:
    """Render evaluation metrics as a README-ready Markdown table + summary lines."""
    lines = [
        "| Category | Precision | Recall | Support |",
        "| --- | ---: | ---: | ---: |",
    ]
    for row in metrics["per_category"]:
        prec = _fmt_ratio(row["tp"], row["predicted"])
        rec = _fmt_ratio(row["tp"], row["support"])
        lines.append(
            f"| `{row['category']}` | {prec} | {rec} | {row['support']} |"
        )

    lines.append("")
    lines.append(
        f"**Overall Accuracy:** {_fmt_ratio(metrics['correct'], metrics['total'])}"
    )
    danger_flag_str = _fmt_ratio(
        metrics["danger_flagged_tp"], metrics["danger_actual"]
    )
    danger_cat_str = _fmt_ratio(
        metrics["danger_cat_tp"], metrics["danger_cat_actual"]
    )
    lines.append(
        f"**Danger-Class Recall:** {danger_flag_str} (`danger=True`) | "
        f"Exact `open_manhole`/`live_wire` recall: {danger_cat_str}"
    )
    lines.append(
        f"**Flagged for Review (`needs_review=True`):** "
        f"{metrics['review_count']}/{metrics['total']}"
    )

    if metrics["top_mistakes"]:
        lines.append("")
        lines.append("### Top Misclassifications Observed")
        for idx, item in enumerate(metrics["top_mistakes"], start=1):
            sample_list = ", ".join(f"`{name}`" for name in item["examples"])
            lines.append(
                f"{idx}. `{item['true_category']}` -> `{item['pred_category']}` "
                f"({item['count']}x; e.g. {sample_list})"
            )

    return "\n".join(lines)


def evaluate_labelled_folder(
    folder: Path,
    *,
    labels_path: Path | None = None,
    include_all_categories: bool = False,
    use_cache: bool = True,
    classifier_fn: Callable[..., dict[str, Any]] = classify,
) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
    """Run `classify()` over `labels.csv` rows and return (markdown, metrics, records)."""
    csv_path = labels_path or (folder / "labels.csv")
    samples = load_labelled_rows(folder, csv_path)

    records: list[dict[str, Any]] = []
    for sample in samples:
        image_bytes = sample["path"].read_bytes()
        t0 = time.perf_counter()
        try:
            pred = classifier_fn(image_bytes, sample["note"], use_cache=use_cache)
        except TypeError:
            # Support 2-arg SPEC.md mocks/callables that do not accept use_cache.
            pred = classifier_fn(image_bytes, sample["note"])
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        records.append(
            {
                "file": sample["file"],
                "true_category": sample["true_category"],
                "true_danger": sample["true_danger"],
                "pred_category": str(pred.get("category", "unclear")).lower(),
                "pred_danger": bool(pred.get("danger", False)),
                "confidence": float(pred.get("confidence", 0.0)),
                "needs_review": bool(pred.get("needs_review", False)),
                "reason": str(pred.get("reason", "")),
                "elapsed_ms": elapsed_ms,
            }
        )

    metrics = compute_metrics(records, include_all_categories=include_all_categories)
    markdown = format_markdown_report(metrics)
    return markdown, metrics, records


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(
        description="Evaluate classify() against a labelled folder (labels.csv) and print a Markdown table."
    )
    parser.add_argument(
        "folder",
        type=Path,
        help="Directory containing labelled images and labels.csv.",
    )
    parser.add_argument(
        "--labels",
        type=Path,
        default=None,
        help="Optional path to labels CSV (defaults to <folder>/labels.csv).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Optional Markdown file path to write the generated table.",
    )
    parser.add_argument(
        "--all-categories",
        action="store_true",
        help="Include all 9 contract categories even when support and predictions are 0.",
    )
    parser.add_argument(
        "--no-cache",
        action="store_true",
        help="Disable SHA-256 image caching during evaluation.",
    )
    args = parser.parse_args(argv)

    if not args.folder.exists() or not args.folder.is_dir():
        print(f"Error: folder does not exist: {args.folder}", file=sys.stderr)
        return 1

    try:
        markdown, _, _ = evaluate_labelled_folder(
            args.folder,
            labels_path=args.labels,
            include_all_categories=args.all_categories,
            use_cache=not args.no_cache,
        )
    except (FileNotFoundError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    print(markdown)
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(markdown + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
