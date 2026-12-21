#!/usr/bin/env node
// The manager's board: tasks, dependencies, collision-free batches, worker lifecycle and integration.
// It is the deterministic half of a parallel run: what can start, what collides, what merged.
// Judgement (is the diff good, what to tell the user) stays with the manager agent.
//
//   board.mjs validate
//   board.mjs show [--json]
//   board.mjs ready [--json]                 ready set and the batch that could start now
//   board.mjs start [--dry-run]              start the batch (one worktree + branch + worker per task)
//   board.mjs wait [--timeout-min N]         block until a worker delivers or fails (run it in the background)
//   board.mjs integrate <task> [--no-merge]  rebase on base, run gates, fast-forward merge, clean up
//   board.mjs set <task> <status> [--note T] [--confirmed-by-user]
//   board.mjs report [--json]
//   board.mjs sync                           fold finished workers into the board, print what changed
//   board.mjs watch                          never exits: one line per delivery or failure (the plugin's monitor)
//   board.mjs stop [task...]                 stop running workers, remove their worktrees and branches
//   board.mjs retry <task> [--note T]        re-arm a parked or failed task, with a fresh attempt count
//   board.mjs reject <task> --note T         send a delivered task back for rework, with the reason
//   board.mjs recall [task...]               words to search project memory with, per task (default: the batch)
//   board.mjs context <task> --file F        what the project already knows, added to the task's next brief
//   board.mjs page                           the run's page for project memory, as JSON
//   board.mjs retro [--json]                 what happened in the run, per task
//   board.mjs scorecard [--json]             how each provider has done in this repository
//   board.mjs import <plan.md> [--write] [--provider id]   a draft board from a Blueprint plan and its specs
//   board.mjs howto <task> --file F          set how to test a task (integrate takes it from the report)
//   board.mjs totest [--json]                everything at To test, with how to test each
//   board.mjs challenge <task> [--provider id] [--model M]   another provider reviews a delivery and tries to break it
//   board.mjs quota [--clear id]             providers paused because they ran out of quota
//
// Board file: <repo>/.playmaker/board.json, format in skills/plan/references/board.md
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeWorker, removeWorktree, startWorker, checkFree, ID_RE } from './lib/launch.mjs';
import { PROVIDER_IDS, PROVIDERS } from './lib/providers.mjs';
import { STATUSES, challenging, computeReady, withDefaults } from './lib/model.mjs';
import { applyRung, challengeBrief, ladderOf, maxRounds, nextRung, parseOutcome } from './lib/outcome.mjs';
import { workerIdFor } from './lib/identity.mjs';
import { acquireLock, unlockAbandoned, withLock } from './lib/lock.mjs';
import { blueprintRecord, deliveryDesignIssues, gatesFor, guarded, preflight, prepareBoard, resolveNeeds, sourceRef, specialistContract, taskBrief } from './lib/handoff.mjs';
import { validateContract } from './lib/specialists.mjs';
import { howToTestFrom, recallTerms, retro, runPage, scoreEntry, scoreSummary, toTestList } from './lib/report.mjs';
import { idFromSpec, parsePlan, specSituation } from './lib/blueprint.mjs';
import { closePr, ghInstalled, openPr, prSetback, prState } from './lib/pr.mjs';
import { git, killTree, pidAlive, readJson, repoRoot, tryGit, writeJsonAtomic } from './lib/util.mjs';
import { commandLine, stamp } from './spawn.mjs';

const MAX_ATTEMPTS = 2;

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
const flag = (name) => rest.includes(name);
const flagValue = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--note', '--timeout-min', '--file', '--provider', '--model', '--clear', '--role', '--id', '--out'].includes(rest[i - 1])));

function die(message, code = 1) {
  process.stderr.write(`playmaker: ${message}\n`);
  process.exit(code);
}

/** True when this folder or one above it holds a `.git`. Costs no process, so it can be polled. */
function gitAbove(dir) {
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

let root = repoRoot();
if (!root) {
  if (cmd === 'report') {
    console.log('Not inside a git repository, so there is no Playmaker board here.');
    process.exit(0);
  }
  if (cmd !== 'watch') die('run this from the main worktree of a git repository.');
  // The monitor starts in every session, git repository or not, and it must not exit: Claude Code
  // reports a monitor that ends as a background event, which wakes the agent for nothing, and a
  // `git init` later in the session would find nobody watching. So it waits for a repository.
  while (!root) {
    await new Promise((r) => setTimeout(r, 5000));
    if (gitAbove(process.cwd())) root = repoRoot();
  }
}
const boardFile = path.join(root, '.playmaker', 'board.json');
// Outlives every run: one entry per task that merged or was parked, for the provider scorecard.
const scoreFile = path.join(root, '.playmaker', 'scorecard.json');

// ---------------------------------------------------------------- model

function load() {
  const b = readJson(boardFile);
  if (!b) die(`no board at ${boardFile}. Write it first (format: skills/plan/references/board.md).`);
  return withDefaults(b);
}

const save = (b) => writeJsonAtomic(boardFile, b);

function checkPreparation(b, base) {
  const report = preflight(root, b, { base });
  for (const task of b.tasks) task.preflight = report.tasks.find((r) => r.id === task.id);
  return report;
}

// With "integration": "pr", work merges on the remote: branch from and rebase onto origin/<base>.
const prMode = (b) => b.integration === 'pr';
function baseRef(b) {
  if (!prMode(b)) return b.base;
  tryGit(root, 'fetch', '-q', 'origin', b.base);
  return tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b.base}`) ? `origin/${b.base}` : b.base;
}

function keepHowToTest(b, t) {
  if (t.howToTest || !t.worker) return;
  if (t.outcome?.howToTest) {
    t.howToTest = t.outcome.howToTest;
    return;
  }
  try {
    t.howToTest = howToTestFrom(fs.readFileSync(path.join(root, '.playmaker', 'runs', b.run, t.worker, 'result.md'), 'utf8')) || undefined;
  } catch {
    // no report: the manager can still set it with `board howto`
  }
}

function validate(b) {
  const problems = [];
  if (!Array.isArray(b.tasks) || b.tasks.length === 0) return ['board needs a non-empty "tasks" array.'];
  if (!tryGit(root, 'rev-parse', '--verify', b.base)) problems.push(`base "${b.base}" is not a branch or commit.`);
  if (!Number.isInteger(b.cap) || b.cap < 1 || b.cap > 8) problems.push('cap must be an integer from 1 to 8.');
  if (!['merge', 'pr'].includes(b.integration)) problems.push(`integration must be "merge" or "pr", not "${b.integration}".`);
  const ids = new Set();
  if (!Number.isFinite(b.quotaPauseMin) || b.quotaPauseMin <= 0) problems.push('"quotaPauseMin" must be a positive number.');
  for (const t of b.tasks) {
    if (!ID_RE.test(t.id || '')) problems.push(`task id "${t.id}" is invalid. Use lowercase letters, digits and dashes.`);
    else if (/-r\d+$/.test(t.id)) problems.push(`task id "${t.id}" ends in -rN, which is reserved for retries.`);
    if (ids.has(t.id)) problems.push(`duplicate task id "${t.id}".`);
    ids.add(t.id);
    if (!PROVIDER_IDS.includes(t.provider)) problems.push(`task "${t.id}": unknown provider "${t.provider}". Known: ${PROVIDER_IDS.join(', ')}.`);
    if (!t.brief || !String(t.brief).trim()) problems.push(`task "${t.id}": empty brief.`);
    if (!STATUSES.includes(t.status)) problems.push(`task "${t.id}": unknown status "${t.status}".`);
    if (!t.owns.length) problems.push(`task "${t.id}": "owns" is empty. Name the files or folders it edits so collisions can be checked.`);
    for (const s of t.shared) if (!b.sharedFiles.includes(s)) problems.push(`task "${t.id}": shared file "${s}" is not in board.sharedFiles.`);
    if (t.escalation !== undefined && !Array.isArray(t.escalation)) problems.push(`task "${t.id}": "escalation" must be a list of steps.`);
    for (const step of Array.isArray(t.escalation) ? t.escalation : []) {
      if (!PROVIDER_IDS.includes(step?.provider)) problems.push(`task "${t.id}": escalation step with unknown provider "${step?.provider}".`);
    }
    if (t.challenge !== undefined && t.challenge !== false) {
      const c = t.challenge === true ? {} : t.challenge;
      if (!c || typeof c !== 'object') problems.push(`task "${t.id}": "challenge" is true, false or { "provider": ... }.`);
      else if (c.provider !== undefined && !PROVIDER_IDS.includes(c.provider)) problems.push(`task "${t.id}": challenge with unknown provider "${c.provider}".`);
    }
  }
  if (b.escalation !== undefined && !Array.isArray(b.escalation)) problems.push('"escalation" must be a list of steps, such as [{ "provider": "claude" }].');
  for (const step of Array.isArray(b.escalation) ? b.escalation : []) {
    if (!PROVIDER_IDS.includes(step?.provider)) problems.push(`escalation step with unknown provider "${step?.provider}". Known: ${PROVIDER_IDS.join(', ')}.`);
  }
  if (b.loreRule !== undefined && !(b.loreRule && typeof b.loreRule.path === 'string' && b.loreRule.path)) {
    problems.push('"loreRule" names the Lore page of the parallel-run rule: { "workspace": ..., "project": ..., "path": "_rules/parallel-run.md" }.');
  }
  for (const t of b.tasks) {
    for (const d of t.deps) {
      if (!ids.has(d)) problems.push(`task "${t.id}": depends on unknown task "${d}".`);
      if (d === t.id) problems.push(`task "${t.id}": depends on itself.`);
    }
  }
  // cycles
  const byId = new Map(b.tasks.map((t) => [t.id, t]));
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      problems.push(`dependency cycle: ${[...trail, id].join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const d of byId.get(id)?.deps || []) if (byId.has(d)) visit(d, [...trail, id]);
    state.set(id, 2);
  };
  for (const t of b.tasks) visit(t.id, []);
  return problems;
}

