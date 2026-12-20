---
name: specialist
description: "Use to run a specialist with versioned criteria, selected input artifacts and independently checkable evidence, including spec comprehension and runtime UI/UX QA."
argument-hint: "<contract.json or specialist goal>"
---

# Playmaker: specialist execution

Talk to the user in their language. The request is $ARGUMENTS.
`specialist` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/specialist.mjs"`.

Read `${CLAUDE_PLUGIN_ROOT}/skills/specialist/references/contract.md` for the portable contract and result protocol.

1. Determine the concrete question, selected artifacts and acceptance criteria with stable IDs. Blueprint owns product decisions and specialist rubrics; Playmaker owns execution. Do not turn an unresolved product decision into an implementation assumption.
2. Build a version 1 contract. Use `spec-comprehension` for independent document review and `uiux-qa` for runtime journeys. Budget is a hard wall-clock limit; cost and tokens remain unknown unless measured. Do not pin a model unless the user chose one.
3. Run `specialist validate contract.json`, then `specialist route contract.json`. Prefer a native host agent if the host actually meets the contract. Supply an accurate `--native-capabilities host.json` attestation, never copy the example and assume support. Unknown isolation boundaries do not satisfy strict requirements. A different provider is not proof of independence.
4. `specialist prepare contract.json [--adapter codex|claude|native] [--native-capabilities host.json]` creates the immutable packet. With native execution, create a fresh host agent with only `packet.md` and `inputs/`. Do not send author rationale, episodic memory, another review, or this conversation. Do not resume a builder as reviewer. Configure tool restrictions in the host; prompt text does not enforce them.
5. With a CLI adapter, run `specialist run <id>` in a foreground command the host keeps alive. Never retry a running invocation. With native execution, collect the host's JSON report via `specialist collect <id> --file result.json`. Findings need a criterion, artifact identity, severity, observation, evidence, inference and unknowns. An unsupported tool or missing observation blocks a pass.
6. Runtime QA uses `specialist serve <id>` as a persistent foreground command. Wait for readiness, use isolated fixture data and the host's browser, test persistence and error recovery as well as visual states, and put visual evidence under the reported evidence directory. Stop the runtime with `specialist cancel <id>` when finished. Do not point destructive journeys at production or use unapproved real user data.
7. Keep independent reviewers blind to each other's initial reports. Only after collection use `specialist adjudicate id,id`. Resolve conflicting evidence as manager; a majority vote is not proof. Rework loops have the board's bounded rounds. New independent checks use new invocation IDs and current artifact versions.
8. `specialist status <id>` exposes boundaries, intent, execution and results. `specialist recover <id> --unlock` may release a dead owner's lock and marks interrupted work; it never launches a replacement. Reconcile evidence before retrying with a new ID. A human still decides acceptance; specialist pass means verified criteria, not user acceptance.

Never claim quality improved merely because a specialist ran. Use the seeded eval suite and independent generalist baseline, repeat trials, inspect false positives and preserve CLI/model/prompt/tool versions.
