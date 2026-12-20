# Playmaker harness implementation

The December 20 specialist proposal is implemented on top of the existing board, worktrees, providers, quota handling and review loop. This iteration is 0.9.0. The goal is reliable specialist execution with independent verification and measurable quality; no frontier performance claim is made before real evaluations.

| Proposal | Implementation | Verification or limit |
|---|---|---|
| Portable execution contract | Versioned JSON, role methods, criteria, artifacts, permissions, budget | Contract/routing/evidence tests; Blueprint can produce JSON independently |
| Independent context | Fresh CLI or native host handoff, curated temporary packet, snapshot identities | No inherited author conversation; OS read isolation and managed memory remain unverified |
| Capability routing | Native preference with explicit host attestation; CLI eligibility checks and help flag probes | Unsupported browser/memory isolation cannot silently route |
| Specialist evidence | Criterion/severity/artifact/observation/inference/unknowns; immutable collection; disagreement synthesis | Manager must verify observation truth; no majority approval |
| Review freshness | Bind approval to exact delivery and base commits; check before rebase and after gates | Tests change the base and delivery after approval |
| Runtime UI/UX QA | Local fixture app, readiness receipt, bounded foreground process, native browser handoff, journey/visual evidence | Actual browser quality and arbitrary app provisioning need real-project runs |
| Recovery | Exclusive operation locks, acknowledged launch intent, explicit reconcile command, no automatic duplicate launch | Interrupted launch and active-lock tests; no replacement event-sourcing framework |
| Completion semantics | Separate implemented, verified, integrated and userAccepted facts | Existing user-only Done policy preserved |
| Evals | Seeded spec/UI cases and specialist/generalist trial scoring | Fake tests validate infrastructure only; repeat real trials, preserve private held-out cases |
| Windows reliability | Bounded deterministic retry IDs and `board start --foreground` | Foreground parent must remain alive; no promise of escaping a host Job Object |

Blueprint continues to own product discovery, spec standards and specialist rubrics. Playmaker owns execution, capabilities, process lifecycle, evidence collection and retry. The shared protocol is documented in `skills/specialist/references/contract.md`.

Before publication: run CLI/unit tests, full fake-provider integration tests, plugin validation and panel tests, and inspect the packed files. Before claiming better delivery quality: run independent real specialist/generalist trials, human-adjudicate evidence, and compare correctness, consequential-finding recall, false positives, human intervention, time and measured cost. Unknown provider cost is not zero.

No new dashboard, ACP migration or generic replacement runtime is required for this iteration.