function recordScore(b, t, outcome) {
  const scores = readJson(scoreFile, { entries: {} });
  scores.entries[`${b.run}/${t.id}`] = scoreEntry(b, t, outcome, new Date().toISOString());
  writeJsonAtomic(scoreFile, scores);
}

/** A failed round: counted, and the next one runs on the next step of the escalation ladder, if any. */
function failTask(b, t, reason) {
  t.attempts += 1;
  t.feedback = reason;
  t.status = t.attempts >= maxRounds(b, t, MAX_ATTEMPTS) ? 'refix' : 'rework';
  t.history.push({ at: new Date().toISOString(), event: 'failed', status: t.status, reason: reason.slice(0, 500) });
  dropChallenger(t);
  if (t.status === 'refix') {
    recordScore(b, t, 'parked');
    return;
  }
  const next = nextRung(b, t, Date.now(), b.exhausted);
  if (next) {
    const { from, to } = applyRung(t, next);
    t.history.push({ at: new Date().toISOString(), event: 'escalated', from, to });
  }
}

/** Out of quota: nothing is counted. The provider pauses, and the task moves to a step whose provider has quota, or waits. */
function quotaPause(b, t, line) {
  const until = new Date(Date.now() + b.quotaPauseMin * 60000).toISOString();
  b.exhausted[t.provider] = until;
  const from = t.provider;
  t.status = 'rework';
  t.feedback = `The previous worker (${from}) ran out of quota before it finished. Whatever it committed is on your branch: continue from there.${t.feedback ? `\n\n${t.feedback}` : ''}`;
  t.history.push({ at: new Date().toISOString(), event: 'quota', provider: from, until, line });
  const next = nextRung(b, t, Date.now(), b.exhausted);
  if (next) {
    const moved = applyRung(t, next);
    t.history.push({ at: new Date().toISOString(), event: 'rerouted', ...moved });
    return { provider: from, until, movedTo: t.provider };
  }
  return { provider: from, until };
}

/** Forget a challenger: stop it if it still runs, and delete its worktree and branch (its commits are never kept). */
function dropChallenger(t) {
  const c = t.challenger;
  if (!c) return;
  if (!c.verdict && c.run) {
    const st = readJson(path.join(root, '.playmaker', 'runs', c.run, c.worker, 'status.json'));
    if (st?.supervisorPid && pidAlive(st.supervisorPid)) killTree(st.supervisorPid);
    if (st?.pid && pidAlive(st.pid)) killTree(st.pid);
  }
  if (c.worktree) removeWorktree(root, c.worktree);
  if (c.branch) tryGit(root, 'branch', '-D', c.branch);
  if (c.verdict) t.lastChallenge = { ...c };
  delete t.challenger;
}

/** Fold worker outcomes into the board. Returns what changed. */
function sync(b) {
  const out = { changed: false, delivered: [], failed: [], blocked: [], quota: [], warnings: [], challenged: [] };
  const finished = (dir) => {
    const st = readJson(path.join(dir, 'status.json'));
    if (!st) return null;
    let state = st.state;
    if (state === 'queued') {
      const worker = readJson(path.join(dir, 'worker.json'));
      if (worker?.createdAt && Date.now() - Date.parse(worker.createdAt) > 30000) state = 'stale';
    }
    if (state === 'running' && !pidAlive(st.supervisorPid)) state = 'stale';
    return ['queued', 'running'].includes(state) ? null : { ...st, state };
  };
  const outcomeIn = (dir) => {
    try {
      return parseOutcome(fs.readFileSync(path.join(dir, 'result.md'), 'utf8'));
    } catch {
      return null;
    }
  };
  for (const t of b.tasks) {
    if (t.status !== 'in_progress' || !t.worker) continue;
    const dir = path.join(root, '.playmaker', 'runs', b.run, t.worker);
    const st = finished(dir);
    if (!st) continue;

    out.changed = true;
    const delivered = st.state === 'done' && st.filesChanged > 0;
    t.outcome = outcomeIn(dir) || undefined;
    t.denied = st.denied?.length ? st.denied : undefined;
    const now = new Date().toISOString();
    if (st.quota && !delivered) {
      out.quota.push({ id: t.id, ...quotaPause(b, t, st.quota) });
    } else if (t.outcome?.status === 'blocked') {
      // The worker stopped instead of improvising: the brief needs the manager, not another round.
      t.status = 'refix';
      t.head = st.head;
      t.feedback = `The worker stopped and said it is blocked: ${t.outcome.blockedBy || 'no reason given'}`;
      t.history.push({ at: now, event: 'blocked', worker: t.worker, blockedBy: t.outcome.blockedBy });
      out.blocked.push({ id: t.id, blockedBy: t.outcome.blockedBy });
    } else if (['stale', 'error'].includes(st.state)) {
      t.status = 'refix';
      t.feedback = `Infrastructure failure: worker ${t.worker} ended as ${st.state}. Inspect its log and retained worktree before retrying. This did not count as an implementation failure.`;
      t.history.push({ at: now, event: 'infrastructure-failure', worker: t.worker, state: st.state });
      out.failed.push({ id: t.id, reason: t.feedback, status: t.status, failureKind: 'infrastructure' });
    } else if (delivered) {
      t.status = 'delivered';
      t.head = st.head;
      t.facts = { ...(t.facts || {}), implemented: { commit: st.head, at: now } };
      t.history.push({ at: now, event: 'delivered', worker: t.worker, head: st.head });
      out.delivered.push(t.id);
      if (t.denied) out.warnings.push({ id: t.id, denied: t.denied });
    } else {
      const why =
        st.state === 'done'
          ? 'the worker finished without committing any change'
          : `worker ${t.worker} ended as "${st.state}"${st.error ? `: ${st.error}` : ''}${st.commitError ? ` (commit error: ${st.commitError})` : ''}`;
      const denied = t.denied ? `\nActions it was denied: ${t.denied.join(' | ')}` : '';
      failTask(b, t, `${why}. See ${path.join(dir, 'log.txt')}${denied}`);
      out.failed.push({ id: t.id, reason: t.feedback, status: t.status, provider: t.provider });
    }
  }
  // Challengers: a verdict on a delivery, from another provider. Their branch is never kept.
  for (const t of b.tasks) {
    if (!challenging(t)) continue;
    const c = t.challenger;
    const dir = path.join(root, '.playmaker', 'runs', c.run, c.worker);
    const st = finished(dir);
    if (!st) continue;
    out.changed = true;
    const o = outcomeIn(dir);
    const incomplete = Boolean(o?.findings.length || o?.notDone.length);
    c.verdict = st.quota || st.state !== 'done' || st.denied?.length ? 'unclear' : o?.status === 'pass' && !incomplete ? 'pass' : o?.status === 'fail' || incomplete ? 'fail' : 'unclear';
    c.findings = o?.findings?.length ? o.findings : o?.notDone || [];
    if (c.verdict === 'unclear') c.findings = [st.quota ? `the challenger ran out of quota: ${st.quota}` : `no verdict in the report (ended as "${st.state}"). See ${path.join(dir, 'result.md')}`, ...c.findings];
    c.report = path.join(dir, 'result.md');
    removeWorktree(root, c.worktree);
    tryGit(root, 'branch', '-D', c.branch);
    delete c.worktree;
    t.history.push({ at: new Date().toISOString(), event: 'challenged', provider: c.provider, verdict: c.verdict });
    out.challenged.push({ id: t.id, verdict: c.verdict, provider: c.provider, findings: c.findings });
  }
  // Pull requests: merged on the remote, or sent back by a review, a closed PR or red checks.
  out.merged = [];
  for (const t of b.tasks) {
    if (t.status !== 'in_review' || !t.pr?.url) continue;
    const s = prState(t.pr.url, root);
    if (!s) continue;
    const setback = prSetback(s);
    if (s.state === 'MERGED') {
      out.changed = true;
      t.status = 'to_test';
      t.merged = s.mergeCommit;
      t.pr.state = 'MERGED';
      t.facts = { ...(t.facts || {}), integrated: { commit: t.merged, at: new Date().toISOString(), pr: t.pr.url } };
      t.history.push({ at: new Date().toISOString(), event: 'merged', commit: t.merged, pr: t.pr.url });
      recordScore(b, t, 'merged');
      for (const br of t.branches) tryGit(root, 'branch', '-D', br);
      out.merged.push(t.id);
    } else if (setback) {
      out.changed = true;
      failTask(b, t, `${setback} (${t.pr.url})`);
      out.failed.push({ id: t.id, reason: t.feedback, status: t.status });
    }
  }
  return out;
}

