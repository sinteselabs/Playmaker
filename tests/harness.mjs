// Runtime invariants with fake CLIs and real git/process/HTTP behavior. No LLM quality claims.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installFakes } from './lib/fakes.mjs';
import { digest } from '../scripts/lib/specialists.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-harness-'));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const env = installFakes(path.join(tmp, 'bin'), ['claude', 'codex']);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Harness'); git('config', 'user.email', 'harness@example.invalid');
fs.writeFileSync(path.join(repo, 'spec.md'), 'A selected spec, without author memory.\n');
git('add', '.'); git('commit', '-qm', 'init');
const run = (script, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { cwd: repo, env, encoding: 'utf8' });
const specialist = (...args) => run('specialist.mjs', ...args);
const board = (...args) => run('board.mjs', ...args);
const good = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.trim() ? JSON.parse(r.stdout) : null; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const original = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'specialist-spec.json'), 'utf8'));
const nativeCaps = path.join(tmp, 'caps.json');
fs.writeFileSync(nativeCaps, JSON.stringify({ freshContext: true, readOnly: true, browser: true, runtime: true }));
const packets = [];
const prepare = (id, patch = {}, adapter = 'codex') => {
  const file = path.join(tmp, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...original, id, artifacts: [{ id: 'spec', path: 'spec.md' }], ...patch }));
  const inv = good(specialist('prepare', file, '--adapter', adapter, ...(adapter === 'native' ? ['--native-capabilities', nativeCaps] : [])));
  packets.push(inv.workspace);
  return { inv, file };
};
const state = (id) => good(specialist('status', id));
const resultFor = (inv) => ({ schemaVersion: 1, invocationId: inv.id, contractDigest: inv.contractDigest, status: 'pass', artifacts: inv.artifacts.map(({ id, sha256 }) => ({ id, sha256 })), criteria: inv.contract.criteria.map(({ id }) => ({ id, status: 'met', evidence: ['spec:1'] })), findings: [], unknowns: [] });
const writeResult = (inv, r = resultFor(inv)) => { const file = path.join(tmp, `result-${inv.id}.json`); fs.writeFileSync(file, JSON.stringify(r)); return file; };
const children = [];

