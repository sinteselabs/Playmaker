#!/usr/bin/env node
// Independent specialist packets and explicit CLI/native execution. No provider is silently called.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, ROLES, digest, routeContract, specialistPrompt, synthesize, validateContract, validateResult } from './lib/specialists.mjs';
import { acquireLock, unlockAbandoned } from './lib/lock.mjs';
import { ensureExcluded } from './lib/launch.mjs';
import { reviewPacketText } from './lib/handoff.mjs';
import { detectDenied, detectQuota } from './lib/outcome.mjs';
import { git, isWin, killTree, pidAlive, quoteWin, readJson, repoRoot, runCommand, which, writeJsonAtomic } from './lib/util.mjs';

const argv = process.argv.slice(2);
const [cmd, argument] = argv;
const option = (key) => argv.includes(key) ? argv[argv.indexOf(key) + 1] : undefined;
const root = repoRoot();
const print = (value) => console.log(JSON.stringify(value, null, 2));
const read = (file) => { const value = readJson(path.resolve(file)); if (!value) throw new Error(`cannot read JSON ${file}`); return value; };
const requireValid = (errors) => { if (errors.length) throw new Error(errors.join('; ')); };
const home = root && path.join(root, '.playmaker', 'invocations');
const invocationDir = (id) => {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id || '')) throw new Error('invalid invocation id');
  return path.join(home, id);
};
const inside = (parent, child) => { const rel = path.relative(parent, child); return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };
const stateFile = (dir) => path.join(dir, 'state.json');
const stamp = (dir, patch) => writeJsonAtomic(stateFile(dir), { ...readJson(stateFile(dir), {}), ...patch, updatedAt: new Date().toISOString() });
const inputFile = (dir) => path.join(dir, 'invocation.json');
const load = () => { const dir = invocationDir(argument); return { dir, inv: read(inputFile(dir)), state: read(stateFile(dir)) }; };

function routing(c) {
  const nativeCapabilities = option('--native-capabilities') ? read(option('--native-capabilities')) : {};
  const available = Object.entries(ADAPTERS).filter(([id, a]) => id === 'native' ? Object.keys(nativeCapabilities).length : which(a.bin)).map(([id]) => id);
  return routeContract(c, { nativeCapabilities, available, preferred: option('--adapter') });
}

