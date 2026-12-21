# Changelog

## 0.10.0

- Separate Blueprint draft import, design readiness and delivery status. Add explicit, source-bound preparation receipts and preflight checks before worker launch; blocked tasks consume no attempts.
- Check owned deliverable scope, declared gate prerequisites, dependency closure and named producer/consumer interface contracts. Preserve explicit spec dependencies instead of inferring all dependencies from phases.
- Export task-qualified specialist acceptance IDs with pinned source identities, canonical constraints and evidence requirements. Independent design views omit delivery reviews and readiness judgements.
- Invalidate preparation after design/configuration changes; add explicit refresh and refuse acceptance-ID removal. Allow worker delivery notes while refusing design edits during integration.
- Add a dependency-free saved-filter catalog pilot, HTTP/client-behavior checks, opt-in real-browser journeys and handoff lifecycle regressions. Record actual browser/native-keyboard QA and repeated live text-review trials with their limits; no general model-quality improvement is claimed.
- Keep blocked evaluation attempts out of quality metrics and completed baseline coverage. Add opt-in sequential spec trials with opaque invocation IDs and source/prompt provenance.

## 0.9.0

- Add portable version 1 specialist contracts and result schemas, role methods and a dedicated `specialist` skill/CLI. Initial roles: independent spec comprehension and runtime UI/UX QA.
- Route by declared capabilities, preferring a capable native host with explicit attestation. Built-in read-only Codex and Claude adapters check required flags, use fresh execution contexts and record isolation limits. Unsupported capabilities block routing.
- Snapshot selected artifacts into independent temporary packets with immutable identities. Validate evidence against input versions, all criteria and result consistency. Collect native host results without implicitly launching another agent.
- Add independent result synthesis that surfaces disagreements without majority voting. Keep observations, inference and unknowns distinct.
- Provision bounded local QA fixture runtimes, record readiness, collect reproducible journeys and hashed image evidence, and clean up processes on cancellation. Browser execution is supplied by a capable native host.
- Bind challenge approval to exact delivery/base commits and invalidate it when either changes, including changes caused by gates.
- Persist worker launch intent, serialize board mutations, provide explicit recovery and distinguish infrastructure interruptions from implementation failures. Keep implemented, verified, integrated and user-accepted facts separate.
- Bound long retry IDs deterministically and add a foreground launcher mode for hosts that terminate detached Windows processes.
- Add public seeded evaluation cases and specialist/generalist trial scoring with version provenance, missing-baseline warnings, repetition counts and unknown-cost handling. No model-quality improvement is claimed from fake-provider tests.

## 0.8.0

- Add optional escalation ladders per board or task. Failed rounds move to the next available provider and model, preserving the branch and feedback; permissions follow each CLI step.
- Detect quota failures, pause providers and reroute without charging a failed round. Add `board quota` and `board quota --clear <provider>`.
- Add structured worker outcomes with completed criteria, missing work, blockers and human test instructions. Keep compatibility with existing prose reports.
- Surface denied tool actions even when a CLI exits successfully. Blocked workers park for manager intervention without using a failed round.
- Add `board challenge <task>`: another worker reviews and tests a delivery in a disposable worktree. Challenges respect the worker cap and quota pauses. Configured reviews require a passing verdict before integration; failed, incomplete, interrupted and inconclusive reviews cannot approve a merge.
- Show challenge state and denied-action warnings in the live board.
- Discover Lore on each new plan and offer the Lore Parallel Run rule separately from project memory, preserving consent when resuming.
- Keep CLI model defaults unless the user chooses a model. Highlight pinned models in `doctor` for periodic review.

Validation uses fake agent CLIs for deterministic escalation, quota, blocked outcomes, denied actions and challenge lifecycles. Real provider sessions and mixed-provider model quality still need a user run.

To try the new behavior, plan two independent tasks with an escalation ladder and a challenge on one task, approve Lore if desired, and run `go`. Review the challenge verdict before integration and use `totest` for the final human checks. `doctor` should identify any explicitly pinned models.