const tail = (s, n = 4000) => (s.length > n ? `...${s.slice(-n)}` : s);

// ---------------------------------------------------------------- commands

function cmdValidate() {
  const problems = validate(load());
  if (problems.length) {
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
  console.log('Board is valid.');
}

function cmdShow() {
  const b = load();
  checkPreparation(b);
  if (flag('--json')) return console.log(JSON.stringify(b, null, 2));
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`base ${b.base}  cap ${b.cap}  gates ${b.gates.length}  run ${b.run || '-'}`);
  console.log(`${pad('TASK', 20)}${pad('STATUS', 13)}${pad('PROVIDER', 10)}${pad('ROUND', 6)}DEPS`);
  for (const t of b.tasks) console.log(`${pad(t.id, 20)}${pad(t.status, 13)}${pad(t.provider, 10)}${pad(t.round, 6)}${t.deps.join(',') || '-'}`);
}

function cmdReady() {
  const b = load();
  const problems = validate(b);
  if (problems.length) die(`board is invalid:\n- ${problems.join('\n- ')}`);
  checkPreparation(b);
  const r = computeReady(b);
  if (flag('--json')) return console.log(JSON.stringify(r, null, 2));
  console.log(`running: ${r.running.join(', ') || '-'}`);
  console.log(`batch:   ${r.batch.join(', ') || '-'}`);
  for (const x of r.blocked) console.log(`held:    ${x.id}  (${x.why})`);
}