try {
  // A fresh packet lives outside the source tree and contains only selected inputs.
  const { inv, file } = prepare('one');
  assert.ok(!inv.workspace.startsWith(repo));
  assert.deepEqual(fs.readdirSync(inv.workspace).sort(), ['inputs', 'packet.json', 'packet.md']);
  assert.equal(good(specialist('prepare', file, '--adapter', 'codex')).reused, true, 'same intent is idempotent');
  good(specialist('run', 'one'));
  assert.equal(state('one').state.state, 'completed');
  assert.equal(good(specialist('run', 'one')).reused, true, 'a completed invocation is never launched twice');
  assert.equal(state('one').result.execution.costUsd, null);
  prepare('diagnostic-words', { question: 'DIAGNOSTIC-WORDS' });
  good(specialist('run', 'diagnostic-words'));
  assert.equal(state('diagnostic-words').state.state, 'completed', 'report text is not an infrastructure diagnostic');
  for (const [id, marker, expected] of [['quota', 'QUOTA-SPECIALIST', 'quota'], ['denied', 'DENIED-SPECIALIST', 'permission'], ['invalid', 'BAD-SPECIALIST', 'invalid-result']]) {
    prepare(id, { question: marker });
    specialist('run', id);
    assert.equal(state(id).state.failureKind, expected);
  }
  prepare('timeout', { question: 'SLOW-SPECIALIST', budget: { timeoutSec: 1 } });
  specialist('run', 'timeout');
  assert.equal(state('timeout').state.failureKind, 'timeout');
  const tampered = prepare('tampered').inv;
  fs.writeFileSync(path.join(tampered.workspace, tampered.artifacts[0].file), 'changed');
  assert.notEqual(specialist('run', 'tampered').status, 0, 'changed artifact packets cannot run');

  // Native host handoffs have the same result contract and no implicit provider call.
  const native = prepare('native', {}, 'native').inv;
  assert.equal(state('native').state.state, 'awaiting_result');
  assert.notEqual(specialist('collect', 'native', '--file', writeResult(native, { ...resultFor(native), invocationId: 'one' })).status, 0);
  good(specialist('collect', 'native', '--file', writeResult(native)));
  assert.notEqual(specialist('collect', 'native', '--file', writeResult(native)).status, 0, 'collected evidence is immutable');
  const expired = prepare('expired', { budget: { timeoutSec: 1 } }, 'native').inv;
  await sleep(1100);
  assert.notEqual(specialist('collect', 'expired', '--file', writeResult(expired)).status, 0, 'native deadlines cannot silently accept late results');
  assert.equal(state('expired').state.failureKind, 'timeout');

  // Runtime readiness and cleanup use a real local HTTP fixture in its isolated artifact packet.
  const port = await new Promise((resolve) => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); });
  fs.writeFileSync(path.join(repo, 'app.mjs'), `import http from 'node:http'; http.createServer((req,res)=>res.end('fixture')).listen(${port},'127.0.0.1');`);
  const ui = prepare('ui', { role: 'uiux-qa', artifacts: [{ id: 'app', path: 'app.mjs' }], permissions: { write: false, tools: ['read', 'browser'] }, runtime: { command: process.execPath, args: ['inputs/app.mjs'], url: `http://127.0.0.1:${port}`, readyTimeoutSec: 5 }, budget: { timeoutSec: 30 } }, 'native').inv;
  const server = spawn(process.execPath, [path.join(ROOT, 'scripts', 'specialist.mjs'), 'serve', 'ui'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(server);
  let output = ''; let errors = '';
  server.stdout.on('data', (d) => { output += d; }); server.stderr.on('data', (d) => { errors += d; });
  for (let i = 0; i < 100 && !output.includes('"ready"'); i++) await sleep(100);
  assert.match(output, /"ready"/, errors);
  const result = resultFor(ui);
  const evidenceDir = path.join(repo, '.playmaker', 'invocations', 'ui', 'evidence');
  // A synthetic 1x1 PNG tests evidence transport; it is not a browser quality measurement.
  fs.writeFileSync(path.join(evidenceDir, 'view.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=', 'base64'));
  result.runtimeEvidence = { url: ui.contract.runtime.url, journeys: ui.contract.criteria.map(({ id }) => ({ criterionId: id, steps: ['open fixture'], expected: 'fixture', actual: 'fixture', viewport: '800x600', persistenceChecked: true })), visuals: [{ path: 'view.png', sha256: digest(fs.readFileSync(path.join(evidenceDir, 'view.png'))) }] };
  good(specialist('collect', 'ui', '--file', writeResult(ui, result)));
  good(specialist('cancel', 'ui'));
  await sleep(500);
  await assert.rejects(fetch(ui.contract.runtime.url, { signal: AbortSignal.timeout(1000) }));
  fs.unlinkSync(path.join(repo, 'app.mjs'));

  // Interrupted specialist owners do not silently rerun work.
  const interrupted = prepare('interrupted').inv;
  const sd = path.join(repo, '.playmaker', 'invocations', interrupted.id);
  fs.writeFileSync(path.join(sd, 'state.json'), JSON.stringify({ state: 'running', ownerPid: 2147483647 }));
  fs.writeFileSync(path.join(sd, 'operation.lock'), JSON.stringify({ pid: 2147483647 }));
  assert.equal(good(specialist('recover', interrupted.id, '--unlock')).state, 'interrupted');
  assert.notEqual(specialist('run', interrupted.id).status, 0);

  // Real board workers: long retry IDs and freshness against both base and reviewed commit.
  const boardFile = path.join(repo, '.playmaker', 'board.json');
  const readBoard = () => JSON.parse(fs.readFileSync(boardFile, 'utf8'));
  const edit = (fn) => { const b = readBoard(); fn(b); fs.writeFileSync(boardFile, JSON.stringify(b)); };
  const wait = () => good(board('wait', '--timeout-min', '1'));
  const longId = 'z'.repeat(31);
  fs.writeFileSync(boardFile, JSON.stringify({ base: 'main', gates: [`node -e "process.exit(require('fs').existsSync('BAD')?1:0)"`], tasks: [{ id: longId, provider: 'claude', owns: ['src/'], brief: 'WRITE: src/task.txt\nBREAK-FIRST', challenge: { provider: 'codex' } }] }));
  let r = board('start'); assert.equal(r.status, 0, r.stderr); wait();
  r = board('challenge', longId); assert.equal(r.status, 0, r.stderr); wait();
  assert.equal(board('integrate', longId).status, 3, 'first delivery fails the gate');
  r = board('start'); assert.equal(r.status, 0, r.stderr); wait();
  assert.ok(readBoard().tasks[0].worker.length <= 31, 'long retry worker ID is bounded');
  r = board('challenge', longId); assert.equal(r.status, 0, r.stderr); wait();
  fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'new base'); git('add', '.'); git('commit', '-qm', 'new base');
  assert.equal(board('integrate', longId).status, 2, 'approval cannot survive a changed base');
  assert.equal(readBoard().tasks[0].challenger.verdict, 'stale');
  r = board('challenge', longId); assert.equal(r.status, 0, r.stderr); wait();
  // A commit added to the delivery after review must also invalidate approval.
  const worktree = readBoard().tasks[0].worktree;
  fs.writeFileSync(path.join(worktree, 'src', 'after-review.txt'), 'changed');
  execFileSync('git', ['add', '.'], { cwd: worktree }); execFileSync('git', ['commit', '-qm', 'changed after review'], { cwd: worktree });
  assert.equal(board('integrate', longId).status, 2);
  r = board('challenge', longId); assert.equal(r.status, 0, r.stderr); wait();
  const originalGates = readBoard().gates;
  edit((b) => b.gates = [`node -e "require('fs').appendFileSync('spec.md','gate changed code')"`]);
  assert.equal(board('integrate', longId).status, 2, 'a gate cannot change reviewed code and keep approval');
  execFileSync('git', ['restore', '--', 'spec.md'], { cwd: worktree });
  edit((b) => b.gates = originalGates);
  r = board('challenge', longId); assert.equal(r.status, 0, r.stderr); wait();
  good(board('integrate', longId));
  const facts = readBoard().tasks[0].facts;
  assert.ok(facts.implemented && facts.verified && facts.integrated);
  assert.equal(facts.userAccepted, undefined);
  assert.equal(board('set', longId, 'done').status, 2);
  assert.equal(board('set', longId, 'done', '--confirmed-by-user').status, 0);
  assert.ok(readBoard().tasks[0].facts.userAccepted);

  // Durable launch intent blocks a duplicate; recovery preserves resources without counting failure.
  edit((b) => b.tasks.push({ id: 'lost', provider: 'claude', owns: ['lost/'], brief: 'lost', launchIntent: { worker: 'lost', branch: 'playmaker/lost/lost', worktree: path.join(tmp, 'missing'), round: 1 } }));
  assert.equal(board('start').status, 2);
  good(board('recover'));
  const lost = readBoard().tasks.find((t) => t.id === 'lost');
  assert.equal(lost.status, 'refix'); assert.equal(lost.attempts, 0);
  fs.writeFileSync(`${boardFile}.lock`, JSON.stringify({ pid: process.pid }));
  assert.notEqual(board('start').status, 0, 'mutations cannot race an active owner');
  assert.notEqual(board('recover', '--unlock').status, 0, 'active operation cannot be unlocked');
  fs.unlinkSync(`${boardFile}.lock`);

  // The persistent launcher releases the board lock while keeping its child processes owned.
  edit((b) => b.tasks.push({ id: 'foreground', provider: 'claude', owns: ['foreground/'], brief: 'SLOW\nWRITE: foreground/file.txt' }));
  const foreground = spawn(process.execPath, [path.join(ROOT, 'scripts', 'board.mjs'), 'start', '--foreground'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(foreground);
  let foregroundOutput = ''; foreground.stdout.on('data', (d) => { foregroundOutput += d; });
  for (let i = 0; i < 100 && !foregroundOutput.includes('Keeping the launcher alive'); i++) await sleep(100);
  assert.match(foregroundOutput, /Keeping the launcher alive/);
  assert.equal(foreground.exitCode, null, 'launcher remains alive while its worker runs');
  good(board('stop', 'foreground'));
  for (let i = 0; i < 30 && foreground.exitCode === null; i++) await sleep(100);
  assert.equal(foreground.exitCode, 0, 'foreground parent exits once its batch stops');
  assert.equal(git('status', '--porcelain'), '', 'source repository remains clean');
  console.log('harness packets, runtime, recovery, long retries and review freshness: ok');
} finally {
  if (fs.existsSync(path.join(repo, '.playmaker', 'invocations', 'ui', 'runtime.json'))) specialist('cancel', 'ui');
  if (fs.existsSync(path.join(repo, '.playmaker', 'board.json'))) board('stop');
  for (const child of children) { if (child.exitCode === null) child.kill(); }
  // Only generated packet directories under the OS temporary directory are removed.
  for (const p of new Set(packets)) if (path.dirname(p) === os.tmpdir() && path.basename(p).startsWith('playmaker-packet-')) fs.rmSync(p, { recursive: true, force: true });
  if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('playmaker-harness-')) fs.rmSync(tmp, { recursive: true, force: true });
}
