// Blueprint draft -> reviewed preparation -> workers -> source-bound specialist packet.
// Fake workers test lifecycle invariants; their acknowledgement is not a model-quality result.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installFakes } from './lib/fakes.mjs';
import { textDigest } from '../scripts/lib/handoff.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-handoff-'));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(path.join(repo, 'docs', 'specs'), { recursive: true });
const env = installFakes(path.join(tmp, 'bin'), ['claude', 'codex']);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const invoke = (name, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', name), ...args], { cwd: repo, env, encoding: 'utf8' });
const run = (...args) => invoke('board.mjs', ...args);
const good = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.trim() ? JSON.parse(r.stdout) : null; };
const write = (name, data) => fs.writeFileSync(path.join(repo, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2));
const boardFile = path.join(repo, '.playmaker', 'board.json');
const board = () => JSON.parse(fs.readFileSync(boardFile, 'utf8'));
const manifestFile = path.join(tmp, 'preparation.json');
const a = '01-01-api', b = '01-02-ui', c = '02-01-report';
const specPath = (id) => `docs/specs/${id}.md`;
const spec = (id, readiness, needs) => `# ${id}\n\n**Phase:** 1 · Base · **Situation:** not started · **Needs:** ${needs}\n\n## Done when\n- [ ] **AC-01:** Return and render categories consistently.\n\n## Tests\n- Integration evidence: compare producer and consumer category representations.\n\n## Context for implementation\nOnly local fixture data; no external services.\n**Design readiness:** ${readiness}\n\n## Where in the code\nsrc/${id}/\n\n## Review\nPREVIOUS REVIEWER TEXT MUST NOT REACH INDEPENDENT REVIEWERS.\n`;
write('docs/plan.md', `# Plan\n\n### Phase 1\n1. API: producer. Spec: \`specs/${a}.md\`\n2. UI: consumer. Spec: \`specs/${b}.md\`\n\n### Phase 2\n1. Report: consumer. Spec: \`specs/${c}.md\`\n`);
for (const [id, state, needs] of [[a, 'ready', 'Nothing'], [b, 'unreviewed', 'Nothing'], [c, 'ready', '01-01']]) write(specPath(id), spec(id, state, needs));
git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Handoff'); git('config', 'user.email', 'handoff@example.invalid'); git('add', '.'); git('commit', '-qm', 'planning fixture');
const packets = [];
const native = path.join(tmp, 'native.json');
fs.writeFileSync(native, JSON.stringify({ freshContext: true, readOnly: true }));
const configuration = (id) => {
  const task = board().tasks.find((t) => t.id === id);
  const evidence = '.playmaker/design-review.txt';
  return { id, spec: task.blueprint.spec, readiness: 'ready', owns: [task.spec, `src/${id}/`], resources: [], deps: task.deps, gates: [`node -e "process.exit(0)"`], gatePrerequisites: [], interfaces: { provides: [], requires: [] }, sources: [], scopeReviewed: true, dependenciesReviewed: true, review: { verdict: 'approved', reviewer: 'synthetic-integration-host', unresolved: [], evidence: [{ path: evidence, sha256: textDigest(fs.readFileSync(path.join(repo, evidence), 'utf8')) }] } };
};
const prepare = (entries, selected = 'all', extra = []) => { fs.writeFileSync(manifestFile, JSON.stringify({ schemaVersion: 1, tasks: entries })); return run('prepare', selected, '--file', manifestFile, ...extra); };
const exportContract = (id, invocation) => good(run('contract', id, '--id', invocation));

