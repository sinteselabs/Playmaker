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
//
// Board file: <repo>/.playmaker/board.json, format in skills/plan/references/board.md
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeWorker, removeWorktree, startWorker, checkFree, ID_RE } from './lib/launch.mjs';
import { PROVIDER_IDS, PROVIDERS } from './lib/providers.mjs';
import { STATUSES, computeReady, withDefaults } from './lib/model.mjs';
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
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--note', '--timeout-min', '--file'].includes(rest[i - 1])));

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

// With "integration": "pr", work merges on the remote: branch from and rebase onto origin/<base>.
const prMode = (b) => b.integration === 'pr';
function baseRef(b) {
  if (!prMode(b)) return b.base;
  tryGit(root, 'fetch', '-q', 'origin', b.base);
  return tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b.base}`) ? `origin/${b.base}` : b.base;
}

function keepHowToTest(b, t) {
  if (t.howToTest || !t.worker) return;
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

function failTask(b, t, reason) {
  t.attempts += 1;
  t.feedback = reason;
  t.status = t.attempts >= MAX_ATTEMPTS ? 'refix' : 'rework';
  t.history.push({ at: new Date().toISOString(), event: 'failed', status: t.status, reason: reason.slice(0, 500) });
  if (t.status === 'refix') recordScore(b, t, 'parked');
}

/** Fold worker outcomes into the board. Returns what changed. */
function sync(b) {
  const out = { changed: false, delivered: [], failed: [] };
  for (const t of b.tasks) {
    if (t.status !== 'in_progress' || !t.worker) continue;
    const dir = path.join(root, '.playmaker', 'runs', b.run, t.worker);
    const st = readJson(path.join(dir, 'status.json'));
    if (!st) continue;
    let state = st.state;
    if (state === 'running' && !pidAlive(st.supervisorPid)) state = 'stale';
    if (['queued', 'running'].includes(state)) continue;

    out.changed = true;
    if (state === 'done' && st.filesChanged > 0) {
      t.status = 'delivered';
      t.head = st.head;
      t.history.push({ at: new Date().toISOString(), event: 'delivered', worker: t.worker, head: st.head });
      out.delivered.push(t.id);
    } else {
      const why =
        state === 'done'
          ? 'the worker finished without committing any change'
          : `worker ${t.worker} ended as "${state}"${st.error ? `: ${st.error}` : ''}${st.commitError ? ` (commit error: ${st.commitError})` : ''}`;
      failTask(b, t, `${why}. See ${path.join(dir, 'log.txt')}`);
      out.failed.push({ id: t.id, reason: t.feedback, status: t.status });
    }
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
  const r = computeReady(b);
  if (flag('--json')) return console.log(JSON.stringify(r, null, 2));
  console.log(`running: ${r.running.join(', ') || '-'}`);
  console.log(`batch:   ${r.batch.join(', ') || '-'}`);
  for (const x of r.blocked) console.log(`held:    ${x.id}  (${x.why})`);
}

function cmdStart() {
  const b = load();
  const problems = validate(b);
  if (problems.length) die(`board is invalid:\n- ${problems.join('\n- ')}`);
  if (sync(b).changed) save(b);

  const { batch } = computeReady(b);
  if (!batch.length) {
    console.log('Nothing can start right now.');
    return;
  }
  const run = b.run || stamp('b');
  const base = baseRef(b);
  const byId = new Map(b.tasks.map((t) => [t.id, t]));
  const plans = batch.map((id) => {
    const t = byId.get(id);
    const round = t.round + 1;
    const workerId = round === 1 ? t.id : `${t.id}-r${round}`;
    const prevBranch = t.branch && tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}`) ? t.branch : null;
    const retry = round > 1 && t.feedback;
    const brief =
      t.brief +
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
    startWorker(root, w, { gates: b.gates, lore: b.lore === true });
    t.status = 'in_progress';
    t.worker = w.id;
    t.round = round;
    t.branch = w.branch;
    t.worktree = w.worktree;
    t.branches.push(w.branch);
    t.history.push({ at: new Date().toISOString(), event: 'started', worker: w.id, provider: t.provider });
    save(b);
  }
  console.log(`\nStarted ${plans.length} worker(s). Wait for deliveries with:\n  node "${process.argv[1]}" wait`);
}