function prepare(c) {
  requireValid(validateContract(c));
  const route = routing(c);
  if (!route.selected) throw new Error(`no adapter satisfies the contract: ${JSON.stringify(route)}`);
  const dir = invocationDir(c.id);
  ensureExcluded(root);
  fs.mkdirSync(home, { recursive: true });
  // Exclusive mkdir is the durable idempotency key. An existing partial packet needs recovery.
  if (fs.existsSync(dir)) {
    const old = readJson(inputFile(dir));
    if (old?.contractDigest === digest(c)) return { ...old, reused: true };
    throw new Error('invocation id already exists with different or incomplete intent; inspect it and use a new id');
  }
  fs.mkdirSync(dir);
  stamp(dir, { state: 'preparing', acknowledgedIntent: c.id, contractDigest: digest(c) });
  let workspace;
  try {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-packet-'));
    stamp(dir, { workspace });
    fs.mkdirSync(path.join(workspace, 'inputs'));
    fs.mkdirSync(path.join(dir, 'evidence'));
    const artifacts = c.artifacts.map((a) => {
      const source = path.resolve(root, a.path);
      if (!inside(root, source) || /(^|[\\/])(?:\.git|\.playmaker|\.env(?:\.[^\\/]*)?)(?:[\\/]|$)/.test(a.path)) throw new Error(`artifact path is not eligible: ${a.path}`);
      let bytes;
      if (a.revision) {
        const revision = git(root, 'rev-parse', '--verify', `${a.revision}^{commit}`);
        // readTree returns text/binary unchanged; use a child with a bounded buffer.
        bytes = execFileSync('git', ['show', `${revision}:${a.path.replace(/\\/g, '/')}`], { cwd: root, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
      } else {
        const real = fs.realpathSync(source);
        if (!inside(fs.realpathSync(root), real) || !fs.statSync(real).isFile() || fs.statSync(real).size > 2 * 1024 * 1024) throw new Error('artifact must be a regular file inside repository, at most 2 MiB');
        bytes = fs.readFileSync(real);
      }
      if (bytes.length > 2 * 1024 * 1024) throw new Error('artifact exceeds 2 MiB');
      if (a.normalization === 'lf') bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
      const sourceSha256 = digest(bytes);
      if (a.sourceSha256 && a.sourceSha256 !== sourceSha256) throw new Error(`source identity changed: ${a.id}`);
      if (a.view === 'design') bytes = Buffer.from(reviewPacketText(bytes.toString('utf8')));
      if (a.sha256 && a.sha256 !== digest(bytes)) throw new Error(`pinned artifact identity changed: ${a.id}`);
      const name = `${a.id}${path.extname(a.path).replace(/[^.a-z0-9]/gi, '').slice(0, 12)}`;
      fs.writeFileSync(path.join(workspace, 'inputs', name), bytes);
      return { id: a.id, file: `inputs/${name}`, sha256: digest(bytes), sourceSha256, normalization: a.normalization || null, view: a.view || null, revision: a.revision || null };
    });
    const selected = route.candidates.find((a) => a.adapter === route.selected);
    const inv = { schemaVersion: 1, id: c.id, contract: c, contractDigest: digest(c), artifacts, workspace, adapter: route.selected, routing: selected, methodVersion: ROLES[c.role].version, promptVersion: 1, createdAt: new Date().toISOString() };
    if (selected.kind === 'handoff') inv.deadlineAt = new Date(Date.now() + c.budget.timeoutSec * 1000).toISOString();
    fs.writeFileSync(path.join(workspace, 'packet.md'), specialistPrompt(inv));
    writeJsonAtomic(path.join(workspace, 'packet.json'), { schemaVersion: 1, id: inv.id, contractDigest: inv.contractDigest, criteria: c.criteria, artifacts: inv.artifacts, provenance: c.provenance || null });
    inv.manifestDigest = digest(fs.readFileSync(path.join(workspace, 'packet.json')));
    inv.packetDigest = digest(fs.readFileSync(path.join(workspace, 'packet.md')));
    writeJsonAtomic(inputFile(dir), inv);
    stamp(dir, { state: selected.kind === 'handoff' ? 'awaiting_result' : 'prepared' });
    return inv;
  } catch (e) {
    stamp(dir, { state: 'interrupted', error: e.message, workspace });
    throw e;
  }
}

function validateInputs(inv) {
  for (const a of inv.artifacts) {
    const file = path.join(inv.workspace, a.file);
    if (!inside(fs.realpathSync(inv.workspace), fs.realpathSync(file)) || digest(fs.readFileSync(file)) !== a.sha256) throw new Error(`input artifact changed: ${a.id}`);
  }
  if (digest(fs.readFileSync(path.join(inv.workspace, 'packet.md'))) !== inv.packetDigest) throw new Error('specialist packet changed');
  if (digest(fs.readFileSync(path.join(inv.workspace, 'packet.json'))) !== inv.manifestDigest) throw new Error('specialist manifest changed');
}

function collect(dir, inv, result, measurements = {}) {
  if (inv.deadlineAt && Date.now() > Date.parse(inv.deadlineAt)) {
    stamp(dir, { state: 'blocked', failureKind: 'timeout', error: 'native handoff deadline exceeded; host cancellation remains the host responsibility' });
    throw new Error('native handoff deadline exceeded; use a new invocation id');
  }
  validateInputs(inv);
  requireValid(validateResult(result, inv));
  if (inv.contract.role === 'uiux-qa') {
    const receipt = readJson(path.join(dir, 'runtime.json'));
    const evidence = result.runtimeEvidence;
    if (!receipt?.readyAt || receipt.invocationId !== inv.id || !evidence || evidence.url !== inv.contract.runtime.url || !Array.isArray(evidence.journeys) || !Array.isArray(evidence.visuals) || !evidence.visuals.length) throw new Error('UI QA needs a runtime readiness receipt, journeys and visual evidence');
    for (const c of inv.contract.criteria) {
      const j = evidence.journeys.find((x) => x.criterionId === c.id);
      if (!j || !Array.isArray(j.steps) || !j.steps.length || !j.expected || !j.actual || typeof j.persistenceChecked !== 'boolean' || !j.viewport) throw new Error(`missing reproducible journey for ${c.id}`);
    }
    for (const v of evidence.visuals) {
      const file = path.resolve(dir, 'evidence', v.path || '');
      if (!inside(path.join(dir, 'evidence'), file) || !inside(fs.realpathSync(path.join(dir, 'evidence')), fs.realpathSync(file)) || digest(fs.readFileSync(file)) !== v.sha256) throw new Error('visual evidence identity mismatch');
      const bytes = fs.readFileSync(file);
      const image = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) || (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP');
      if (!image) throw new Error('visual evidence must be a PNG, JPEG or WebP image; text is not a screenshot');
    }
  }
  writeJsonAtomic(path.join(dir, 'result.json'), { ...result, execution: measurements });
  stamp(dir, { state: 'completed', resultStatus: result.status, completedAt: new Date().toISOString(), measurements });
  return result;
}

function spawnCli(bin, args, options) {
  if (isWin) {
    const executable = path.isAbsolute(bin) ? bin : which(bin) || bin;
    if (/\.(?:exe|com)$/i.test(executable)) return spawn(executable, args, { ...options, windowsHide: true });
    return spawn([quoteWin(executable), ...args.map(quoteWin)].join(' '), [], { ...options, shell: true, windowsHide: true });
  }
  return spawn(bin, args, { ...options, detached: true });
}

async function execute(dir, inv, state) {
  if (state.state === 'completed') return { reused: true, result: read(path.join(dir, 'result.json')) };
  if (!['prepared'].includes(state.state)) throw new Error(`invocation is ${state.state}; recover interrupted operations and use a fresh id for retries`);
  if (inv.adapter === 'native') throw new Error('native execution is a host handoff: create a fresh host agent with packet.md and collect its result');
  validateInputs(inv);
  const adapter = ADAPTERS[inv.adapter];
  const help = runCommand(adapter.bin, inv.adapter === 'codex' ? ['exec', '--help'] : ['--help'], { timeout: 10000 });
  const flags = inv.adapter === 'codex' ? ['--ephemeral', '--ignore-user-config', '--no-subagents', '--sandbox', '--skip-git-repo-check'] : ['--restricted', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--tools'];
  if (help.status !== 0 || flags.some((f) => !help.stdout.includes(f))) throw new Error('installed CLI cannot attest required flags; upgrade it or choose another adapter');
  const version = runCommand(adapter.bin, ['--version'], { timeout: 10000 });
  const resultFile = path.join(dir, 'response.txt');
  const prompt = 'Read packet.md in this directory. Carry out only that specialist contract and return its JSON result.';
  const args = inv.adapter === 'codex'
    ? ['exec', '--ephemeral', '--ignore-user-config', '--no-subagents', '--sandbox', 'read-only', '--skip-git-repo-check', '-o', resultFile, prompt]
    : ['-p', prompt, '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--tools', 'Read,Grep,Glob'];
  if (inv.contract.model) args.push(inv.adapter === 'codex' ? '-m' : '--model', inv.contract.model);
  const startedAt = Date.now();
  stamp(dir, { state: 'running', ownerPid: process.pid, providerVersion: version.stdout.trim(), args, startedAt: new Date(startedAt).toISOString() });
  const logFile = path.join(dir, 'log.txt');
  const fd = fs.openSync(logFile, 'a');
  const diagnosticsFile = path.join(dir, 'diagnostics.txt');
  const diagnosticsFd = fs.openSync(diagnosticsFile, 'a');
  let child;
  let timedOut = false;
  let timer;
  const cleanup = () => { if (child?.pid) killTree(child.pid); };
  process.once('SIGTERM', cleanup);
  process.once('SIGINT', cleanup);
  try {
    child = spawnCli(adapter.bin, args, { cwd: inv.workspace, stdio: ['ignore', fd, diagnosticsFd] });
    stamp(dir, { childPid: child.pid });
    timer = setTimeout(() => { timedOut = true; cleanup(); }, inv.contract.budget.timeoutSec * 1000);
    const exited = await new Promise((resolve) => {
      child.once('error', (e) => resolve({ error: e.message }));
      child.once('close', (code) => resolve({ code }));
    });
    const log = fs.readFileSync(logFile, 'utf8').slice(-200000);
    const diagnostics = fs.readFileSync(diagnosticsFile, 'utf8').slice(-200000);
    const quota = detectQuota(diagnostics + (exited.code !== 0 ? `\n${log}` : ''));
    const denied = detectDenied(diagnostics);
    if (readJson(stateFile(dir))?.state === 'cancelled') return { state: 'cancelled' };
    if (timedOut || exited.error || exited.code !== 0 || quota || denied.length) {
      const failureKind = quota ? 'quota' : timedOut ? 'timeout' : denied.length ? 'permission' : 'infrastructure';
      stamp(dir, { state: 'blocked', failureKind, exitCode: exited.code, error: exited.error, quota, denied });
      return { state: 'blocked', failureKind };
    }
    const raw = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : log;
    let result;
    try { result = JSON.parse(raw); } catch { const block = raw.match(/```json\s*\n([\s\S]*?)\n```/); if (!block) throw new Error('no JSON result'); result = JSON.parse(block[1]); }
    return collect(dir, inv, result, { durationMs: Date.now() - startedAt, providerVersion: version.stdout.trim(), model: inv.contract.model || 'CLI default (exact model unverified)', costUsd: null, tokens: null });
  } catch (e) {
    stamp(dir, { state: 'blocked', failureKind: 'invalid-result', error: e.message });
    throw e;
  } finally {
    clearTimeout(timer);
    cleanup();
    process.removeListener('SIGTERM', cleanup);
    process.removeListener('SIGINT', cleanup);
    fs.closeSync(fd);
    fs.closeSync(diagnosticsFd);
  }
}

async function serve(dir, inv) {
  const spec = inv.contract.runtime;
  if (!spec) throw new Error('invocation has no runtime');
  const remainingMs = inv.deadlineAt ? Date.parse(inv.deadlineAt) - Date.now() : inv.contract.budget.timeoutSec * 1000;
  if (remainingMs <= 0) throw new Error('runtime handoff deadline already exceeded');
  validateInputs(inv);
  // Refuse an already-serving endpoint: never mistake a user's existing app for isolated test data.
  try { await fetch(spec.url, { signal: AbortSignal.timeout(500), redirect: 'error' }); throw new Error('runtime endpoint already responds; choose a unique port'); }
  catch (e) { if (e.message.includes('already responds')) throw e; }
  const fd = fs.openSync(path.join(dir, 'runtime.log'), 'a');
  let child;
  let stop;
  let exit;
  const stopped = new Promise((resolve) => { stop = resolve; });
  const cleanup = () => { if (child?.pid) killTree(child.pid); stop(); };
  process.once('SIGTERM', cleanup);
  process.once('SIGINT', cleanup);
  const timer = setTimeout(cleanup, inv.deadlineAt ? Math.max(1, Date.parse(inv.deadlineAt) - Date.now()) : remainingMs);
  try {
    child = spawnCli(spec.command, spec.args, { cwd: inv.workspace, stdio: ['ignore', fd, fd], env: { ...process.env, PLAYMAKER_INVOCATION_ID: inv.id } });
    child.once('error', (e) => { exit = e.message; stop(); });
    child.once('close', (code) => { exit = `runtime exited ${code}`; stop(); });
    const deadline = Date.now() + spec.readyTimeoutSec * 1000;
    writeJsonAtomic(path.join(dir, 'runtime.json'), { invocationId: inv.id, ownerPid: process.pid, childPid: child.pid, state: 'starting', url: spec.url });
    let ready = false;
    while (Date.now() < deadline && !exit) {
      try { const r = await fetch(spec.url, { signal: AbortSignal.timeout(500), redirect: 'error' }); if (r.ok) { ready = true; break; } } catch { /* retry until bounded readiness deadline */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error(exit || 'runtime readiness deadline exceeded');
    writeJsonAtomic(path.join(dir, 'runtime.json'), { invocationId: inv.id, ownerPid: process.pid, childPid: child.pid, state: 'ready', readyAt: new Date().toISOString(), url: spec.url });
    print({ state: 'ready', url: spec.url, evidenceDirectory: path.join(dir, 'evidence'), note: 'Keep this foreground command alive while host browser QA runs.' });
    await stopped;
  } finally {
    clearTimeout(timer);
    cleanup();
    process.removeListener('SIGTERM', cleanup);
    process.removeListener('SIGINT', cleanup);
    fs.closeSync(fd);
    const receipt = readJson(path.join(dir, 'runtime.json'), {});
    writeJsonAtomic(path.join(dir, 'runtime.json'), { ...receipt, state: 'stopped', stoppedAt: new Date().toISOString(), exit });
  }
}

async function main() {
  if (cmd === 'roles') return print(ROLES);
  if (!root) throw new Error('run inside the target git repository');
  if (cmd === 'validate' || cmd === 'route' || cmd === 'prepare') {
    const c = read(argument);
    requireValid(validateContract(c));
    if (cmd === 'validate') return print({ valid: true });
    if (cmd === 'route') return print(routing(c));
    return print(prepare(c));
  }
  if (cmd === 'adjudicate') {
    const ids = argument?.split(',') || [];
    const rows = ids.map((id) => { const dir = invocationDir(id); return { invocation: read(inputFile(dir)), result: read(path.join(dir, 'result.json')) }; });
    if (!rows.length || rows.some((r) => digest({ question: r.invocation.contract.question, criteria: r.invocation.contract.criteria, artifacts: r.invocation.artifacts }) !== digest({ question: rows[0].invocation.contract.question, criteria: rows[0].invocation.contract.criteria, artifacts: rows[0].invocation.artifacts }))) throw new Error('adjudication requires identical question, criteria and artifact versions');
    return print(synthesize(rows));
  }
  const { dir, inv, state } = load();
  if (cmd === 'status') return print({ invocation: inv, state, deadlineExceeded: state.state !== 'completed' && inv.deadlineAt ? Date.now() > Date.parse(inv.deadlineAt) : false, runtime: readJson(path.join(dir, 'runtime.json')), result: readJson(path.join(dir, 'result.json')) });
  if (cmd === 'cancel') {
    if (state.state === 'running' && state.childPid) killTree(state.childPid);
    const runtime = readJson(path.join(dir, 'runtime.json'));
    if (runtime?.state === 'ready' || runtime?.state === 'starting') {
      killTree(runtime.childPid);
      writeJsonAtomic(path.join(dir, 'runtime.json'), { ...runtime, state: 'stopped', stoppedAt: new Date().toISOString(), cancelled: true });
    }
    if (state.state !== 'completed') stamp(dir, { state: 'cancelled', cancelledAt: new Date().toISOString() });
    return print(read(stateFile(dir)));
  }
  if (cmd === 'recover' && argv.includes('--unlock')) unlockAbandoned(path.join(dir, 'operation.lock'));
  const release = acquireLock(path.join(dir, cmd === 'serve' ? 'runtime.lock' : 'operation.lock'));
  try {
    const currentState = read(stateFile(dir));
    if (cmd === 'run') return print(await execute(dir, inv, currentState));
    if (cmd === 'serve') {
      if (currentState.state !== 'awaiting_result') throw new Error('only a native handoff awaiting a result can start its QA runtime');
      return await serve(dir, inv);
    }
    if (cmd === 'collect') {
      if (currentState.state === 'completed') throw new Error('result already collected; invocation is immutable');
      if (currentState.state !== 'awaiting_result') throw new Error('only a native handoff awaiting a result can be collected');
      if (!option('--file')) throw new Error('collect needs --file result.json');
      return print(collect(dir, inv, read(option('--file')), { provenance: 'host-attested native execution', costUsd: null, tokens: null }));
    }
    if (cmd === 'recover') {
      if (currentState.state === 'running' && !pidAlive(currentState.ownerPid)) {
        if (currentState.childPid) killTree(currentState.childPid);
        stamp(dir, { state: 'interrupted', failureKind: 'infrastructure', note: 'No automatic retry; inspect artifacts and use a fresh invocation id.' });
      }
      return print(read(stateFile(dir)));
    }
    throw new Error('usage: specialist roles | validate|route|prepare contract.json | run|serve|status|cancel|recover id | collect id --file result.json | adjudicate id,id');
  } finally { release(); }
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`playmaker specialist: ${e.message}`); process.exitCode = 2; });
}