try {
  const draft = good(run('import', 'docs/plan.md'));
  assert.equal(fs.existsSync(boardFile), false);
  assert.deepEqual(draft.tasks.find((t) => t.id === c).deps, [a], 'explicit dependencies replace broad phase barriers');
  assert.equal(run('import', 'docs/plan.md', '--write').status, 0);
  write('.playmaker/design-review.txt', 'Synthetic test-host receipt, not a real specialist verdict.\n');
  assert.equal(run('validate').status, 0, 'a valid draft is structurally valid');
  assert.equal(run('preflight', '--json').status, 2);
  assert.deepEqual(good(run('ready', '--json')).batch, []);
  assert.equal(run('start', '--dry-run').status, 2);
  assert.equal(fs.existsSync(path.join(repo, '.playmaker', 'runs')), false, 'draft preflight never creates workers');
  assert.equal(prepare([configuration(b)], b).status, 2, 'an unreviewed spec cannot be promoted by import or a misleading receipt');
  assert.equal(board().tasks.find((t) => t.id === b).attempts || 0, 0);

  const producer = configuration(a);
  const consumer = configuration(c);
  producer.interfaces.provides = [{ name: 'category', contract: { all: null, selected: 'string' } }];
  consumer.interfaces.requires = [{ taskId: a, name: 'category', contract: { all: '', selected: 'string' } }];
  assert.equal(prepare([producer, consumer], 'all').status, 2); // b also lacks an entry, and the interface conflicts.
  const conflict = prepare([producer, consumer], c);
  assert.equal(conflict.status, 2);
  // Prepare a producer first so the conflicting consumer can be checked against its actual contract.
  good(prepare([producer], a));
  const mismatch = JSON.parse(prepare([consumer], c).stdout);
  assert.ok(mismatch.issues.some((i) => i.code === 'interface-conflict'));
  assert.equal(board().tasks.find((t) => t.id === c).preparation, undefined);
  const badGate = { ...producer, gatePrerequisites: [{ gate: producer.gates[0], taskId: b }] };
  assert.ok(JSON.parse(prepare([badGate], a).stdout).issues.some((i) => i.code === 'gate-prerequisite-missing'));
  const noScope = { ...producer, owns: [specPath(a)] };
  assert.ok(JSON.parse(prepare([noScope], a).stdout).issues.some((i) => i.code === 'scope-incomplete'));
  const unresolved = { ...producer, review: { ...producer.review, unresolved: ['producer exports are inconsistent'] } };
  assert.equal(prepare([unresolved], a).status, 2);
  const missingDependency = { ...consumer, deps: [] };
  assert.ok(JSON.parse(prepare([missingDependency], c).stdout).issues.some((i) => i.code === 'dependency-missing'));
  consumer.interfaces.requires[0].contract = { selected: 'string', all: null }; // Key order is not an interface conflict.
  const preview = good(prepare([consumer], c, ['--dry-run']));
  assert.equal(preview.written, false);
  assert.equal(board().tasks.find((t) => t.id === c).preparation, undefined);
  good(prepare([consumer], c));
  assert.deepEqual(good(run('ready', '--json')).batch, [a], 'blocked design does not hold unrelated prepared tasks');

  // Context/evidence and task-local criterion identity survive export without carrying prior reviews.
  const firstContract = exportContract(b, 'review-before');
  const otherContract = exportContract(c, 'review-other');
  assert.notEqual(firstContract.criteria[0].id, otherContract.criteria[0].id);
  assert.equal(firstContract.provenance.criteria[0].localId, 'AC-01');
  assert.match(firstContract.provenance.sourceConstraints, /local fixture data/);
  assert.match(firstContract.provenance.evidenceRequirements, /producer and consumer/);
  const contractFile = path.join(tmp, 'contract.json');
  fs.writeFileSync(contractFile, JSON.stringify(firstContract));
  const packet = good(invoke('specialist.mjs', 'prepare', contractFile, '--adapter', 'native', '--native-capabilities', native));
  packets.push(packet.workspace);
  const payload = fs.readFileSync(path.join(packet.workspace, packet.artifacts[0].file), 'utf8');
  assert.ok(!payload.includes('PREVIOUS REVIEWER'));
  assert.ok(!payload.includes('Design readiness'));
  assert.equal(packet.artifacts[0].sourceSha256, firstContract.provenance.spec.sha256);
  assert.ok(fs.readFileSync(path.join(packet.workspace, 'packet.md'), 'utf8').includes(firstContract.criteria[0].id));

  // Editing text preserves IDs but invalidates preparation and old exported input pins.
  write(specPath(b), spec(b, 'ready', 'Nothing').replace('consistently.', 'consistently after a reload.'));
  assert.equal(run('contract', b, '--id', 'stale-contract').status, 2);
  good(run('refresh', b));
  const revised = exportContract(b, 'review-after');
  assert.equal(revised.criteria[0].id, firstContract.criteria[0].id);
  assert.notEqual(revised.provenance.spec.sha256, firstContract.provenance.spec.sha256);
  fs.writeFileSync(contractFile, JSON.stringify({ ...firstContract, id: 'stale-packet' }));
  assert.equal(invoke('specialist.mjs', 'prepare', contractFile, '--adapter', 'native', '--native-capabilities', native).status, 2);
  const interruptedState = JSON.parse(fs.readFileSync(path.join(repo, '.playmaker', 'invocations', 'stale-packet', 'state.json'), 'utf8'));
  packets.push(interruptedState.workspace);
  good(prepare([configuration(b)], b));
  const uncommitted = JSON.parse(run('preflight', b, '--json').stdout);
  assert.ok(uncommitted.tasks[0].issues.some((i) => i.code === 'source-not-on-base'));
  git('add', '.'); git('commit', '-qm', 'resolve UI design');
  assert.equal(run('preflight', b, '--json').status, 0);
  const currentB = fs.readFileSync(path.join(repo, specPath(b)), 'utf8');
  write(specPath(b), currentB.replace('**AC-01:**', '**AC-99:**'));
  assert.equal(run('refresh', b).status, 2, 'refresh cannot silently drop or renumber acceptance IDs');
  write(specPath(b), currentB);

  // Change configuration after preparation: source truth alone is not execution approval.
  const mutable = board(); mutable.tasks.find((t) => t.id === a).resources.push('new-database'); write('.playmaker/board.json', mutable);
  assert.ok(JSON.parse(run('preflight', a, '--json').stdout).tasks[0].issues.some((i) => i.code === 'preparation-stale'));
  mutable.tasks.find((t) => t.id === a).resources = []; write('.playmaker/board.json', mutable);

  // Execute an approved task, then distinguish delivery notes from changes to reviewed design.
  const runnable = board(); runnable.tasks.find((t) => t.id === b).status = 'postponed'; runnable.tasks.find((t) => t.id === a).instructions = 'WRITE: src/01-01-api/value.txt'; write('.playmaker/board.json', runnable);
  producer.gates = [`node -e "const fs=require('fs');if(fs.existsSync('.mutate-design'))fs.appendFileSync('docs/plan.md',' changed by gate');"`];
  good(prepare([producer], a));
  const start = run('start'); assert.equal(start.status, 0, start.stderr);
  good(run('wait', '--timeout-min', '1'));
  const delivered = board().tasks.find((t) => t.id === a);
  const deliverySpec = path.join(delivered.worktree, specPath(a));
  const originalSpec = fs.readFileSync(deliverySpec, 'utf8');
  const deliveredPlan = path.join(delivered.worktree,'docs/plan.md');
  const originalPlan = fs.readFileSync(deliveredPlan,'utf8');
  fs.writeFileSync(path.join(delivered.worktree,'.mutate-design'),'test-only');
  assert.equal(run('integrate',a).status,2,'a gate cannot replace design after the initial review check');
  assert.equal(board().tasks.find(t=>t.id===a).facts?.verified,undefined,'design mutation is not recorded as verification');
  fs.unlinkSync(path.join(delivered.worktree,'.mutate-design')); fs.writeFileSync(deliveredPlan,originalPlan);
  fs.writeFileSync(deliverySpec, originalSpec.replace('consistently.', 'differently.'));
  assert.equal(run('integrate', a).status, 2, 'a builder cannot rewrite reviewed design');
  fs.writeFileSync(deliverySpec, originalSpec + '\nDelivery reviewer notes only.\n');
  execFileSync('git', ['add', '--', specPath(a)], { cwd: delivered.worktree });
  execFileSync('git', ['commit', '-qm', 'delivery notes'], { cwd: delivered.worktree });
  good(run('integrate', a));
  assert.equal(board().tasks.find((t) => t.id === a).status, 'to_test');
  assert.equal(exportContract(a, 'qa-after-delivery').provenance.criteria[0].localId, 'AC-01');
  assert.deepEqual(good(run('ready', '--json')).batch, [c]);
  console.log('Blueprint draft/readiness, preflight, provenance, stale review and worker integration: ok');
} finally {
  if (fs.existsSync(boardFile)) run('stop');
  for (const packet of packets.filter(Boolean)) if (path.dirname(packet) === os.tmpdir() && path.basename(packet).startsWith('playmaker-packet-')) fs.rmSync(packet, { recursive: true, force: true });
  if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('playmaker-handoff-')) fs.rmSync(tmp, { recursive: true, force: true });
}
