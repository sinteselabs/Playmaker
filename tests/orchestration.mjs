// End-to-end test of what 0.8 adds to the loop, with fake agent CLIs: the escalation ladder, a provider
// out of quota, a worker that stops blocked, actions denied without a prompt, the structured outcome,
// and a challenger from another provider. Runs on Windows, macOS and Linux.
//   node tests/orchestration.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installFakes } from './lib/fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOARD = path.join(ROOT, 'scripts', 'board.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-orchestration-'));
const repo = path.join(tmp, 'proj');
fs.mkdirSync(repo);
const env = installFakes(path.join(tmp, 'bin'), ['claude', 'codex'], { CLAUDE_PLUGIN_DATA: path.join(tmp, 'data') });

const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
g('init', '-q', '-b', 'main');
g('config', 'user.email', 'orchestration@example.com');
g('config', 'user.name', 'Orchestration');
fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
g('add', '-A');
g('commit', '-q', '-m', 'init');

const boardFile = path.join(repo, '.playmaker', 'board.json');
const run = (...args) => spawnSync(process.execPath, [BOARD, ...args], { cwd: repo, env, encoding: 'utf8' });
const json = (r) => JSON.parse(r.stdout);
const task = (id) => json(run('show', '--json')).tasks.find((t) => t.id === id);
const edit = (fn) => {
  const b = JSON.parse(fs.readFileSync(boardFile, 'utf8'));
  fn(b);
  fs.writeFileSync(boardFile, JSON.stringify(b, null, 2));
};

/** Wait until no worker and no challenger runs, and return everything the waits reported. */
async function drain() {
  const seen = { delivered: new Set(), failed: [], blocked: [], quota: [], challenged: [], warnings: [] };
  for (let i = 0; i < 300; i += 1) {
    const out = json(run('wait', '--timeout-min', '1'));
    for (const id of out.delivered) seen.delivered.add(id);
    for (const k of ['failed', 'blocked', 'quota', 'challenged', 'warnings']) seen[k].push(...(out[k] || []));
    if (out.running.length === 0 && !out.challenging) return seen;
    await sleep(250);
  }
  throw new Error('workers did not finish');
}

const gate = `node -e "process.exit(require('fs').existsSync('BAD')?1:0)"`;
fs.mkdirSync(path.dirname(boardFile), { recursive: true });
fs.writeFileSync(
  boardFile,
  JSON.stringify(
    {
      base: 'main',
      cap: 4,
      gates: [gate],
      tasks: [
        // Fails on claude every time; the ladder sends the second round to codex.
        { id: 'esc', provider: 'claude', owns: ['src/esc/'], escalation: [{ provider: 'codex' }], brief: '# esc\nWRITE: src/esc/esc.txt\nFAIL-ON: claude' },
        // codex is out of quota; the ladder moves it to claude without counting a round.
        { id: 'quota', provider: 'codex', owns: ['src/q/'], escalation: [{ provider: 'claude' }], brief: '# quota\nWRITE: src/q/q.txt\nQUOTA-ON: codex' },
        // Stops and says why instead of improvising.
        { id: 'blk', provider: 'claude', owns: ['src/blk/'], brief: '# blk\nBLOCKED' },
        // Delivers, but a command was soft-denied; ends with the JSON outcome.
        { id: 'den', provider: 'claude', owns: ['src/den/'], brief: '# den\nWRITE: src/den/den.txt\nDENIED\nOUTCOME' },
      ],
    },
    null,
    2
  )
);

// the board checks the new fields ---------------------------------------------------------------------
edit((b) => (b.escalation = [{ provider: 'nope' }]));
assert.match(run('validate').stderr, /escalation step with unknown provider "nope"/);
edit((b) => delete b.escalation);
assert.equal(run('validate').status, 0, run('validate').stderr);

// 1. one batch: four workers ---------------------------------------------------------------------------
let r = run('start');
assert.equal(r.status, 0, r.stderr);
let seen = await drain();

// quota: not a failed round, codex paused, the task moved to claude
assert.deepEqual(seen.quota.map((q) => [q.id, q.provider, q.movedTo]), [['quota', 'codex', 'claude']]);
let q = task('quota');
assert.equal(q.attempts, 0, 'running out of quota is not a failed round');
assert.equal(q.status, 'rework');
assert.equal(q.provider, 'claude');
assert.ok(q.history.some((h) => h.event === 'rerouted'));
assert.match(run('quota').stdout, /codex: paused until/);

// blocked: parked for the manager, nothing counted
assert.deepEqual(seen.blocked, [{ id: 'blk', blockedBy: 'the API in the brief does not exist' }]);
assert.equal(task('blk').status, 'refix');
assert.equal(task('blk').attempts, 0);

// denied: delivered, with the warning and the structured outcome
assert.ok(seen.delivered.has('den'));
assert.match(seen.warnings.find((w) => w.id === 'den').denied[0], /soft-denied/);
assert.equal(task('den').outcome.status, 'done');
assert.match(run('report').stdout, /den .*denied 1 action\(s\)/);
r = run('integrate', 'den');
assert.equal(r.status, 0, r.stdout + r.stderr);
assert.equal(task('den').howToTest, 'open the file written by claude', 'how to test comes from the outcome block');

