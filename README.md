<div align="center">

# 🎯 Playmaker

> **An execution harness for agent teams, specialist reviews and verifiable delivery.**

A plugin and a set of skills that turn the agent you are talking to into the
manager of a parallel run: it proposes the split, you approve, and workers run
on the agent CLIs you already have installed and signed in (Claude Code, Codex,
Gemini, Antigravity, Copilot), each in its own git worktree and branch.

Your current agent remains the manager. Playmaker supplies the contracts,
scheduler, isolated workspaces, lifecycle checks and evidence needed to coordinate
the work. It can propose parallel work when the scope supports it, or run one
bounded specialist review.

Specialist contracts define a precise question, versioned inputs,
tool permissions, criteria, evidence and a bounded execution budget. Independent
reviewers get curated packets in fresh contexts; read-only specialists need no
git worktree. Native host agents and CLI adapters share one result protocol.
Capability checks expose unsupported isolation or browser access before launch.

[![npm](https://img.shields.io/npm/v/playmakerlabs?label=playmakerlabs)](https://www.npmjs.com/package/playmakerlabs)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen)](package.json)
[![Agent Skills](https://img.shields.io/badge/format-Agent%20Skills-blue)](https://agentskills.io)

</div>

---

## Capabilities and differentiators

| Capability | What Playmaker provides |
|---|---|
| Implementation workers | Claude Code, Codex, Gemini, Antigravity and Copilot CLI adapters; one branch/worktree per worker; file/resource collision checks and dependency scheduling. |
| Specialist execution | Versioned contracts for spec comprehension and UI/UX QA, selected input snapshots, evidence-bound results, bounded budgets and explicit capability routing. |
| Blueprint handoff | Draft import, separate design readiness, explicit preparation receipts, interface/dependency/gate preflight, stable acceptance IDs and source freshness checks. |
| Delivery verification | Manager-run board/task gates; challenge verdicts bound to code and base commits; design inputs checked again after rebase/gates; local integration or GitHub PRs. |
| Durable operation | Launch intent, serialized mutations, process/worktree reconciliation, quota pauses, escalation and explicit recovery after interruption. |
| Completion facts | Implemented, verified, integrated and user-accepted states remain separately visible. |
| Evaluation | Paired specialist/generalist development trials, blocked attempts separated from completed outcomes, precision/recall/correctness, latency and measured-cost coverage. |

The distinguishing combination is reusable provider CLIs, explicit capability
boundaries, source-bound design approval and review freshness in one local
workflow. Read-only specialists avoid implementation worktrees. Native host
execution is available when the host explicitly attests the required tools and
isolation. Independent reviews are compared by evidence and unresolved findings;
agreement alone does not approve a delivery.

Execution guarantees have limits: CLI flags do not certify all managed memory
or filesystem behavior, host review receipts remain attestations, and browser QA
requires a working browser host. The [protocol](skills/specialist/references/contract.md)
and [handoff guide](docs/blueprint-handoff.md) state those boundaries.

## Who talks to whom

Only the manager talks to the workers, and only through two things: the brief
it hands out and the report it gets back. Workers do not talk to each other and
do not talk to you. The manager talks to you when it makes the offer, when it
needs a decision, and when everything is finished.

```
you  <->  manager (Playmaker)  ->  worker A  (worktree + branch)
                                ->  worker B  (worktree + branch)
                                ->  worker C  (worktree + branch)
```

## Specialist harness

The first methods are independent **spec comprehension** and **runtime UI/UX QA**.
Blueprint defines spec standards and review rubrics; Playmaker handles execution,
capabilities, lifecycle and evidence. Contracts and results have portable
[JSON schemas](schemas/specialist-contract.v1.json) and a
[versioned protocol](skills/specialist/references/contract.md).

```sh
playmaker specialist roles
playmaker specialist validate examples/specialist-spec.json
playmaker specialist route examples/specialist-spec.json
playmaker specialist prepare examples/specialist-spec.json --adapter codex
playmaker specialist run spec-review-001
playmaker specialist status spec-review-001
```

Run commands from the target repository; adapt the example artifact paths to
that repository. Preparation snapshots only selected artifacts, with identities
checked again at execution and collection. Repeating an invocation reuses its
original inputs; new work or changed inputs need a new invocation ID. Findings
separate observations, inference and unknowns. A pass cannot hide unmet criteria
or missing evidence.

Native execution is an explicit host handoff. Supply the host's actual
capabilities with `--native-capabilities host.json`, prepare with `--adapter native`,
create a fresh host agent with only the returned packet, then use
`playmaker specialist collect <id> --file result.json`. The example capabilities
file illustrates the format; it does not establish that your host supports them.
Independent reviewers do not see one another's initial findings.
`playmaker specialist adjudicate id,id` exposes disagreements for the manager;
it never approves by majority vote.

For QA, the [runtime example](examples/specialist-ui.json) starts a deliberately
broken local app. `playmaker specialist serve ui-review-001` waits for readiness
and holds the runtime open while a native browser agent tests it. Collect journey
observations and PNG/JPEG/WebP evidence, then cancel the runtime. The pilot uses
artifact-contained apps and isolated fixture data; arbitrary application setup
and production data are not automatically provisioned. A screenshot alone does
not verify persistence or business correctness.

CLI specialists use restricted read-only tool configurations and fresh sessions.
Invocation metadata states the actual boundaries: global filesystem reads and
managed/provider memory behavior are not certified as isolated. Unsupported
strict requirements fail routing. The timeout is enforced; unknown cost and token
counts remain unknown. `cancel` stops a session and `recover --unlock` reconciles
dead owners without automatically rerunning work.

The [evaluation suite](evals/README.md) compares specialist and generalist trials
on seeded cases, with recall, false positives, correctness, intervention,
time and measured cost. Infrastructure tests use fake CLIs. The
[0.10.0 validation record](docs/validation-0.10.0.md) distinguishes real browser
checks, live text-only model trials, infrastructure failures and unmeasured
behavior. Public development cases do not establish general specialist superiority.
The dated pilot records 30 actual-browser assertions plus native keyboard QA,
and 12 live spec-review trials with opaque case IDs. Both review methods matched
all six expected outcomes per condition in that small comparison.

## Commands

Every command is `/sintese-playmaker:<name>`.

| Command | What it does |
|---|---|
| `plan [file, spec or goal]` | Splits the work into tasks that can run side by side, proposes who does each one, and writes the board once you agree. Takes a Blueprint plan as it is. Also offers itself when it notices a good split. |
| `go` | Starts the run, or resumes it in a new session: starts every task that can safely run, integrates each delivery, starts what it unblocks, and reports at the end. |
| `board` | Where things stand: what is running and for how long, what was delivered, what waits and why, what is at To test. |
| `merge <task>` | Reviews one delivery and merges it after the gates pass (or opens its pull request), or sends it back with the reason. For when you want to approve each merge. |
| `retry <task> [note]` | Brings back a parked or failed task with a fresh count. The note goes into the next worker's brief. |
| `park <task> [why]` | Takes a task out of the run for now, stopping its worker if it is running. |
| `totest [--save]` | Everything merged that you still have to test, with how to test each: what to run or open, and what you should see. |
| `done <task...> \| all` | Marks tasks you tested as Done. Nothing else ever marks a task Done. |
| `stop [task...]` | Stops running workers and cleans up their worktrees and branches. The board stays, so `go` picks up later. |
| `scorecard [--save]` | How each agent CLI has done in this repository: tasks merged, on the first round, parked, rounds, minutes. `--save` copies it to Lore. |
| `doctor [--gates] [--smoke]` | Checks node, git, the board and every agent CLI. `--gates` runs your gates in a fresh worktree; `--smoke` proves each CLI is logged in. Also says whether Lore is connected. |
| `specialist <contract or goal>` | Builds a capability-routed specialist invocation with versioned inputs, bounded execution and evidence-based results. |

And `/playmaker` shows or hides the live board.

## The live board

A pane beside the conversation that shows the run as it happens: what is
running, with which CLI and for how long; what was delivered and waits for
review; what comes next and why it waits; what was parked; what is at To test.
Each row has the button that fits it (Merge, Retry, Done), and the footer has
Go, Stop and Report.

```
Playmaker ──────────────────────────────────────────────
2 of 6 merged · base main · up to 3 at once

Running (1)
● api    Codex CLI · 7 min
Delivered, to review (1)
◆ ui     by Gemini CLI                          [ Merge ]
Next (1)
○ docs   waiting for api to be merged
Parked (1)
✗ cache  gate failed: npm test                  [ Retry ]
To test (1)
✓ auth   merged abcdef1                         [ Done ]

1 done

s: Stop   r: Report
```

It opens by itself when a run starts (the **Live board** option turns that
off), and `/playmaker` shows or hides it at any time. While it is closed, one
line above the prompt sums up the run: `Playmaker: 1 running · 1 to review`.
A toast tells you when a worker delivers.

The pane only reads `.playmaker/`. Every button runs one of the commands above,
exactly as if you had typed it, so the manager agent still does the review and
is still the only one that changes the board. It is a Claude Code
[mod](https://code.claude.com/docs/en/plugins/mods/overview), so it shows in the
terminal, the desktop app and the VS Code extension, not on claude.ai or in
Cowork.

## What it does

**Escalates failed work.** An optional `escalation` ladder on the board or a
task moves a failed round to another model or CLI, keeping the branch and
feedback. Each step carries its own CLI permissions. Quota failures pause the
provider for 60 minutes by default and try the next available step without
counting a failed round. `playmaker board quota` lists pauses;
`playmaker board quota --clear codex` lifts one when quota is available again.

**Challenges deliveries.** A task with `"challenge": { "provider": "codex" }`
gets a second worker to review and test the code in a disposable worktree.
The manager starts it with `playmaker board challenge <task>` and reads its
verdict before integration, which requires a pass. Choose another provider
for the review. Challenges share the worker cap and their commits are discarded.

**Shows unfinished work.** Workers can end reports with a structured outcome:
what is done, what is missing, how to test and what blocks them. A blocked
worker parks the task for the manager without spending a failed round.
Denied tool actions appear as warnings even when the CLI exits successfully.
Reports without a structured outcome still work.

**Keeps model choices current.** Leave `model` empty to use each CLI's default.
Playmaker does not pin models by role. `doctor` highlights pinned models for
review and checks Antigravity selections against `agy models` when available.

**Checks for Lore.** Every plan attempts to discover the connection and offers
the team's Lore Parallel Run rule separately from project memory. The user
chooses whether to use both, memory alone, or neither; a resumed run preserves
that choice. Without Lore, the run continues from files and git.

For example, these optional board settings retry failures on another CLI and
require a second provider to check one task:

```json
{
  "escalation": [{ "provider": "codex" }, { "provider": "claude" }],
  "quotaPauseMin": 60,
  "tasks": [{
    "id": "api",
    "provider": "gemini",
    "owns": ["src/api/"],
    "brief": "Implement the API described in docs/api.md and verify its acceptance criteria.",
    "challenge": { "provider": "claude" }
  }]
}
```

**Notices.** A hook counts the open tasks in the session (`TaskCreate`,
`TaskUpdate`, `TodoWrite`). Past a threshold (4 by default) it adds one short,
factual note to the context. That is only a nudge. The `plan` skill decides
whether a parallel run is worth it, and it also triggers on its own when you
talk about parallel agents, multi-agent work or orchestration.

**Offers, once.** The skill checks that the tasks are independent (different
files, clear dependencies, big enough to be worth a worker). If they are, it
sends one message with the split, a suggested provider per task, the cost, the
merge policy (automatic when the gates pass, or ask before each merge) and
whether the run is autonomous. Nothing starts without your "yes", unless you
already said "parallel run" or typed `/sintese-playmaker:plan`. If you say no,
it drops that plan.

**Builds the board.** `.playmaker/board.json` holds the tasks, the files each
one owns (`owns`), dependencies, shared files, exclusive resources and the
project's gates.

**Runs the loop (the `go` skill).**

1. `board ready` computes the batch: tasks whose dependencies are merged and
   that collide with nothing running (files, shared files, resources), up to the
   worker cap (4 by default).
2. `board start` creates one worktree and branch per task and starts each worker
   in the background.
3. The plugin's monitor watches the workers and tells the manager the moment
   one delivers or fails, so nothing polls in the conversation.
4. The manager reads the report, checks the real diff with the plugin's
   reviewer agent (scope, the task's "done when", what breaks quietly), sends
   it back with `board reject` if it is wrong, and runs `board integrate`:
   rebase on the current base, gates run by the manager itself, fast-forward
   merge, status `To test` with the "How to test" the worker reported,
   worktree and branch removed.
5. If that fails, the task goes back for rework with the reason in its brief.
   After two failed rounds (or the longer escalation ladder's limit) it is
   parked as `ReFix`, and the manager does not try to fix it.
6. A delivery unblocks new tasks, which start right away. When nothing is
   running or ready, the manager gives you the final report (and sends a push
   notification if the tool is available).

The manager never implements a delegated task. Only the manager merges. Only
you promote a task to `Done`.

**Two lighter tiers**, when a board is overkill: native subagents (Claude only,
no board) and agent teams (Claude Code teammates that message each other,
experimental, needs `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`).

## From a Blueprint plan

A project that went through [Blueprint](https://github.com/sinteselabs/Blueprint)
already has its tasks: a plan by phase, and one spec per task that says what it
does, what it does not, and when it is done. `/sintese-playmaker:plan
docs/plan.md` turns that into a board. `board import` drafts it (one task per
spec and the spec as the worker's brief). Explicit spec dependencies replace
phase barriers; phases are fallback only. The manager reviews code ownership,
resources, gates and interface contracts, then records an explicit source-bound
approval with `board prepare`. Importing a draft never approves execution.
`board preflight` blocks stale approvals and unresolved design readiness before
workers start. Each worker fills in its spec's delivery sections while preserving
the reviewed design. See [Blueprint handoff](docs/blueprint-handoff.md), the
[preparation schema](schemas/blueprint-preparation.v1.json) and the runnable
[saved-filter catalog pilot](examples/blueprint-pilot/README.md).

It reads the plan in whatever language Blueprint wrote it: a task is a numbered
line that names its spec in backticks.

## Through pull requests

For a project that works through review and CI, the offer can switch how work
reaches the base branch: instead of the manager merging each delivery locally,
it pushes the task's branch and opens one pull request per task, with the title,
how to test it and the brief.

- **The merge is the team's.** Reviewers and CI decide it on GitHub, never the
  manager. A task with an open PR waits **in review**: it takes no worker slot,
  but its files stay taken and what depends on it waits for the merge.
- **The board follows the PR.** When it is merged, the task moves to To test
  and what it unblocks starts from `origin/<base>`. Changes requested, failing
  checks or a closed PR send it back for another round, with the reviewer's
  words in the worker's brief; the new PR closes the old one with a link. The
  monitor checks open PRs once a minute and the live board lists them.
- **It needs** a remote named `origin` and the GitHub CLI logged in;
  `/sintese-playmaker:doctor` checks both. A push or `gh` problem stops the
  integration without counting a failed round.

## What is left to test

Every worker ends its report with how to test what it built, and the manager
keeps it with the task when it merges (or writes one from the diff when the
report has none). `/sintese-playmaker:totest` lists everything at To test as a
checklist you can follow in one sitting, the live board shows the first line
of each, and with Lore the list is saved as a page you can come back to.
`/sintese-playmaker:done` marks what you tested.

## What the tools already do, and what Playmaker adds

The native multi-agent features start agents of their own provider: Codex
subagents inherit the session's provider, and Claude Code agent teams only start
Claude teammates. With Bash allowed, either one can call another CLI and use it
as a worker. Playmaker does not create that ability, it organises it: a task
board, collision-free batches, one worktree and branch per worker, background
execution with a monitor, gates run by the manager, merges that never rewrite
history, retries and `ReFix`, and commands to steer all of it.

## Quick start

Requires Node 22 or newer and git.

### 1. Claude Code plugin (recommended)

```bash
claude plugin marketplace add sinteselabs/Playmaker
claude plugin install sintese-playmaker@sinteselabs-playmaker
```

From inside a session: `/plugin marketplace add sinteselabs/Playmaker`, then
`/plugin install sintese-playmaker@sinteselabs-playmaker`. This is the only way
that brings the hooks and the monitor, so it is the only way the agent offers a
parallel run on its own and hears about deliveries as they happen.

Then run `/sintese-playmaker:doctor` once in your project.

On install it asks three things (also under `/config`):

- **Proactive offers**: turns the automatic nudge on or off. With it off the
  commands still work on demand.
- **Open tasks before nudging**: how many open tasks trigger the note (2 to 20).
- **Live board**: whether the board pane opens by itself when a run starts.

### 2. claude.ai, the desktop app and Cowork

Open **[Customize → Plugins](https://claude.ai/customize/plugins)**, then
**Add → Add marketplace**, and paste:

```
sinteselabs/Playmaker
```

### 3. The CLI, in one project folder

For Codex, Antigravity or any agent that reads skills from the project:

```bash
npx playmakerlabs init
```

It copies every skill with a `playmaker-` prefix (`playmaker-plan`,
`playmaker-go`, `playmaker-board`, ...) into `.claude/skills/` and
`.agents/skills/`, and the reviewer agent into `.claude/agents/` and `.agents/agents/` (`--agent claude|codex|antigravity` for one only, `--dry-run`
to see what it would write, `--local` to keep the copies out of git through
`.git/info/exclude` when the team does not commit them). It never overwrites a file that is already there.
The copies call the board through `npx playmakerlabs@<version>`, pinned to the
version that wrote them. Hooks and monitors are Claude Code plugin features, so
with the CLI the skills work on demand and the manager waits with `board wait`.

## Under the commands

The commands are thin: the deterministic work is in `board.mjs` and
`doctor.mjs`. From the plugin they run as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/board.mjs" ...`; from the CLI, as
`npx playmakerlabs board ...`.

```
board validate                 checks the board (ids, deps, cycles, ownership collisions)
board show [--json]            state of every task
board ready [--json]           what runs now, and why the rest is held
board start [--dry-run]        starts the batch
board sync                     folds finished workers into the board
board watch                    the monitor: one line per delivery or failure, never exits, never writes
board wait [--timeout-min N]   waits for a delivery or a failure, where there is no monitor
board integrate <task>         rebase, gates, ff-only merge (or push and open a PR)
board reject <task> --note ".." sends a delivery back for rework, with the reason
board retry <task> [--note ".."] re-arms a parked or failed task
board stop [task...]           stops workers, removes their worktrees and branches
board set <task> <status> [--note ".."] [--confirmed-by-user]
board report [--json]          summary for the user
board recall [task...]         words to search project memory with, per task
board context <task> --file F  what the project knows, added to the task's next brief
board page                     the run's page for Lore, as JSON
board retro [--json]           what happened in the run, per task
board scorecard [--json]       how each provider has done in this repository
board import <plan.md> [--write] [--provider id]   a draft board from a Blueprint plan
board prepare <task|all> --file <manifest> [--dry-run]   record explicit design approval
board preflight [task|all] [--json]               verify readiness and source freshness
board refresh <task|all> [--dry-run]              recapture changed design; invalidate approval
board contract <task> --id <invocation> [--out <file>]   export pinned specialist inputs
board howto <task> --file F    how to test a task (integrate takes it from the report)
board totest [--json]          everything at To test, with how to test each
doctor [--gates] [--smoke [ids]] [--json]
status [run] [--json] [--overlap]   per-worker view
detect                         which agent CLIs are installed
```

The board format is in
[`skills/plan/references/board.md`](skills/plan/references/board.md).
Statuses: Not started, In progress, To test, ReFix, Done, Postpone, plus
`delivered` (worker finished, not integrated yet), `in_review` (its pull
request is open) and `rework` (failed round, will be retried).

`spawn --plan plan.json` is still there as a single-batch launcher, with no
board and no integration (at most 6 workers).

## Safety that is already in the code

- **No CLI starts with a bypass flag**: no `--yolo`,
  `--dangerously-skip-permissions`, `danger-full-access` or `--allow-all-tools`.
  Each CLI's default mode lets the worker edit files in its worktree. If you want
  one of those flags for a task, you name it and it goes in that task's
  `extraArgs`.
- **30-minute timeout per worker**, configurable per board and per task.
- **Integration refuses to run** if the main worktree is not on the base branch
  or has uncommitted changes.
- **The brief never goes on the command line**, only a short prompt telling the
  worker to read `.playmaker/brief.md`. That avoids quoting and length problems
  on Windows.
- **Everything lives in `.playmaker/`**, excluded from git through
  `.git/info/exclude`. No worktree or branch is left behind after a merge or a
  stop.
- **The monitor and the live board only read.** Neither changes the board, so
  neither can race a merge. The board's buttons run the same commands you can
  type. Outside a git repository the monitor waits quietly, and starts watching
  if one appears during the session.
- **Nothing is pushed** to a remote unless you ask.

The command line of each CLI and its caveats are in
[`skills/plan/references/providers.md`](skills/plan/references/providers.md).

## Project memory with Lore

[Lore](https://github.com/akitaonrails/ai-memory) is shared memory on top of
files and git, never a requirement. When its tools are connected, the offer asks
whether to use project memory for the run (yes by default), and then:

- **Before each worker starts, it learns what the project already knows.** The
  manager searches Lore with words taken from the task (its id, title and the
  files it owns), keeps the decisions, gotchas and rules that apply, and puts
  them in the brief under "What this project already knows". The worker gets
  them even when its own CLI has no Lore.
- **The run is visible to the team** as a page in Lore that the manager keeps
  current and that expires a week later. Workers whose CLI has Lore declare
  their own work page, as the team's parallel-run rule asks.
- **At the end, the run is remembered**: a retrospective (what merged, on which
  round, what went wrong) and the provider scorecard go to Lore, and the manager
  offers to turn a repeated problem into a gotcha page.
- **The team's own `parallel-run` rule** is read first and followed where it
  differs from the plugin's defaults.

Two things work without Lore. The **scorecard** lives in
`.playmaker/scorecard.json` and fills on its own as tasks merge or get parked,
so `/sintese-playmaker:scorecard` and the provider suggestions in the offer use
it either way. And when a session ends mid-run, the next one in that repository
**is told the run is unfinished** and how to resume it; with Lore, the manager
can also leave a handoff.

The scripts do the deterministic part (`board recall`, `context`, `page`,
`retro`, `scorecard`) and print what to write; only the manager agent calls
Lore. The details are in
[`skills/plan/references/coordination.md`](skills/plan/references/coordination.md).

## Known limits

- **Gates in a fresh worktree.** Gates run in a newly created worktree, so they
  must include installing dependencies (for example `npm ci && npm test`).
  Without it, every integration fails. `/sintese-playmaker:doctor --gates`
  shows this before the first run.
- **No board writes during `wait`.** Where there is no monitor and the manager
  waits with `board wait`, do not run `integrate`, `start` or `set` meanwhile.
  Read-only commands (`show`, `ready`, `report`) are fine.
- **Flags not yet verified in a real run**: Gemini `--approval-mode` values
  other than `auto_edit`, the quoting of Copilot `shell(...)` rules on Windows,
  and Antigravity permission rules. They are marked in `providers.md`.
- **Merge policy and autonomous mode** are followed by the manager (they are in
  the board and the skill), not enforced by the script.
- **A per-provider "unsafe" option** does not exist yet. The bypass flag is per
  task, in `extraArgs`.
- **Codex.** The skills follow the Agent Skills format and install with
  `npx playmakerlabs init`, but the hooks, the monitor and the live board are
  Claude Code only, and the Codex side has not been tested end to end.
- **The live board needs mods.** Mods load in Claude Code 2.1.287 or later, in
  a workspace you trusted. They do not load with `--safe-mode`, `--bare` or
  `disableAllHooks`, and an organization can turn them off in managed settings.
  Without them, everything else works and `/sintese-playmaker:board` shows the
  same state in the conversation.

## What the plugin runs on your machine

Nothing here reads a credential, and Playmaker has no setting that asks for one.

- **Hooks** (`hooks/hooks.json`). `SessionStart` runs `scripts/detect-agents.mjs`,
  which looks for the agent CLIs on your `PATH` (`claude`, `codex`, `gemini`,
  `agy`, `copilot`) and reads the `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`
  environment variable. It opens no file in your home folder. `PostToolUse`
  runs `scripts/task-watch.mjs` after `TaskCreate`, `TaskUpdate` and
  `TodoWrite` and counts the open tasks in the session, to decide whether to
  nudge. Neither hook changes a call or its result.
- **Monitor** (`monitors/monitors.json`). `scripts/board.mjs watch` runs in the
  background, reads `.playmaker/` in the repository and prints one line per
  delivery or failure. It never writes.
- **The live board mod** (`hooks/panel.js`). It reads `.playmaker/` and draws a
  pane and one line above the prompt. It registers one command, `/playmaker`,
  and handles only that one: its `command.run` hook answers `/playmaker` and
  passes every other command through untouched. The buttons in the pane run
  Playmaker's own commands, as if you had typed them, and only those:
  `/sintese-playmaker:plan` (Plan), `:go` (Go), `:stop` (Stop), `:board`
  (Report), `:merge` (Merge or Open PR), `:retry` (Retry) and `:done` (Done).
  Each runs when you press its button, never by itself.
- **GitHub.** Only in pull request mode, and only when you approved it for the
  run, the manager calls `gh` to push a task's branch and open a pull request.
  `gh` uses the login you already have; Playmaker does not read, copy or store
  it. `/sintese-playmaker:doctor` checks that `gh` is installed, not that it is
  logged in.
- **The icon** (`.claude-plugin/icon.png`) is a static 1024 px PNG for the
  plugin listing. No script opens it. `tooling/make_icon.py` redraws it and is
  not part of the package.

## Tests

```bash
npm test             # the CLI: init, passthrough, help, version
npm run test:e2e     # the full loop, the launcher, and what the commands stand on
```

Both run on Windows, macOS and Linux, with fake agent CLIs written in Node
(`tests/lib/fakes.mjs`). The board test runs six tasks with dependencies, a
collision and a shared file, makes a gate fail and the task get redone, and
checks that at the end everything is at `To test`, main is clean and no worktree
or branch is left. The smoke test covers the single-batch launcher, the hooks
and the validation errors. The commands test covers the monitor (one line per
delivery, never a write), `sync`, `reject`, `stop`, `retry`, a report without a
board, and the doctor with its gates and smoke checks. The memory test covers the
search words, the context in the brief, the run's page, the retrospective, the
scorecard, and the session start note about an unfinished run. The
integrations test imports a Blueprint plan written in Portuguese, runs two of
its tasks, and checks the "How to test" they carry into the list. The pull
request test uses a local bare repository as origin and a fake GitHub CLI: a
delivery becomes a PR, changes requested send it back, the next round closes the
old PR, a merge unblocks what depends on it, and red checks or a closed PR count
as a failed round. Nothing reaches GitHub.

```bash
claude plugin test          # the live board pane, with no session (tests/panel.test.ts)
claude plugin validate .    # the manifest and the hooks module, as Claude Code reads them
```

CI runs them on every change, with Linux, macOS 26 Intel and Windows coverage;
CLI/unit checks use Node 22 and 24. Duplicate branch/PR runs are cancelled.

## Layout

```
.claude-plugin/plugin.json          manifest and options
hooks/hooks.json                    SessionStart and PostToolUse, and the live board's module
hooks/panel.js                      the live board: pane, line above the prompt, /playmaker
monitors/monitors.json              the monitor that announces deliveries
agents/reviewer.md                  reviews a delivery against its brief before the merge
skills/plan/                        when to offer, how to offer, how to build the board
skills/plan/references/             board, brief, providers, coordination and Lore
skills/go/                          the manager loop
skills/board, merge, retry, park, totest, done, stop, scorecard, doctor/   the commands
scripts/board.mjs                   board: ready, start, sync, watch, integrate, reject, retry, stop, report
scripts/doctor.mjs                  setup checks, gates in a fresh worktree, smoke test per CLI
scripts/spawn.mjs                   worker supervisor and single-batch launcher
scripts/status.mjs                  worker state and file overlap
scripts/detect-agents.mjs           detects installed CLIs
scripts/task-watch.mjs              counts open tasks and gives the nudge
scripts/lib/model.mjs               board defaults, collisions and the ready set, shared with the pane
scripts/lib/report.mjs              search words, the run's page, retrospective, scorecard, to-test list
scripts/lib/blueprint.mjs           reads a Blueprint plan and its specs
scripts/lib/handoff.mjs             design preparation, preflight and specialist provenance
scripts/lib/pr.mjs                  pull requests through the GitHub CLI
scripts/lib/launch.mjs              worktree, brief and start of each worker
scripts/lib/providers.mjs           how each CLI is started
cli/playmaker.mjs                   the npm CLI: init and the scripts above
tests/                              end-to-end and CLI tests
evals/                              public cases, opt-in live runner and dated validation receipts
tooling/make_icon.py                draws .claude-plugin/icon.png (not part of the product)
```

## Inspirations and design references

| Reference | Influence on Playmaker |
|---|---|
| [Elephant/Goldfish Model](https://github.com/google/elephant-goldfish-model) | Context-rich authoring paired with fresh-context comprehension reviews that expose unstated assumptions. |
| [Google Antigravity subagents](https://antigravity.google/docs/subagents/) | Delegation by specialist method and required tools, including browser verification; useful specialization must be measured. |
| [T3 Code architecture](https://github.com/pingdotgg/t3code/blob/main/docs/internals/01_architecture.md) | Clear ownership of execution, durable state and provider adapters; orchestration reads capabilities at the boundary. |
| [Anthropic: Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) | Repeated trials, environment outcomes, calibrated grading and explicit inspection of failures. |
| [Blueprint](https://github.com/sinteselabs/Blueprint) | Task specifications, stable acceptance criteria and design-review standards, with explicit handoff into execution. |

These references inform the design. The implementations, supported boundaries
and validation evidence for Playmaker are documented in this repository. A
specialist role is a method, a tool configuration and an evaluated result.

## License

[MIT](LICENSE), by Síntese Labs.
