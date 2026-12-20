# Specialist evaluations

`specialists.json` contains public development cases: ambiguous API requirements, a clear spec, and a UI fixture with broken keyboard activation and persistence. Their labels are deliberately visible; do not use them as held-out evidence.

For each case run both the specialist method and a generalist with the same inputs, tools and budgets, in independent fresh contexts. Repeat at least three trials per condition, ideally more, and record actual CLI/model/prompt/tool versions. Keep evaluation labels out of agent packets. A human maps verified consequential findings to criterion IDs; the grader checks labels, not report truth. Preserve separately authored private cases for held-out evaluation.

Save a trials JSON array with these fields:

```json
[
  {
    "caseId": "ambiguous-spec",
    "condition": "specialist",
    "trial": 1,
    "findings": ["response", "recovery"],
    "status": "fail",
    "versions": { "cli": "actual version", "model": "actual model or explicitly unknown", "prompt": "method/prompt version", "tools": "tool versions" },
    "durationMs": 12000,
    "costUsd": null,
    "interventions": 0
  }
]
```

Run `playmaker eval --suite evals/specialists.json --results trials.json --out report.json`. Reports separate development/held-out splits, expose missing paired baseline coverage and insufficient repetitions, and calculate correctness, finding recall/precision, false positives, missed findings, latency, intervention and measured-cost coverage. Null cost remains unknown.

The checked-in tests use synthetic trial records to verify scoring. They are not measurements of specialist quality. No LLM benchmark results are claimed in this release.