// escalation: claude delivers, the gate fails, the next round goes to codex.
// A paused provider is skipped by the ladder, so lift codex's pause first.
assert.ok(seen.delivered.has('esc'));
run('quota', '--clear', 'codex');
assert.match(run('quota').stdout, /No provider is paused/);
r = run('integrate', 'esc');
assert.equal(r.status, 3, 'the gate fails on claude');
let esc = task('esc');
assert.equal(esc.status, 'rework');
assert.equal(esc.provider, 'codex', 'the failed round escalates to the next step');
assert.ok(esc.history.some((h) => h.event === 'escalated' && h.from === 'claude' && h.to === 'codex'));

// 2. second batch: esc on codex, quota on claude ------------------------------------------------------
r = run('start');
assert.equal(r.status, 0, r.stderr);
assert.match(r.stdout, /esc \(round 2\): Codex CLI/);
assert.match(r.stdout, /quota \(round 2\): Claude Code/);
seen = await drain();
assert.ok(seen.delivered.has('esc') && seen.delivered.has('quota'));
assert.equal(run('integrate', 'esc').status, 0, 'codex gets it right');
assert.equal(run('integrate', 'quota').status, 0);

// a task on a paused provider waits, and starts again once the pause is lifted
edit((b) => {
  b.tasks.push({ id: 'later', provider: 'codex', owns: ['src/later/'], brief: '# later\nWRITE: src/later/l.txt' });
  b.exhausted = { codex: new Date(Date.now() + 3600000).toISOString() };
});
assert.match(run('ready').stdout, /held:\s+later\s+\(codex is out of quota until/);
run('quota', '--clear', 'codex');
assert.match(run('ready').stdout, /batch:\s+later/);
edit((b) => (b.tasks = b.tasks.filter((t) => t.id !== 'later')));

// 3. challenge: claude writes, codex tries to break it -------------------------------------------------
edit((b) => b.tasks.push({ id: 'chal', provider: 'claude', owns: ['src/c/'], challenge: { provider: 'codex' }, brief: '# chal\nWRITE: src/c/c.txt\nCHALLENGE-FAIL' }));
assert.equal(run('start').status, 0);
seen = await drain();
assert.ok(seen.delivered.has('chal'));
assert.equal(run('integrate', 'chal').status, 2, 'configured challenge cannot be skipped');
edit((b) => (b.exhausted.codex = new Date(Date.now() + 60000).toISOString()));
assert.equal(run('challenge', 'chal').status, 2, 'a paused provider cannot challenge');
run('quota', '--clear', 'codex');
edit((b) => { b.cap = 1; b.tasks.push({ id: 'slot', provider: 'claude', owns: ['src/slot/'], brief: 'x', status: 'in_progress' }); });
assert.equal(run('challenge', 'chal').status, 2, 'challengers respect the worker cap');
edit((b) => { b.cap = 4; b.tasks = b.tasks.filter((t) => t.id !== 'slot'); });
r = run('challenge', 'chal');
assert.equal(r.status, 0, r.stderr);
assert.match(r.stdout, /challenge chal: Codex CLI/);
const chalBranch = task('chal').challenger.branch;
assert.equal(run('integrate', 'chal').status, 2, 'no integration while the challenger works');
seen = await drain();
assert.deepEqual(seen.challenged.map((c) => [c.id, c.verdict, c.provider]), [['chal', 'fail', 'codex']]);
assert.match(seen.challenged[0].findings[0], /breaks on empty input/);
assert.match(run('report').stdout, /challenge by codex: fail \(1 finding\(s\)\)/);
assert.equal(g('branch', '--list', chalBranch), '', "the challenger's branch is deleted");
assert.equal(run('integrate', 'chal').status, 2, 'a failed challenge blocks integration');
r = run('challenge', 'chal');
assert.equal(r.status, 0, r.stderr);
seen = await drain();
assert.equal(seen.challenged[0].verdict, 'fail', 'a second challenge has a fresh report');
r = run('reject', 'chal', '--note', seen.challenged[0].findings[0]);
assert.equal(r.status, 0, r.stderr);
assert.equal(task('chal').lastChallenge.verdict, 'fail', 'the verdict is kept with the task');
assert.equal(task('chal').challenger, undefined);

// A successful review permits integration, including a long task id.
const longId = 'a'.repeat(31);
edit((b) => { b.tasks = b.tasks.filter((t) => t.id !== 'chal'); b.tasks.push({ id: longId, provider: 'claude', owns: ['src/pass/'], challenge: { provider: 'codex' }, brief: 'WRITE: src/pass/p.txt' }); });
assert.equal(run('start').status, 0);
await drain();
r = run('challenge', longId);
assert.equal(r.status, 0, r.stderr);
seen = await drain();
assert.equal(seen.challenged[0].verdict, 'pass');
r = run('integrate', longId);
assert.equal(r.status, 0, r.stdout + r.stderr);

// a challenge needs a provider, and only a delivery can be challenged
assert.equal(run('challenge', 'blk').status, 2);

assert.equal(g('status', '--porcelain'), '', 'main stays clean');
assert.doesNotMatch(g('worktree', 'list'), /chal-c\d/, 'no challenger worktree is left behind');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('orchestration test passed');
