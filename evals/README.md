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

Blocked/unavailable attempts are recorded separately and excluded from quality metrics and completed baseline coverage. Zero completed runs produce null correctness, not a zero score. Unknown cost remains unknown.

The checked-in unit tests use synthetic trial records to verify scoring. Live development measurements and browser receipts are in [results/2026-12-21](results/2026-12-21/). See the [validation record](../docs/validation-0.10.0.md) for scope and limitations; these cases do not establish general specialist superiority.

An opt-in sequential runner compares the two spec cases without including expected labels in agent inputs:

```sh
node evals/run-spec.mjs --run --inline --out .playmaker/live-spec-new
node scripts/eval.mjs --suite evals/spec-comprehension.json --results .playmaker/live-spec-new/trials.json --out .playmaker/live-spec-new/report.json
```

This makes 12 real model calls by default (three per case/condition), using the CLI's default model. `--repetitions` changes the count. No calls run from normal tests or CI. `--inline` supplies the same artifact bytes/output schema directly to independent Codex sessions and rejects tool use. Opaque invocation IDs prevent case names from revealing expected answers. The file-reading mode uses selected packet files; `--adapter claude` selects the restricted Claude adapter for that mode. Both modes retain read-only boundaries and explicitly record unverified managed behavior. Provider quota stops the batch. Use a new output directory for each run; receipts are never overwritten.

Outputs contain source/prompt identities, validated original reviews and provisional criterion-label mappings. Inspect evidence against the source before interpreting the scores; automated label extraction is not human adjudication. Raw CLI logs remain in the specified local output directory and may contain host metadata; inspect and sanitize them before publishing anything. Inline trials assess text review only, not browser agents, file-tool operation or end-to-end implementation quality.
