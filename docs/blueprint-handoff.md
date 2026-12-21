# Blueprint handoff

Import produces a draft, not permission to execute. Delivery status and design readiness are separate. An explicitly `blocked` or `unreviewed` design cannot launch. Older specs without a readiness field require an explicit host review receipt. Preparation does not prove semantic correctness: the host must actually review scope, dependencies, interfaces and evidence feasibility.

```sh
playmaker board import docs/plan.md --write
playmaker board contract 01-01-api --id api-design --out api-design.json
playmaker board prepare 01-01-api --file preparation.json --dry-run
playmaker board prepare 01-01-api --file preparation.json
playmaker board preflight --json
playmaker board ready --json
playmaker board start
```

Use the specialist contract to obtain a real fresh-context review before writing an approval receipt. Contract export is allowed for blocked drafts, precisely so they can be reviewed. It does not approve them. Review each dependent pair together when checking producer/consumer agreement; a single task's packet cannot establish whole-plan consistency.

Preparation manifests follow [the preparation schema](../schemas/blueprint-preparation.v1.json). Every selected task needs its exact LF-normalized spec hash, explicit owned deliverable paths, resources, dependencies, gates, gate prerequisites, interfaces, canonical sources and an approved host receipt with hashed evidence. Example task entry:

```json
{
  "id": "01-01-api",
  "spec": {"path":"docs/specs/01-01-api.md","sha256":"<64 lowercase hex characters>"},
  "readiness":"ready",
  "owns":["docs/specs/01-01-api.md","src/api/"],
  "resources":[], "deps":[], "gates":["npm test"],
  "gatePrerequisites":[], "interfaces":{"provides":[],"requires":[]},
  "sources":[], "scopeReviewed":true, "dependenciesReviewed":true,
  "review":{"verdict":"approved","reviewer":"host reviewer identity","unresolved":[],
    "evidence":[{"path":".playmaker/design-review.md","sha256":"<64 lowercase hex characters>"}]}
}
```

Wrap entries in `{"schemaVersion":1,"tasks":[...]}`. Obtain identities from `task.blueprint.spec` in the imported board or compute SHA-256 after replacing CRLF with LF. Never manufacture a review report to clear a gate. Evidence may live in ignored `.playmaker` state; design sources must be committed on the worker's launch base. A dry run validates without changing the board. Preparation is atomic across selected tasks.

Explicit `Needs`/`Depende de` task references replace broad phase barriers. Specs without explicit dependencies retain phase fallback and need host acknowledgement. Unknown or ambiguous references block preparation. A phase label alone does not establish a dependency. Interface declarations compare named JSON contracts across the dependency closure. For example, a producer's `{"all":null}` conflicts with a consumer's `{"all":""}`. Gate prerequisites name the task that supplies the executable/data needed by that gate. These declarations cannot discover undeclared semantic dependencies; host review remains necessary.

The worker receives the union of board and task gates. A blocked task consumes no launch attempt and does not prevent unrelated prepared work. `show`, `ready`, `report` and `preflight` inspect current source identities; a panel holding a saved board cannot independently verify files on disk. `start` checks again against the actual base commit.

After changing a spec or plan, run `board refresh <task|all>` and obtain new approval before preparing again. Refresh is limited to inactive tasks and refuses removed/renumbered acceptance IDs. It rebuilds the brief from the spec. Put persistent manager additions in `task.instructions`; manually appended brief text is replaced during refresh. Configuration changes also invalidate preparation. Delivery sections (`Result of the delivery`, `How to test`, `Review`, including supported Portuguese headings) may be filled by workers without becoming a design revision; changes to the design itself block integration.

Specialist packets preserve task-qualified acceptance IDs and the mapping to local `AC-01`/`CA-01`. IDs remain stable when criterion wording changes. Source and projected payload identities are separate: the complete LF-normalized spec is pinned by `sourceSha256`; the independent design view is pinned by `sha256`. Delivery reviews and readiness judgements are removed from that view. Canonical constraints and evidence requirements remain in provenance. The plan identity is recorded without injecting its review conclusions into the independent packet.

For runtime QA add `--role uiux-qa --file options.json`; options supply `artifacts` and a local `runtime`. A capable browser host is still required. Exporting a contract, starting its server or validating its JSON is not a successful browser review.

The [catalog pilot](../examples/blueprint-pilot/README.md) supplies a runnable fixture and a repeatable journey checklist. Automated lifecycle tests use fake workers; client logic tests use a DOM harness. Neither establishes specialist superiority. Real evaluation must include repeated specialist and generalist trials against identical pinned inputs, measured outcomes, unavailable attempts and actual cost data.