async function cmdWait() {
  const timeoutMin = Number(flagValue('--timeout-min')) || 120;
  const deadline = Date.now() + timeoutMin * 60000;
  const newlyFailed = [];
  for (;;) {
    const b = load();
    const ch = sync(b);
    if (ch.changed) save(b);
    newlyFailed.push(...ch.failed);
    const running = b.tasks.filter((t) => t.status === 'in_progress').map((t) => t.id);
    const delivered = b.tasks.filter((t) => t.status === 'delivered').map((t) => t.id);
    const timedOut = Date.now() > deadline;
    if (delivered.length || newlyFailed.length || running.length === 0 || timedOut) {
      console.log(JSON.stringify({ delivered, failed: newlyFailed, running, timedOut: timedOut || undefined }, null, 2));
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
  const rebase = spawnSync('git', ['rebase', base], { cwd: t.worktree, encoding: 'utf8' });
  if (rebase.status !== 0) {
    spawnSync('git', ['rebase', '--abort'], { cwd: t.worktree });
    fail(`rebase onto ${base} failed`, `${rebase.stdout || ''}${rebase.stderr || ''}`);
  }

  // 2. gates, run by the manager, never taken from the worker's word
  const gateResults = [];
  for (const gate of b.gates) {
    const r = runGate(gate, t.worktree);
    gateResults.push({ gate, ok: r.ok });
    if (!r.ok) fail(`gate failed: ${gate}`, r.output || `exit ${r.status} ${r.signal || ''}`);
  }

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
      `Task \`${t.id}\` of Playmaker run \`${b.run}\`, delivered by ${label}. The manager rebased it on \`${b.base}\` and ran the gates${b.gates.length ? `: ${b.gates.map((g) => `\`${g}\``).join(', ')}` : ' (none set)'}.`,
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
  console.log(JSON.stringify({ delivered: ch.delivered, merged: ch.merged, failed: ch.failed }, null, 2));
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
        if (first) {
          if (t.status === 'delivered') lines.push(`Playmaker: task ${t.id} was delivered earlier and waits to be integrated.`);
          continue;
        }
        if (!UNHANDLED.includes(t.status)) continue;
        const by = PROVIDERS[t.provider]?.label || t.provider;
        if (state === 'done' && st.filesChanged > 0) {
          lines.push(`Playmaker: task ${t.id} delivered by ${by} (${st.filesChanged} file(s) changed). Review and integrate it.`);
        } else if (state === 'done') {
          lines.push(`Playmaker: the ${by} worker for task ${t.id} finished without changing anything. It counts as a failed round.`);
        } else {
          const why = st?.error ? `: ${String(st.error).split('\n')[0]}` : '';
          lines.push(`Playmaker: the ${by} worker for task ${t.id} ended as "${state}"${why}. It counts as a failed round.`);
        }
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
  const targets = b.tasks.filter((t) => t.status === 'in_progress' && (!positional.length || positional.includes(t.id)));
  for (const t of targets) stopTask(b, t);
  save(b);
  console.log(JSON.stringify({ stopped: targets.map((t) => t.id) }, null, 2));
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
  failTask(b, t, `Rejected in review: ${note}`);
  save(b);
  console.log(`${id} -> ${t.status}`);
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
      owns: [spec],
      brief: `${text}\n\n## When you deliver\nThis task comes from the project's plan, and the spec above is \`${spec}\`. When you finish, fill in that file the sections it leaves for the delivery (what was delivered, and how to test it), and keep the rest of it as it is.\n`,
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
  process.stderr.write(
    `${tasks.length} task(s) in ${phases.length} phase(s) from ${rel(planFile)}. Each phase depends on the one before.\n` +
      'Before the board is valid, add to each task the code it will edit (owns: files or folders), check the providers, add the gates, and drop tasks whose situation says they are finished.\n'
  );
  if (!flag('--write')) return console.log(JSON.stringify(board, null, 2));
  if (fs.existsSync(boardFile)) die(`a board already exists at ${boardFile}. Finish or move it first, or run import without --write.`, 2);
  save(board);
  console.log(`Draft board written to ${boardFile}.`);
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
  const groups = {};
  for (const t of b.tasks) (groups[t.status] ||= []).push(t);
  if (flag('--json')) {
    return console.log(JSON.stringify(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map((t) => ({ id: t.id, commit: t.merged, attempts: t.attempts, note: t.note, feedback: t.feedback }))])), null, 2));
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
        t.note,
        s === 'refix' || s === 'rework' ? t.feedback?.split('\n')[0] : null,
      ]
        .filter(Boolean)
        .join('; ');
      console.log(`  - ${t.id}${extra ? `  (${extra})` : ''}`);
    }
  }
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
  howto: cmdHowto,
  totest: cmdToTest,
};
if (!commands[cmd]) {
  console.log('usage: board.mjs validate | show | ready | start | wait | integrate <task> | set <task> <status> | report | sync | watch | stop [task...] | retry <task> | reject <task> --note T | recall [task...] | context <task> --file F | page | retro | scorecard | import <plan.md> | howto <task> --file F | totest');
  process.exit(cmd ? 1 : 0);
}
await commands[cmd]();