async function cmdStart() {
  const b = load();
  if (b.tasks.some((t) => t.launchIntent)) die('an acknowledged launch needs reconciliation; run board recover before starting more work.', 2);
  const problems = validate(b);
  if (problems.length) die(`board is invalid:\n- ${problems.join('\n- ')}`);
  if (sync(b).changed) save(b);
  const base = baseRef(b);
  const preparation = checkPreparation(b, base);
  const { batch } = computeReady(b);
  if (!batch.length) {
    const held = preparation.tasks.filter((p) => !p.ok && ['not_started', 'rework'].includes(b.tasks.find((t) => t.id === p.id)?.status));
    if (held.length) die(`Blueprint preparation blocks execution:\n${held.map((p) => `- ${p.id}: ${p.issues.map((i) => i.message).join('; ')}`).join('\n')}`, 2);
    console.log('Nothing can start right now.');
    return;
  }
  const run = b.run || stamp('b');
  const byId = new Map(b.tasks.map((t) => [t.id, t]));
  const plans = batch.map((id) => {
    const t = byId.get(id);
    const round = t.round + 1;
    const workerId = workerIdFor(t.id, round === 1 ? '' : `-r${round}`);
    const prevBranch = t.branch && tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}`) ? t.branch : null;
    const retry = round > 1 && t.feedback;
    const brief =
      t.brief +
      (t.instructions ? `\n\n## Manager instructions\n${t.instructions}\n` : '') +
      (t.context ? `\n\n## What this project already knows\nFrom the project's memory, picked for this task. Follow it where it applies.\n\n${t.context.trim()}\n` : '') +
      (retry
        ? `\n\n## Previous attempt failed integration\n${t.feedback}\n\nYour branch already contains the commits of that attempt. Fix what is described above, keep the rest. If the failure was a rebase conflict, run "git rebase ${b.base}" in your worktree and resolve it.\n`
        : '');
    const w = makeWorker(root, {
      run,
      id: workerId,
      provider: t.provider,
      brief,
      model: t.model,
      allow: t.allow,
      extraArgs: t.extraArgs,
      timeoutMin: t.timeoutMin || b.timeoutMin,
      startPoint: round > 1 && prevBranch ? prevBranch : base,
    });
    return { t, w, round };
  });

  for (const { t, w } of plans) {
    console.log(`- ${t.id}${w.id !== t.id ? ` (round ${w.id.split('-r').pop()})` : ''}: ${PROVIDERS[t.provider].label}${w.installed ? '' : '  (NOT FOUND ON PATH)'}`);
    console.log(`    branch    ${w.branch}`);
    console.log(`    worktree  ${w.worktree}`);
    console.log(`    command   ${commandLine(w.command, w.args)}`);
  }
  if (flag('--dry-run')) return console.log('\nDry run only. Nothing was started.');
  const missing = plans.filter((p) => !p.w.installed);
  if (missing.length) die(`not installed: ${missing.map((p) => `${p.t.id} (${p.t.provider})`).join(', ')}.`);

  for (const { t, w, round } of plans) {
    if (round > 1 && t.worktree) removeWorktree(root, t.worktree);
    checkFree(root, w);
  }
  b.run = run;
  for (const { t, w, round } of plans) {
    // Persist acknowledged intent before starting an external process. Recover never launches it twice.
    t.launchIntent = { worker: w.id, branch: w.branch, worktree: w.worktree, round, at: new Date().toISOString() };
    save(b);
    startWorker(root, w, { gates: gatesFor(b, t), lore: b.lore === true });
    t.status = 'in_progress';
    t.worker = w.id;
    t.round = round;
    t.branch = w.branch;
    t.worktree = w.worktree;
    t.branches.push(w.branch);
    delete t.launchIntent;
    t.history.push({ at: new Date().toISOString(), event: 'started', worker: w.id, provider: t.provider, model: t.model });
    save(b);
  }
  console.log(`\nStarted ${plans.length} worker(s). Wait for deliveries with:\n  node "${process.argv[1]}" wait`);
  if (flag('--foreground')) {
    release();
    // On Windows a containing Job Object may own detached children. Holding this launcher open
    // avoids relying on detachment; the host must keep this foreground command alive.
    console.log('Keeping the launcher alive. Run sync/integrate from a separate command.');
    while (plans.some(({ w }) => {
      const s = readJson(path.join(w.workerDir, 'status.json'));
      if (s?.state === 'running') return pidAlive(s.supervisorPid);
      return (!s || s.state === 'queued') && Date.now() - Date.parse(readJson(path.join(w.workerDir, 'worker.json'))?.createdAt || 0) < 30000;
    })) await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function cmdWait() {
  const timeoutMin = Number(flagValue('--timeout-min')) || 120;
  const deadline = Date.now() + timeoutMin * 60000;
  const seen = { failed: [], blocked: [], quota: [], warnings: [], challenged: [] };
  const some = (list) => (list.length ? list : undefined);
  for (;;) {
    const { b, ch } = withLock(`${boardFile}.lock`, () => {
      const b = load();
      const ch = sync(b);
      if (ch.changed) save(b);
      return { b, ch };
    });
    for (const k of Object.keys(seen)) seen[k].push(...ch[k]);
    const running = b.tasks.filter((t) => t.status === 'in_progress').map((t) => t.id);
    const underChallenge = b.tasks.filter(challenging).map((t) => t.id);
    // A delivery under challenge waits for its verdict before the manager looks at it.
    const delivered = b.tasks.filter((t) => t.status === 'delivered' && !challenging(t)).map((t) => t.id);
    const timedOut = Date.now() > deadline;
    const news = seen.failed.length || seen.blocked.length || seen.quota.length || seen.challenged.length;
    if (delivered.length || news || (running.length === 0 && underChallenge.length === 0) || timedOut) {
      console.log(
        JSON.stringify(
          {
            delivered,
            failed: seen.failed,
            blocked: some(seen.blocked),
            quota: some(seen.quota),
            challenged: some(seen.challenged),
            warnings: some(seen.warnings),
            running,
            challenging: some(underChallenge),
            timedOut: timedOut || undefined,
          },
          null,
          2
        )
      );
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function runGate(gate, cwd) {
  const res = spawnSync(gate, { cwd, shell: true, encoding: 'utf8', timeout: 10 * 60 * 1000, windowsHide: true });
  return { ok: res.status === 0, output: `${res.stdout || ''}${res.stderr || ''}`.trim(), status: res.status, signal: res.signal };
}

function cmdIntegrate() {
  const id = positional[0];
  if (!id) die('usage: integrate <task> [--no-merge]');
  const b = load();
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  if (t.status !== 'delivered') die(`task "${id}" is "${t.status}", not "delivered".`, 2);
  if (challenging(t)) die(`task "${id}" is being challenged by ${t.challenger.provider}. Wait for its verdict (board wait), or stop it with: board stop ${id}`, 2);
  if ((t.challenge || t.challenger) && t.challenger?.verdict !== 'pass') die(`task "${id}" needs a passing challenge before integration. Run: board challenge ${id}`, 2);
  if (guarded(b, t)) {
    const eligibility = checkPreparation(b).tasks.find((p) => p.id === id);
    if (!eligibility.ok) die(`design preparation is no longer valid: ${eligibility.issues.map((i) => i.message).join('; ')}`, 2);
    const issues = deliveryDesignIssues(t.worktree, t);
    if (issues.length) die(`${issues.join('; ')}; obtain a fresh design review before integration.`, 2);
  }

  if (!prMode(b)) {
    const current = tryGit(root, 'branch', '--show-current');
    if (current !== b.base) die(`the main worktree is on "${current}", not on base "${b.base}". Switch it first.`, 2);
    if (git(root, 'status', '--porcelain')) die('the main worktree has uncommitted changes. Commit or stash them first.', 2);
  } else if (!ghInstalled()) {
    die('this board opens pull requests ("integration": "pr"), and the GitHub CLI (gh) is not installed.', 4);
  }

  const fail = (stage, detail) => {
    failTask(b, t, `${stage}\n${tail(detail)}`);
    save(b);
    console.log(JSON.stringify({ task: id, ok: false, stage, status: t.status, attempts: t.attempts, detail: tail(detail, 2000) }, null, 2));
    process.exit(3);
  };

  // 1. rebase the worker's branch on the current base
  const base = baseRef(b);
  const reviewed = Boolean(t.challenge || t.challenger);
  const identity = () => ({ head: git(t.worktree, 'rev-parse', 'HEAD'), base: git(root, 'rev-parse', base) });
  const requireFreshReview = () => {
    if (!reviewed) return;
    const actual = identity();
    if (t.challenger?.reviewedHead !== actual.head || t.challenger?.reviewedBase !== actual.base || git(t.worktree, 'status', '--porcelain')) {
      t.challenger.verdict = 'stale';
      t.head = actual.head;
      t.history.push({ at: new Date().toISOString(), event: 'review-invalidated', ...actual });
      save(b);
      die(`review of "${id}" is stale: code or base changed. Run: board challenge ${id}`, 2);
    }
  };
  requireFreshReview();
  const rebase = spawnSync('git', ['rebase', base], { cwd: t.worktree, encoding: 'utf8' });
  if (rebase.status !== 0) {
    spawnSync('git', ['rebase', '--abort'], { cwd: t.worktree });
    fail(`rebase onto ${base} failed`, `${rebase.stdout || ''}${rebase.stderr || ''}`);
  }

  // 2. gates, run by the manager, never taken from the worker's word
  const gateResults = [];
  for (const gate of gatesFor(b, t)) {
    const r = runGate(gate, t.worktree);
    gateResults.push({ gate, ok: r.ok });
    if (!r.ok) fail(`gate failed: ${gate}`, r.output || `exit ${r.status} ${r.signal || ''}`);
  }
  requireFreshReview();
  if (guarded(b, t)) {
    const issues = deliveryDesignIssues(t.worktree, t);
    if (issues.length) die(`${issues.join('; ')} after rebase/gates; obtain a fresh design review before integration.`, 2);
  }
  t.facts = { ...(t.facts || {}), verified: { commit: git(t.worktree, 'rev-parse', 'HEAD'), base: git(root, 'rev-parse', base), at: new Date().toISOString(), gates: gateResults, review: t.challenger ? { ...t.challenger } : undefined } };
  save(b);

  if (flag('--no-merge')) {
    console.log(JSON.stringify({ task: id, ok: true, merged: false, gates: gateResults }, null, 2));
    return;
  }

  // 3a. pull request mode: push the branch and open a PR; the merge happens on the remote
  if (prMode(b)) {
    // A problem here is not the worker's: the task stays delivered and nothing is counted.
    const push = spawnSync('git', ['push', '-u', 'origin', t.branch], { cwd: t.worktree, encoding: 'utf8' });
    if (push.status !== 0) die(`could not push ${t.branch} to origin:\n${tail(`${push.stdout || ''}${push.stderr || ''}`, 2000)}`, 4);
    keepHowToTest(b, t);
    const label = PROVIDERS[t.provider]?.label || t.provider;
    const body = [
      `Task \`${t.id}\` of Playmaker run \`${b.run}\`, delivered by ${label}. The manager rebased it on \`${b.base}\` and ran the gates${gatesFor(b, t).length ? `: ${gatesFor(b, t).map((g) => `\`${g}\``).join(', ')}` : ' (none set)'}.`,
      '',
      '## How to test',
      '',
      t.howToTest || 'The delivery said nothing about how to test it.',
      '',
      '<details><summary>The task as the worker got it</summary>',
      '',
      t.brief,
      '',
      '</details>',
    ].join('\n');
    const bodyFile = path.join(root, '.playmaker', 'runs', b.run, t.worker, 'pr.md');
    fs.writeFileSync(bodyFile, body);
    const previous = t.pr?.url && t.pr.state !== 'MERGED' ? t.pr.url : null;
    const pr = openPr({ cwd: t.worktree, base: b.base, head: t.branch, title: t.title || t.id, bodyFile });
    if (pr.error) die(`could not open the pull request:\n${tail(pr.error, 2000)}`, 4);
    if (previous) closePr(previous, `Superseded by round ${t.round}: ${pr.url}`, root);
    t.status = 'in_review';
    t.pr = { url: pr.url, branch: t.branch, state: 'OPEN' };
    t.history.push({ at: new Date().toISOString(), event: 'pr-opened', pr: pr.url });
    removeWorktree(root, t.worktree);
    save(b);
    console.log(JSON.stringify({ task: id, ok: true, merged: false, pr: pr.url, status: t.status, gates: gateResults }, null, 2));
    return;
  }

  // 3. fast-forward merge, never force
  const merge = spawnSync('git', ['merge', '--ff-only', t.branch], { cwd: root, encoding: 'utf8' });
  if (merge.status !== 0) fail('fast-forward merge failed', `${merge.stdout || ''}${merge.stderr || ''}`);

  t.status = 'to_test';
  t.merged = git(root, 'rev-parse', 'HEAD');
  t.facts.integrated = { commit: t.merged, at: new Date().toISOString() };
  dropChallenger(t);
  t.history.push({ at: new Date().toISOString(), event: 'merged', commit: t.merged });
  recordScore(b, t, 'merged');
  keepHowToTest(b, t);
  removeWorktree(root, t.worktree);
  for (const br of t.branches) tryGit(root, 'branch', '-D', br);
  save(b);
  console.log(JSON.stringify({ task: id, ok: true, merged: true, commit: t.merged, status: t.status, gates: gateResults }, null, 2));
}

function cmdSync() {
  const b = load();
  const ch = sync(b);
  if (ch.changed) save(b);
  const some = (list) => (list.length ? list : undefined);
  console.log(JSON.stringify({ delivered: ch.delivered, merged: ch.merged, failed: ch.failed, blocked: some(ch.blocked), quota: some(ch.quota), challenged: some(ch.challenged), warnings: some(ch.warnings) }, null, 2));
}

const TERMINAL = ['done', 'failed', 'error', 'timeout', 'stale'];

// Statuses a finished worker can leave its task in before the manager has acted on it:
// still in progress (nobody synced yet), or already folded in by a sync.
const UNHANDLED = ['in_progress', 'delivered', 'rework', 'refix'];

/**
 * The plugin's monitor. Read-only: it never writes the board, so it cannot race `integrate` or `set`.
 * Each line it prints reaches the manager as a notification, once per worker; between events it prints nothing.
 */
async function cmdWatch() {
  const seen = new Set();
  let first = true;
  let wasRunning = false;
  let polls = 0;
  for (;;) {
    const b = readJson(boardFile);
    if (b?.run && Array.isArray(b.tasks)) {
      const lines = [];
      const running = [];
      for (const t of b.tasks) {
        if (!t.worker) continue;
        const key = `${b.run}/${t.worker}`;
        if (seen.has(key)) continue;
        const st = readJson(path.join(root, '.playmaker', 'runs', b.run, t.worker, 'status.json'));
        let state = st?.state || 'queued';
        if (state === 'running' && !pidAlive(st.supervisorPid)) state = 'stale';
        if (!TERMINAL.includes(state)) {
          if (t.status === 'in_progress') running.push(t.id);
          continue;
        }
        seen.add(key);
        // What finished before this watch started is announced only when it still waits for the manager.
        if (first || t.status === 'delivered') {
          if (t.status === 'delivered') lines.push(`Playmaker: task ${t.id} was delivered earlier and waits to be integrated.`);
          continue;
        }
        if (!UNHANDLED.includes(t.status)) continue;
        const by = PROVIDERS[t.provider]?.label || t.provider;
        const delivered = state === 'done' && st.filesChanged > 0;
        let outcome = null;
        try {
          outcome = parseOutcome(fs.readFileSync(path.join(root, '.playmaker', 'runs', b.run, t.worker, 'result.md'), 'utf8'));
        } catch {
          // no report yet
        }
        const denied = st.denied?.length ? ` It was denied: ${st.denied[0]}${st.denied.length > 1 ? ` (and ${st.denied.length - 1} more)` : ''}. Its tests may not have run.` : '';
        if (st.quota && !delivered) {
          lines.push(`Playmaker: the ${by} worker for task ${t.id} ran out of quota. Sync the board: it does not count as a failed round, and the task moves to the next step of its ladder or waits.`);
        } else if (outcome?.status === 'blocked') {
          lines.push(`Playmaker: the ${by} worker for task ${t.id} stopped, blocked: ${outcome.blockedBy || 'no reason given'}. Sync the board, fix the brief or ask the user, then retry it.`);
        } else if (delivered) {
          lines.push(`Playmaker: task ${t.id} delivered by ${by} (${st.filesChanged} file(s) changed).${denied} Review and integrate it.`);
        } else if (state === 'done') {
          lines.push(`Playmaker: the ${by} worker for task ${t.id} finished without changing anything. It counts as a failed round.`);
        } else {
          const why = st?.error ? `: ${String(st.error).split('\n')[0]}` : '';
          lines.push(`Playmaker: the ${by} worker for task ${t.id} ended as "${state}"${why}. It counts as a failed round.`);
        }
      }
      // Challengers: one line when the verdict is in.
      for (const t of b.tasks) {
        const c = t.challenger;
        if (!c?.worker || c.verdict) continue;
        const key = `${c.run}/${c.worker}`;
        if (seen.has(key)) continue;
        const st = readJson(path.join(root, '.playmaker', 'runs', c.run, c.worker, 'status.json'));
        let state = st?.state || 'queued';
        if (state === 'running' && !pidAlive(st.supervisorPid)) state = 'stale';
        if (!TERMINAL.includes(state)) {
          running.push(`${t.id} (challenge)`);
          continue;
        }
        seen.add(key);
        if (first) continue;
        lines.push(`Playmaker: the ${PROVIDERS[c.provider]?.label || c.provider} challenger of task ${t.id} has finished. Sync the board (board wait or report) to read its verdict before you integrate.`);
      }
      // Open pull requests: asked once a minute, and only when gh is there to ask.
      if (polls % 20 === 0 && ghInstalled()) {
        for (const t of b.tasks) {
          if (t.status !== 'in_review' || !t.pr?.url) continue;
          const s = prState(t.pr.url, root);
          const why = s && (s.state === 'MERGED' ? 'merged' : prSetback(s));
          if (!why || seen.has(`${t.pr.url}:${why}`)) continue;
          seen.add(`${t.pr.url}:${why}`);
          lines.push(
            why === 'merged'
              ? `Playmaker: the pull request for task ${t.id} was merged (${t.pr.url}). Sync the board: it moves to To test and unblocks what depends on it.`
              : `Playmaker: task ${t.id} goes back for another round: ${why} (${t.pr.url}). Sync the board.`
          );
        }
      }
      if (wasRunning && running.length === 0) lines.push('Playmaker: no worker is running any more. Check the board for what can start next.');
      wasRunning = running.length > 0;
      for (const line of lines) console.log(line);
    }
    first = false;
    polls += 1;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** Kill a worker's supervisor and agent, and remove its worktree and branches. The task keeps its place on the board. */
function stopTask(b, t) {
  dropChallenger(t);
  const st = t.worker ? readJson(path.join(root, '.playmaker', 'runs', b.run, t.worker, 'status.json')) : null;
  if (st?.supervisorPid && pidAlive(st.supervisorPid)) killTree(st.supervisorPid);
  if (st?.pid && pidAlive(st.pid)) killTree(st.pid);
  if (t.worktree) removeWorktree(root, t.worktree);
  for (const br of t.branches) tryGit(root, 'branch', '-D', br);
  t.history.push({ at: new Date().toISOString(), event: 'stopped', worker: t.worker });
  t.status = 'not_started';
  t.branches = [];
  delete t.worker;
  delete t.branch;
  delete t.worktree;
}

function cmdStop() {
  const b = load();
  if (sync(b).changed) save(b);
  for (const id of positional) if (!b.tasks.some((t) => t.id === id)) die(`no task "${id}".`);
  const wanted = (t) => !positional.length || positional.includes(t.id);
  const targets = b.tasks.filter((t) => t.status === 'in_progress' && wanted(t));
  for (const t of targets) stopTask(b, t);
  // A challenge alone is stopped without touching the delivery it reviews.
  const challenges = b.tasks.filter((t) => t.status !== 'in_progress' && challenging(t) && wanted(t));
  for (const t of challenges) {
    dropChallenger(t);
    t.history.push({ at: new Date().toISOString(), event: 'challenge-stopped' });
  }
  save(b);
  console.log(JSON.stringify({ stopped: targets.map((t) => t.id), challengesStopped: challenges.length ? challenges.map((t) => t.id) : undefined }, null, 2));
}

function cmdRetry() {
  const id = positional[0];
  if (!id) die('usage: retry <task> [--note text]');
  const b = load();
  if (sync(b).changed) save(b);
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  if (!['refix', 'postponed', 'rework', 'not_started'].includes(t.status)) die(`task "${id}" is "${t.status}"; retry takes a parked, postponed or failed task.`, 2);
  const note = flagValue('--note');
  const onBranch = t.branch && tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}`);
  t.status = onBranch ? 'rework' : 'not_started';
  t.attempts = 0;
  if (note) t.feedback = `Note from the user: ${note}${t.feedback ? `\n\n${t.feedback}` : ''}`;
  delete t.note;
  t.history.push({ at: new Date().toISOString(), event: 'retry', note });
  save(b);
  console.log(`${id} -> ${t.status}`);
}

function cmdReject() {
  const id = positional[0];
  const note = flagValue('--note');
  if (!id || !note) die('usage: reject <task> --note "what is wrong"');
  const b = load();
  if (sync(b).changed) save(b);
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  if (t.status !== 'delivered') die(`task "${id}" is "${t.status}", not "delivered".`, 2);
  if (challenging(t)) die(`task "${id}" is being challenged by ${t.challenger.provider}. Wait for its verdict first.`, 2);
  failTask(b, t, `Rejected in review: ${note}`);
  save(b);
  console.log(`${id} -> ${t.status}`);
}

/**
 * Start a challenger on a delivered task: a worker of another provider that reviews the branch and tries
 * to break it, without fixing anything. Its verdict comes back through `wait` and `report`.
 */
function cmdChallenge() {
  const id = positional[0];
  if (!id) die('usage: challenge <task> [--provider id] [--model M] [--dry-run]');
  const b = load();
  if (sync(b).changed) save(b);
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  if (t.status !== 'delivered') die(`task "${id}" is "${t.status}"; only a delivered task can be challenged.`, 2);
  if (challenging(t)) die(`task "${id}" is already being challenged by ${t.challenger.provider}.`, 2);
  const occupied = b.tasks.filter((x) => x.status === 'in_progress' || challenging(x)).length;
  if (occupied >= b.cap) die('no free slot for a challenger (cap reached). Wait for a worker to finish.', 2);
  const asked = t.challenge && typeof t.challenge === 'object' ? t.challenge : {};
  const other = ladderOf(b, t).find((s) => s.provider !== t.provider);
  const provider = flagValue('--provider') || asked.provider || other?.provider;
  if (!provider) die(`name the challenger's provider: board challenge ${id} --provider <id>, or "challenge": { "provider": ... } in the task. It should not be ${t.provider}, which wrote the code.`);
  if (!PROVIDER_IDS.includes(provider)) die(`unknown provider "${provider}". Known: ${PROVIDER_IDS.join(', ')}.`);
  if (Date.parse(b.exhausted[provider]) > Date.now()) die(`${provider} is paused for quota until ${b.exhausted[provider]}.`, 2);
  const model = flagValue('--model') || asked.model || (other?.provider === provider ? other.model : undefined);
  const reviewBase = baseRef(b);
  if (git(t.worktree, 'status', '--porcelain')) die('the delivery worktree is dirty; commit or resolve it before review.', 2);
  if (!flag('--dry-run')) {
    const rebased = spawnSync('git', ['rebase', reviewBase], { cwd: t.worktree, encoding: 'utf8' });
    if (rebased.status !== 0) {
      spawnSync('git', ['rebase', '--abort'], { cwd: t.worktree });
      die(`prepare review: rebase failed. Resolve the delivery before challenging it.\n${rebased.stderr || rebased.stdout}`, 2);
    }
  }
  const reviewedHead = git(t.worktree, 'rev-parse', 'HEAD');
  const reviewedBase = git(root, 'rev-parse', reviewBase);
  t.head = reviewedHead;
  const w = makeWorker(root, {
    run: b.run,
    id: workerIdFor(t.id, `-c${b.tasks.reduce((n, x) => n + x.history.filter((h) => h.event === 'challenge').length, 0) + 1}`),
    provider,
    brief: challengeBrief(t, reviewedBase),
    model,
    allow: asked.allow || (provider === t.provider ? t.allow : []),
    extraArgs: asked.extraArgs,
    timeoutMin: t.timeoutMin || b.timeoutMin,
    startPoint: t.head || t.branch,
  });
  console.log(`- challenge ${t.id}: ${PROVIDERS[provider].label}${provider === t.provider ? ' (the same provider that wrote it: a weaker check)' : ''}${w.installed ? '' : '  (NOT FOUND ON PATH)'}`);
  console.log(`    command   ${commandLine(w.command, w.args)}`);
  if (flag('--dry-run')) return console.log('\nDry run only. Nothing was started.');
  if (!w.installed) die(`${provider} is not installed.`);
  checkFree(root, w);
  startWorker(root, w, { gates: gatesFor(b, t), kind: 'challenger' });
  t.challenger = { worker: w.id, run: b.run, provider, model, branch: w.branch, worktree: w.worktree, reviewedHead, reviewedBase };
  t.history.push({ at: new Date().toISOString(), event: 'challenge', provider, worker: w.id });
  save(b);
  console.log(`\nChallenger started. Its verdict arrives through: node "${process.argv[1]}" wait`);
}

/** Providers paused for quota: list them, or lift a pause with --clear <provider>. */
function cmdRecover() {
  const b = load();
  const recovered = [];
  for (const t of b.tasks) {
    if (t.launchIntent) {
      const intent = t.launchIntent;
      const dir = path.join(root, '.playmaker', 'runs', b.run, intent.worker);
      const worker = readJson(path.join(dir, 'worker.json'));
      const status = readJson(path.join(dir, 'status.json'));
      if (worker && status) {
        t.worker = intent.worker;
        t.branch = intent.branch;
        t.worktree = intent.worktree;
        t.round = intent.round;
        if (!t.branches.includes(t.branch)) t.branches.push(t.branch);
        t.status = 'in_progress';
        recovered.push({ id: t.id, action: 'attached acknowledged launch' });
      } else {
        t.status = 'refix';
        t.feedback = 'Infrastructure interruption during launch. Inspect branch/worktree before retry; recovery did not start another worker.';
        t.branch = intent.branch;
        t.worktree = intent.worktree;
        if (!t.branches.includes(t.branch)) t.branches.push(t.branch);
        recovered.push({ id: t.id, action: 'launch interrupted; preserved resources for inspection' });
      }
      delete t.launchIntent;
    }
    // A merge may have landed just before the process died while saving the board.
    const verified = t.facts?.verified?.commit;
    if (!prMode(b) && t.status === 'delivered' && verified && tryGit(root, 'merge-base', '--is-ancestor', verified, b.base) !== null) {
      t.status = 'to_test';
      t.merged = verified;
      t.facts.integrated = { commit: verified, at: new Date().toISOString(), recovered: true };
      t.history.push({ at: new Date().toISOString(), event: 'merged', commit: verified, recovered: true });
      recordScore(b, t, 'merged');
      keepHowToTest(b, t);
      // Recovery reports resources; it never discards uninspected work.
      recovered.push({ id: t.id, action: 'reconciled verified commit already on base', worktree: t.worktree });
    }
  }
  const changes = sync(b);
  save(b);
  console.log(JSON.stringify({ recovered, changes, note: 'No new workers launched. Inspect preserved resources before retrying.' }, null, 2));
}

function cmdQuota() {
  const b = load();
  const clear = flagValue('--clear');
  if (clear) {
    delete b.exhausted[clear];
    save(b);
  }
  const now = Date.now();
  const paused = Object.entries(b.exhausted).filter(([, until]) => Date.parse(until) > now);
  if (flag('--json')) return console.log(JSON.stringify(Object.fromEntries(paused), null, 2));
  console.log(paused.length ? paused.map(([p, until]) => `${p}: paused until ${until}`).join('\n') : 'No provider is paused for quota.');
}

function cmdRecall() {
  const b = load();
  const ids = positional.length ? positional : computeReady(b).batch;
  for (const id of ids) if (!b.tasks.some((t) => t.id === id)) die(`no task "${id}".`);
  console.log(JSON.stringify(ids.map((id) => recallTerms(b.tasks.find((t) => t.id === id))), null, 2));
}

function cmdContext() {
  const id = positional[0];
  const file = flagValue('--file');
  if (!id || (!file && !flag('--clear'))) die('usage: context <task> --file notes.md | --clear');
  const b = load();
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  if (flag('--clear')) delete t.context;
  else {
    const text = fs.readFileSync(path.resolve(file), 'utf8').trim();
    if (!text) die(`${file} is empty.`);
    t.context = text;
  }
  save(b);
  console.log(`${id}: ${t.context ? `${t.context.length} characters of context, added to its next brief` : 'context cleared'}`);
}

function cmdPage() {
  console.log(JSON.stringify(runPage(load(), Date.now()), null, 2));
}

function cmdRetro() {
  const r = retro(load());
  console.log(flag('--json') ? JSON.stringify(r, null, 2) : r.markdown);
}

function cmdScorecard() {
  const entries = Object.values(readJson(scoreFile, { entries: {} }).entries);
  const s = scoreSummary(entries);
  if (flag('--json')) return console.log(JSON.stringify(s, null, 2));
  console.log(entries.length ? s.markdown : 'No finished task yet in this repository: the scorecard fills as tasks merge or get parked.');
}

function cmdImport() {
  const planArg = positional[0];
  if (!planArg) die('usage: import <plan.md> [--write] [--provider id]');
  if (!fs.existsSync(path.resolve(planArg))) die(`no plan at ${path.resolve(planArg)}.`);
  // Real paths on both sides: a short Windows name (RUNNER~1) or a symlink would make relative paths climb out.
  const real = (p) => fs.realpathSync.native(p);
  const planFile = real(path.resolve(planArg));
  const provider = flagValue('--provider') || 'claude';
  if (!PROVIDER_IDS.includes(provider)) die(`unknown provider "${provider}". Known: ${PROVIDER_IDS.join(', ')}.`);
  const items = parsePlan(fs.readFileSync(planFile, 'utf8'));
  if (!items.length) die('found no task in the plan: a task is a numbered line or a table row that names its spec in backticks, such as `specs/01-01-name.md`.');

  const repoReal = real(root);
  const rel = (abs) => path.relative(repoReal, abs).split(path.sep).join('/');
  const phases = [...new Set(items.map((it) => it.phase))];
  const ids = new Set();
  const tasks = items.map((it) => {
    const named = path.resolve(path.dirname(planFile), it.spec);
    if (!fs.existsSync(named)) die(`the plan names ${it.spec}, which does not exist at ${named}.`);
    const specFile = real(named);
    const spec = rel(specFile);
    const text = fs.readFileSync(specFile, 'utf8').trim();
    let id = idFromSpec(spec);
    for (let n = 2; ids.has(id); n += 1) id = `${idFromSpec(spec).slice(0, 28)}-${n}`;
    ids.add(id);
    return {
      id,
      title: it.title,
      phase: it.phase,
      provider,
      spec,
      situation: specSituation(text),
      blueprint: blueprintRecord(root, rel(planFile), spec),
      owns: [spec],
      brief: taskBrief(text, spec),
    };
  });
  for (const task of tasks) {
    const before = phases.indexOf(task.phase) - 1;
    task.deps = before >= 0 ? tasks.filter((x) => x.phase === phases[before]).map((x) => x.id) : [];
  }
  const board = {
    base: tryGit(root, 'branch', '--show-current') || 'main',
    cap: 4,
    gates: [],
    sharedFiles: [],
    source: { plan: rel(planFile) },
    tasks,
  };
  for (const task of tasks) if (task.blueprint.needs !== null) task.deps = resolveNeeds(board, task).deps;
  process.stderr.write(
    `${tasks.length} task(s) in ${phases.length} phase(s) from ${rel(planFile)}. Explicit spec dependencies override phase fallback.\n` +
      'Import is a draft, never execution approval. Review ownership, resources, gates, explicit dependencies, interfaces and design readiness, then run board prepare with source-bound review evidence.\n'
  );
  if (!flag('--write')) return console.log(JSON.stringify(board, null, 2));
  if (fs.existsSync(boardFile)) die(`a board already exists at ${boardFile}. Finish or move it first, or run import without --write.`, 2);
  save(board);
  console.log(`Draft board written to ${boardFile}.`);
}

function selectedImported(b) {
  const named = positional[0] || 'all';
  const ids = named === 'all' ? b.tasks.filter((t) => guarded(b, t)).map((t) => t.id) : [named];
  if (!ids.length || ids.some((id) => !b.tasks.some((t) => t.id === id && guarded(b, t)))) die('select imported tasks by id, or all.', 2);
  return ids;
}

function cmdPreflight() {
  const b = load();
  const problems = validate(b);
  if (problems.length) die(`board is invalid:\n- ${problems.join('\n- ')}`, 2);
  const base = prMode(b) && tryGit(root, 'rev-parse', '--verify', `origin/${b.base}`) ? `origin/${b.base}` : b.base;
  const report = checkPreparation(b, base);
  if (positional[0] && positional[0] !== 'all') {
    if (!b.tasks.some((t) => t.id === positional[0])) die('unknown task', 2);
    report.tasks = report.tasks.filter((t) => t.id === positional[0]);
    report.ok = report.tasks.every((t) => t.ok);
  }
  if (flag('--json')) console.log(JSON.stringify(report, null, 2));
  else for (const task of report.tasks) console.log(`${task.id}: ${task.ok ? 'ready' : task.issues.map((i) => `${i.code}: ${i.message}`).join('; ')}`);
  if (!report.ok) process.exitCode = 2;
}

function cmdPrepare() {
  const b = load();
  const ids = selectedImported(b);
  const file = flagValue('--file');
  if (!file) die('usage: prepare <task|all> --file preparation.json [--dry-run]', 2);
  const manifest = readJson(path.resolve(file));
  const result = prepareBoard(root, b, manifest, ids);
  if (!result.ok) {
    console.log(JSON.stringify({ ok: false, written: false, issues: result.issues }, null, 2));
    process.exitCode = 2;
    return;
  }
  const report = checkPreparation(result.board);
  const issues = report.tasks.filter((t) => ids.includes(t.id)).flatMap((t) => t.issues.map((i) => ({ id: t.id, ...i })));
  if (issues.length) {
    console.log(JSON.stringify({ ok: false, written: false, issues }, null, 2));
    process.exitCode = 2;
    return;
  }
  if (!flag('--dry-run')) save(result.board);
  console.log(JSON.stringify({ ok: true, written: !flag('--dry-run'), prepared: ids, note: 'Preparation is source-bound host review acknowledgement. Start rechecks freshness, dependency completion and committed sources.' }, null, 2));
}

function cmdRefresh() {
  const b = load();
  const ids = selectedImported(b);
  for (const id of ids) {
    const task = b.tasks.find((t) => t.id === id);
    if (!['not_started', 'rework', 'refix', 'postponed'].includes(task.status)) die(`cannot refresh active or integrated task ${id}`, 2);
    const next = blueprintRecord(root, b.source.plan, task.spec);
    for (const old of task.blueprint?.criteria || []) if (!next.criteria.some((c) => c.localId === old.localId)) die(`acceptance ID ${old.localId} was removed from ${id}; preserve stable IDs when revising a task`, 2);
    task.blueprint = next;
    task.brief = taskBrief(sourceRef(root, task.spec).text, task.spec);
    task.situation = specSituation(sourceRef(root, task.spec).text);
    delete task.preparation;
    delete task.preflight;
    task.history.push({ at: new Date().toISOString(), event: 'design-refreshed', spec: next.spec, plan: next.plan });
  }
  if (!flag('--dry-run')) save(b);
  console.log(JSON.stringify({ ok: true, written: !flag('--dry-run'), refreshed: ids, note: 'Execution approval was invalidated. Review and prepare the new source versions.' }, null, 2));
}

function cmdContract() {
  const b = load();
  const id = positional[0];
  const task = b.tasks.find((t) => t.id === id);
  if (!task) die('usage: contract <task> --id invocation [--role spec-comprehension|uiux-qa] [--file options.json] [--out contract.json]', 2);
  const options = flagValue('--file') ? readJson(path.resolve(flagValue('--file'))) : {};
  if (!options) die('invalid contract options JSON', 2);
  const contract = specialistContract(root, b, task, { ...options, id: flagValue('--id') || options.id, role: flagValue('--role') || options.role });
  const problems = validateContract(contract);
  if (problems.length) die(problems.join('; '), 2);
  const out = flagValue('--out');
  if (out) {
    const destination = path.resolve(out);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, JSON.stringify(contract, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(JSON.stringify(contract, null, 2));
}

function cmdHowto() {
  const id = positional[0];
  const file = flagValue('--file');
  if (!id || !file) die('usage: howto <task> --file how-to-test.md');
  const b = load();
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  const text = fs.readFileSync(path.resolve(file), 'utf8').trim();
  if (!text) die(`${file} is empty.`);
  t.howToTest = text;
  save(b);
  console.log(`${id}: how to test set`);
}

function cmdToTest() {
  const list = toTestList(load());
  console.log(flag('--json') ? JSON.stringify(list, null, 2) : list.markdown);
}

function cmdSet() {
  const [id, status] = positional;
  if (!id || !status) die('usage: set <task> <status> [--note text] [--confirmed-by-user]');
  if (!STATUSES.includes(status)) die(`unknown status "${status}". Known: ${STATUSES.join(', ')}.`);
  const b = load();
  const t = b.tasks.find((x) => x.id === id);
  if (!t) die(`no task "${id}".`);
  if (status === 'done' && !flag('--confirmed-by-user')) {
    die('only the user promotes a task to "done". Pass --confirmed-by-user once they have said so.', 2);
  }
  t.status = status;
  if (status === 'done') t.facts = { ...(t.facts || {}), userAccepted: { commit: t.merged || null, at: new Date().toISOString() } };
  if (status === 'refix' || status === 'postponed') t.note = flagValue('--note') || t.note;
  t.history.push({ at: new Date().toISOString(), event: `set:${status}`, note: flagValue('--note') });
  save(b);
  console.log(`${id} -> ${status}`);
}

function cmdReport() {
  if (!fs.existsSync(boardFile)) {
    console.log('No Playmaker board in this repository yet. The plan command builds one.');
    return;
  }
  const b = load();
  if (sync(b).changed) save(b);
  checkPreparation(b);
  const groups = {};
  for (const t of b.tasks) (groups[t.status] ||= []).push(t);
  if (flag('--json')) {
    const brief = (t) => ({
      id: t.id,
      provider: t.provider,
      model: t.model,
      rung: t.rung || undefined,
      commit: t.merged,
      attempts: t.attempts,
      note: t.note,
      feedback: t.feedback,
      outcome: t.outcome,
      facts: t.facts,
      denied: t.denied,
      challenge: t.challenger ? { provider: t.challenger.provider, verdict: t.challenger.verdict || 'running', findings: t.challenger.findings } : undefined,
    });
    const paused = Object.fromEntries(Object.entries(b.exhausted).filter(([, until]) => Date.parse(until) > Date.now()));
    return console.log(JSON.stringify({ ...Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map(brief)])), quotaPaused: Object.keys(paused).length ? paused : undefined }, null, 2));
  }
  const order = ['to_test', 'done', 'delivered', 'in_review', 'in_progress', 'rework', 'refix', 'postponed', 'not_started'];
  for (const s of order) {
    if (!groups[s]) continue;
    console.log(`${s} (${groups[s].length})`);
    for (const t of groups[s]) {
      const started = s === 'in_progress' ? t.history.filter((h) => h.event === 'started').pop() : null;
      const extra = [
        started ? `${PROVIDERS[t.provider]?.label || t.provider}, ${Math.round((Date.now() - Date.parse(started.at)) / 60000)} min` : null,
        t.merged ? `commit ${t.merged.slice(0, 8)}` : null,
        s === 'in_review' && t.pr?.url ? t.pr.url : null,
        t.attempts ? `${t.attempts} failed attempt(s)` : null,
        t.rung ? `escalated to ${t.provider}${t.model ? ` ${t.model}` : ''}` : null,
        t.challenger ? `challenge by ${t.challenger.provider}: ${t.challenger.verdict || 'running'}${t.challenger.findings?.length ? ` (${t.challenger.findings.length} finding(s))` : ''}` : null,
        s === 'delivered' && t.denied ? `denied ${t.denied.length} action(s): tests may not have run` : null,
        s === 'delivered' && t.outcome?.notDone?.length ? `not done: ${t.outcome.notDone.join('; ')}` : null,
        t.note,
        s === 'refix' || s === 'rework' ? t.feedback?.split('\n')[0] : null,
      ]
        .filter(Boolean)
        .join('; ');
      console.log(`  - ${t.id}${extra ? `  (${extra})` : ''}`);
    }
  }
  for (const [p, until] of Object.entries(b.exhausted)) if (Date.parse(until) > Date.now()) console.log(`quota: ${p} paused until ${until}`);
  const r = computeReady(b);
  if (r.blocked.length) {
    console.log('held');
    for (const x of r.blocked) console.log(`  - ${x.id}  (${x.why})`);
  }
}

const commands = {
  validate: cmdValidate,
  show: cmdShow,
  ready: cmdReady,
  start: cmdStart,
  wait: cmdWait,
  integrate: cmdIntegrate,
  set: cmdSet,
  report: cmdReport,
  sync: cmdSync,
  watch: cmdWatch,
  stop: cmdStop,
  retry: cmdRetry,
  reject: cmdReject,
  recall: cmdRecall,
  context: cmdContext,
  page: cmdPage,
  retro: cmdRetro,
  scorecard: cmdScorecard,
  import: cmdImport,
  preflight: cmdPreflight,
  prepare: cmdPrepare,
  refresh: cmdRefresh,
  contract: cmdContract,
  howto: cmdHowto,
  totest: cmdToTest,
  challenge: cmdChallenge,
  quota: cmdQuota,
  recover: cmdRecover,
};
if (!commands[cmd]) {
  console.log('usage: board.mjs validate | show | ready | start | wait | integrate <task> | set <task> <status> | report | sync | watch | stop [task...] | retry <task> | reject <task> --note T | recall [task...] | context <task> --file F | page | retro | scorecard | import <plan.md> | prepare <task|all> --file F | preflight [task|all] [--json] | refresh <task|all> | contract <task> --id ID [--out F] | howto <task> --file F | totest | challenge <task> [--provider id] | quota [--clear id]');
  process.exit(cmd ? 1 : 0);
}
const readOnlyCommands = new Set(['validate', 'show', 'ready', 'recall', 'page', 'retro', 'scorecard', 'totest', 'watch', 'wait', 'preflight', 'contract']);
let release = () => {};
try {
  if (cmd === 'recover' && flag('--unlock')) unlockAbandoned(`${boardFile}.lock`);
  release = readOnlyCommands.has(cmd) ? () => {} : acquireLock(`${boardFile}.lock`);
  await commands[cmd]();
} catch (error) {
  console.error(`playmaker: ${error.message}`);
  process.exitCode = 2;
} finally { release(); }
