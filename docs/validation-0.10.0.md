# Playmaker 0.10.0 validation · 2026-12-21

This record separates software correctness, actual browser behavior and exploratory model measurements. The release adds execution controls; the measurements below do not establish a general quality advantage for specialists.

## Software and handoff

- `npm test`: CLI, specialist contracts/routing/evidence, evaluation scoring, Blueprint metadata, source identities and delivery-design guards.
- `npm run test:e2e`: board, launcher, commands, memory, integrations, PR mode, orchestration, harness, Blueprint handoff, catalog behavior and the live-eval runner with fake CLIs.
- `npm run test:package`: actual npm tarball extraction, installed CLI/skills/contracts/evals and required handoff/pilot files.
- `claude plugin validate .` and `claude plugin test`: manifest validation and five passing panel tests.

Handoff regressions cover draft launch refusal without consuming attempts, explicit dependencies, conflicting producer/consumer shapes, unavailable gate prerequisites, incomplete scope, stale source/configuration approval, stable task-qualified acceptance IDs, independent packet projections and design mutation before/after gates. Manual boards remain compatible.

CI covers Linux, macOS 26 Intel and Windows, with CLI/unit checks on Node 22 and 24. The macOS ARM pool reported capacity shortages and cancelled an earlier job before execution; the final matrix uses the [standard Intel runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) without removing macOS tests. Branch/PR concurrency cancels duplicate or superseded runs. The exact release commit and current checks are available in [PR #13](https://github.com/sinteselabs/Playmaker/pull/13). Fake-provider lifecycle checks are software tests, not model-quality measurements.

## Actual browser execution

[Browser receipt](../evals/results/2026-12-21/browser-qa.json): Chrome 159 on Windows; the unchanged catalog client was rendered in actual 390px and 1024px iframes. Thirty assertions passed, covering filtering, public product order/prices, three-preset limits, Unicode lengths, duplicate refusal, real localStorage persistence across document reloads, unavailable categories, errors/retry and layout overflow.

Storage read/write failures and API failures used explicit fault injection before the client started. This tests the actual browser event wiring and error handlers, not real storage exhaustion or a network outage. The normal persistence journey used the browser's actual localStorage with a separate disposable test key.

Native CUA keyboard input then exercised search, category selection, saving with Enter, applying with Enter and deleting with Space. Screenshots were inspected for visible focus on every control and for the stacked 390px/two-column desktop layouts. The test tab was closed and its server stopped afterward. Full-window images include personal browser navigation data and are not published.

Live-region roles/updates were verified through the DOM and accessibility tree. Spoken output from assistive technology was not tested. This functional QA was performed by the implementation agent; it is not an independent specialist review or an accessibility certification.

## Live spec-comprehension comparison

[Primary trials](../evals/results/2026-12-21/spec-trials.json) · [scored report](../evals/results/2026-12-21/spec-report.json) · [suite](../evals/spec-comprehension.json) · [runner](../evals/run-spec.mjs).

Twelve actual model calls: two public development cases × two methods × three repetitions. Each pair received identical LF-normalized source bytes, acceptance criteria, output schema and a 120-second budget, in fresh ephemeral Codex CLI 0.179.0 sessions. Condition order alternated between repetitions. The specialist received the versioned spec-comprehension method; the generalist received a general review instruction. Expected labels were omitted, and opaque invocation IDs concealed case names.

The successful comparison used inline text inputs with no tool calls. The Codex read-only sandbox remained selected. This measures text review, not the file-reading adapter, browser specialist or implementation lifecycle. Managed/global CLI context isolation is not certified. The exact default model was not exposed by the captured receipts and remains explicitly unverified.

| Observed metric | Generalist | Specialist |
|---|---:|---:|
| Completed reviews | 6 | 6 |
| Correct seeded outcomes | 6/6 | 6/6 |
| Consequential finding recall | 100% | 100% |
| Finding-label precision | 100% | 100% |
| False-positive labels | 0 | 0 |
| Mean wall-clock duration | 13.97 s | 14.06 s |
| Measured cost coverage | 0% | 0% |

Both methods found the bare-array/envelope contradiction and the deferred error/recovery definition in every ambiguous-spec review. Both accepted the clear spec without findings. The implementation agent inspected the quoted evidence against the source; no independent human grading was performed. Scores count seeded criterion labels, not verbosity, severity totals or software correctness. Cost remains unknown, and the small latency difference supports no performance conclusion.

Two tiny, public cases and one unverified default model cannot establish specialist superiority, held-out performance or cost savings. Private cases, more difficult tasks and independently calibrated graders are required for those claims.

## Unavailable and excluded attempts

[Blocked attempts](../evals/results/2026-12-21/blocked-attempts.json) preserve 21 completed infrastructure receipts: the host's file-command approval channel was unavailable for Codex, and Claude reported its weekly usage limit before inference. Interrupted in-flight calls may have no completed receipt. These attempts are excluded from outcome metrics and completed baseline coverage. The runner now stops a batch on quota/approval-channel failures.

An [earlier exploratory batch](../evals/results/2026-12-21/excluded-exploratory-trials.json) is preserved but excluded from the primary comparison: its invocation IDs contained `clear`/`ambiguous` case names and could cue the expected answer. The primary batch above reran all twelve calls with opaque IDs. Raw CLI logs remain local because they can contain host metadata.
