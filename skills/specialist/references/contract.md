# Specialist protocol v1

This protocol is independent of the execution adapter. Blueprint may produce a JSON contract using this format without installing Playmaker. Playmaker validates it, snapshots the selected inputs, routes it and collects evidence. Methods live in `scripts/lib/specialists.mjs` with explicit method versions; changing a method requires updating its version and eval prompt provenance.

## Invocation

Blueprint tasks can export this contract with `board contract <task> --id <invocation> --out <file>`. Optional `provenance` maps each qualified criterion ID to its task, local acceptance ID and full source hash. Artifacts may pin `sha256` (packet payload), `sourceSha256` (complete source), `normalization: "lf"` and `view: "design"`. A design view removes delivery reviews and readiness judgements before snapshotting; both identities are checked. Source constraints and evidence requirements remain in the packet. Export does not approve execution; see [Blueprint preparation](https://github.com/sinteselabs/Playmaker/blob/main/docs/blueprint-handoff.md).

```json
{
  "schemaVersion": 1,
  "id": "spec-review-001",
  "role": "spec-comprehension",
  "question": "Can this spec be implemented without inventing decisions?",
  "context": "independent",
  "artifacts": [{ "id": "spec", "path": "docs/spec.md", "revision": "HEAD" }],
  "criteria": [{ "id": "errors", "text": "Error and recovery behavior is testable." }],
  "permissions": { "write": false, "tools": ["read"] },
  "budget": { "timeoutSec": 300 },
  "requires": []
}
```

`id` is a unique durable invocation key. Repeating preparation with the same contract reuses its packet and original snapshots; changed intent or new artifact versions require a new ID. `revision` is optional: absent it, preparation snapshots the working file; present it, preparation reads the file at a resolved git commit. Every snapshot records a SHA-256 identity. Only explicitly selected files are copied; no source worktree, conversation or episodic memory is included. Packets live in a new OS temporary directory outside the repository. They are retained for inspection; archive results before cleaning them up. Artifact files are limited to 2 MiB each and 50 per invocation. Do not select secrets as artifacts.

`context: independent` means the host must create a fresh review with only this packet. `selected` permits selected project artifacts, but neither mode automatically copies author conversation or memory. Prompt instructions do not establish technical isolation. Every prepared invocation records the adapter's boundaries and provenance; strict requirements like `memoryIsolation` remain unsupported by built-in adapters and fail routing. Native capabilities are explicit host attestations, not independent proofs. The runtime does not execute a host agent on the user's behalf; it provides a handoff packet.

The pilot supports read-only spec comprehension and UI/UX QA. Builders continue to use board workers. Built-in CLI adapters use fresh ephemeral Codex execution with a read-only sandbox and user config disabled, or Claude restricted/safe print execution with only Read/Grep/Glob and strict MCP. Required flags are checked against installed CLI help before execution. Managed policies, global OS read isolation and provider memory retention are not attested. No model is pinned by role. Adding browser or other tools requires a capability-supported adapter; Playmaker never infers them from a provider's name.

The enforced budget is wall-clock seconds (1–3600). CLI budgets start at execution. A native handoff gets a deadline when prepared: late results are refused and its local runtime shares that deadline. Cancelling the external native agent remains the host's responsibility; Playmaker cannot kill a host agent it does not own. Cost and token counts remain null when not measured. `extraArgs` and arbitrary permission overrides are intentionally absent from the specialist pilot. Running a CLI is foreground and bounded; keep the host process alive. A completed or interrupted invocation is not silently rerun.

## Result

Return JSON with `schemaVersion:1`, `invocationId`, `contractDigest`, `status` (`pass`, `fail`, `blocked`), every input `{id,sha256}` in `artifacts`, every criterion `{id,status,evidence}` in `criteria` (status `met`, `unmet`, `unknown`), `findings` and `unknowns` arrays. Copy identity fields from `packet.json`; derive all assessments from observations. Do not copy example findings from the prompt as evidence.

Each finding contains `criterionId`, `severity` (`critical`, `high`, `medium`, `low`, `info`), `artifactId`, `observation`, `evidence`, `inference` and `unknowns`. Evidence identifies a source location or reproducible observation; inference is separate from what was observed. Missing evidence or contradictory claims prevent a pass. Validation checks identities and report consistency, not the truth of a model's observations: the manager still verifies consequential findings.

Independent reviewers receive separate packets and never see each other's initial reports. `adjudicate id,id` requires matching questions, criteria and input identities, lists all assessments and exposes disagreements for a manager decision. A vote count is never proof. New review rounds use new IDs and the board's bounded retry policy.

## Runtime QA

Use `uiux-qa`, browser permission and an explicit `runtime`:

```json
{
  "command": "node",
  "args": ["inputs/app.mjs"],
  "url": "http://127.0.0.1:47173",
  "readyTimeoutSec": 10
}
```

`serve <id>` runs the command in the curated packet, with `PLAYMAKER_INVOCATION_ID` for namespacing fixture state. It refuses an already-serving endpoint, waits for HTTP success and saves a readiness receipt. It stays in the foreground until cancellation, process exit or the budget limit, then kills the process tree. Use a unique port and artifact-contained runtime/test data. This pilot does not automatically install an arbitrary application's dependencies, clone its database, or instrument a remote service. Runtime commands are explicitly supplied host code and are not sandboxed by the specialist's read-only CLI policy.

The browser belongs to a capable native host. A UI result also needs `runtimeEvidence`: the matching `url`; `journeys` with each `criterionId`, nonempty `steps`, `expected`, `actual`, `viewport` and boolean `persistenceChecked`; and `visuals` listing `{path,sha256}` files under the invocation's reported `evidenceDirectory`. Test keyboard operation, viewports, error/recovery states and persistence when the criteria require them. A screenshot by itself is not proof of persistence or business correctness. Evidence files are collected by the host; the source artifacts remain read-only. Collection may occur while the runtime is serving; cancel afterward.

## Lifecycle and failure classes

Preparation acknowledges intent before building the packet. CLI invocations move `prepared → running → completed` or `blocked` (quota, timeout, permission, infrastructure or invalid-result). Native execution moves `awaiting_result → completed`. `cancel` records cancellation; `recover --unlock` releases only a dead owner's operation lock and marks an interrupted execution without launching another one. Preparation interrupted before a complete manifest is retained for manual inspection with a new invocation ID required.

Read `status` before retrying. Source artifacts and the prompt/manifest are checked again before execution and collection. Completed results are immutable; unknown metrics stay unknown. The invocation record keeps CLI version, requested/default model provenance, method/prompt versions, timings and declared isolation boundaries.
