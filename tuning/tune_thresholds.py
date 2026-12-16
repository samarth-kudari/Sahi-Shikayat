"""Threshold tuning script for P3 deduplication.

Sweeps distance and MiniLM semantic similarity thresholds on tuning/labeled_pairs.json
and prints a Markdown table of Precision, Recall, and False-Merge Rate.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

from backend.dedupe import DANGER_CATEGORIES, _compute_text_similarities

DEFAULT_PAIRS_PATH = Path(__file__).with_name("labeled_pairs.json")
DISTANCE_GRID_M = (20.0, 30.0, 40.0, 50.0, 75.0)
SIMILARITY_GRID = (0.65, 0.72, 0.78, 0.85)


def load_labeled_pairs(path: Path = DEFAULT_PAIRS_PATH) -> list[dict[str, Any]]:
    """Load labeled (same_issue / different_issue) evaluation pairs from JSON."""
    return json.loads(path.read_text(encoding="utf-8"))


def attach_similarities(
    pairs: list[dict[str, Any]],
    similarity_fn: Callable[[str, str], float] | None = None,
) -> list[dict[str, Any]]:
    """Compute pairwise semantic similarity once per pair to avoid repeated model calls."""
    enriched: list[dict[str, Any]] = []
    for pair in pairs:
        if "similarity" in pair:
            sim = float(pair["similarity"])
        elif similarity_fn is not None:
            sim = float(similarity_fn(pair["note_a"], pair["note_b"]))
        else:
            sim = _compute_text_similarities(pair["note_a"], [pair["note_b"]])[0]
        enriched.append({**pair, "similarity": sim})
    return enriched


def evaluate_threshold(
    pairs_with_sim: list[dict[str, Any]],
    *,
    max_distance_m: float,
    min_similarity: float,
    danger_max_distance_m: float = 20.0,
) -> dict[str, Any]:
    """Evaluate merge predictions at a single (distance, similarity) threshold pair."""
    tp = fp = tn = fn = 0
    for pair in pairs_with_sim:
        same_cat = pair["category_a"] == pair["category_b"]
        is_danger = bool(pair.get("danger")) or (pair["category_a"] in DANGER_CATEGORIES)
        allowed_dist = min(max_distance_m, danger_max_distance_m) if is_danger else max_distance_m
        predicted_merge = (
            same_cat
            and float(pair["distance_m"]) <= allowed_dist
            and float(pair["similarity"]) >= min_similarity
        )
        truth = bool(pair["same_issue"])

        if predicted_merge and truth:
            tp += 1
        elif predicted_merge and not truth:
            fp += 1
        elif not predicted_merge and not truth:
            tn += 1
        else:
            fn += 1

    precision = tp / (tp + fp) if (tp + fp) > 0 else 1.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    false_merge_rate = fp / (fp + tn) if (fp + tn) > 0 else 0.0

    return {
        "max_distance_m": max_distance_m,
        "min_similarity": min_similarity,
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "precision": precision,
        "recall": recall,
        "false_merge_rate": false_merge_rate,
    }


def run_sweep(
    pairs_with_sim: list[dict[str, Any]],
    distances: tuple[float, ...] = DISTANCE_GRID_M,
    similarities: tuple[float, ...] = SIMILARITY_GRID,
) -> list[dict[str, Any]]:
    """Run grid search across all distance and similarity threshold combinations."""
    results = []
    for dist in distances:
        for sim in similarities:
            results.append(
                evaluate_threshold(
                    pairs_with_sim,
                    max_distance_m=dist,
                    min_similarity=sim,
                )
            )
    return results


def format_markdown_table(rows: list[dict[str, Any]]) -> str:
    """Render sweep results as a clean Markdown table."""
    lines = [
        "| Distance (m) | Similarity | TP | FP | TN | FN | Precision | Recall | False-Merge Rate |",
        "|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in rows:
        lines.append(
            f"| {int(r['max_distance_m'])} | {r['min_similarity']:.2f} | "
            f"{r['tp']} | {r['fp']} | {r['tn']} | {r['fn']} | "
            f"{r['precision']:.2%} | {r['recall']:.2%} | {r['false_merge_rate']:.2%} |"
        )
    return "\n".join(lines)


def main() -> None:
    pairs = load_labeled_pairs()
    enriched = attach_similarities(pairs)
    rows = run_sweep(enriched)
    print(f"Evaluated {len(enriched)} labeled pairs:\n")
    print(format_markdown_table(rows))


if __name__ == "__main__":
    main()
