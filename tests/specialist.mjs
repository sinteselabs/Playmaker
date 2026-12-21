import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ADAPTERS, digest, routeContract, specialistPrompt, synthesize, validateContract, validateResult } from '../scripts/lib/specialists.mjs';
import { workerIdFor } from '../scripts/lib/identity.mjs';
import { evaluate } from '../scripts/lib/evaluation.mjs';

const c = JSON.parse(fs.readFileSync(new URL('../examples/specialist-spec.json', import.meta.url), 'utf8'));
assert.deepEqual(validateContract(c), []);
assert.ok(validateContract({ ...c, artifacts: [{ id: 'x', path: '../private' }] }).length);
assert.ok(validateContract({ ...c, permissions: { write: true, tools: ['read'] } }).length);
assert.ok(validateContract({ ...c, criteria: [...c.criteria, c.criteria[0]] }).length);
assert.ok(validateContract({ ...c, budget: { timeoutSec: 0 } }).length);
for (const bad of [
  { ...c, role: 'constructor' },
  { ...c, role: '__proto__' },
  { ...c, permissions: { write: false, tools: {} } },
  { ...c, model: { name: 'bad' } },
  { ...c, criteria: [null, null] },
  { ...c, artifacts: [null, null] },
  { ...c, criteria: {}, provenance: {kind:'blueprint', taskId:'task', spec:{path:'spec.md',sha256:'a'.repeat(64)},plan:{path:'plan.md',sha256:'b'.repeat(64)},criteria:[{id:'ac-01',taskId:'task',localId:'AC-01',artifactId:'spec'}]} },
  { ...c, artifacts: [{id:'spec',path:'spec.md',view:'design',normalization:'lf'}] },
  { ...c, artifacts: [{id:'spec',path:'spec.md',sha256:'bad'}] },
]) {
  assert.doesNotThrow(() => validateContract(bad), 'invalid contract shapes return diagnostics');
  assert.ok(validateContract(bad).length);
}
assert.equal(routeContract(c, { available: ['codex'] }).selected, 'codex');
assert.equal(routeContract(c, { available: ['native', 'codex'], nativeCapabilities: { freshContext: true, readOnly: true } }).selected, 'native');
assert.equal(routeContract({ ...c, requires: ['memoryIsolation'] }).selected, null, 'unknown/unsupported isolation cannot be promised');
assert.equal(routeContract(c, { available: [] }).selected, null);
assert.equal(ADAPTERS.native.kind, 'handoff');
const ui = JSON.parse(fs.readFileSync(new URL('../examples/specialist-ui.json', import.meta.url), 'utf8'));
assert.equal(routeContract(ui, { available: ['codex', 'claude'] }).selected, null, 'no browser capability is invented for CLIs');
assert.ok(validateContract({ ...ui, runtime: { ...ui.runtime, url: 'https://production.example.com' } }).length);

const inv = { id: c.id, contract: c, contractDigest: digest(c), artifacts: [{ id: 'spec', file: 'inputs/spec.md', sha256: digest('spec') }] };
const r = { schemaVersion: 1, invocationId: inv.id, contractDigest: inv.contractDigest, status: 'pass', artifacts: inv.artifacts.map(({ id, sha256 }) => ({ id, sha256 })), criteria: c.criteria.map(({ id }) => ({ id, status: 'met', evidence: ['spec:1'] })), findings: [], unknowns: [] };
assert.deepEqual(validateResult(r, inv), []);
assert.ok(validateResult({ ...r, invocationId: 'another' }, inv).length);
assert.ok(validateResult({ ...r, artifacts: [{ id: 'spec', sha256: 'old' }] }, inv).length);
assert.ok(validateResult({ ...r, unknowns: ['not observed'] }, inv).length);
assert.ok(validateResult({ ...r, criteria: r.criteria.map((x) => ({ ...x, evidence: [] })) }, inv).length);
assert.ok(validateResult({ ...r, criteria: {} }, inv).length);
for (const bad of [{ ...r, criteria: [null] }, { ...r, findings: [null] }, { ...r, findings: [{ criterionId: 'response', severity: 'info', artifactId: 'spec', observation: 'x', evidence: 'spec:1', inference: '', unknowns: [null] }] }]) {
  assert.doesNotThrow(() => validateResult(bad, inv), 'malformed model output returns diagnostics');
  assert.ok(validateResult(bad, inv).length);
}
const reserved = { ...inv, contract: { ...c, criteria: [{ id: 'constructor', text: 'A valid criterion name' }] } };
assert.equal(synthesize([{ invocation: reserved, result: { ...r, criteria: [{ id: 'constructor', status: 'met', evidence: ['spec:1'] }] } }])[0].criterionId, 'constructor');
const failure = { ...r, status: 'fail', criteria: r.criteria.map((x) => ({ ...x, status: 'unmet' })) };
assert.match(synthesize([{ invocation: inv, result: r }, { invocation: { ...inv, id: 'independent' }, result: { ...failure, invocationId: 'independent' } }])[0].decision, /disagreement/);
assert.ok(!specialistPrompt(inv).includes('author rationale'));
const long = 'a'.repeat(31);
assert.ok(workerIdFor(long, '-r2').length <= 31);
assert.notEqual(workerIdFor(long, '-r2'), workerIdFor('a'.repeat(30) + 'b', '-r2'));
assert.equal(workerIdFor('api', '-r2'), 'api-r2');

const suite = { schemaVersion: 1, id: 'seed', cases: [{ id: 'bug', criteria: ['a', 'b'], expectedFindings: ['a'] }, { id: 'clean', criteria: ['a', 'b'], expectedFindings: [] }] };
const versions = { cli: 'fake', model: 'fake', prompt: 'v1', tools: 'fake' };
const trials = [
  { caseId: 'bug', condition: 'specialist', trial: 1, findings: ['a'], status: 'fail', versions, durationMs: 12, costUsd: null },
  { caseId: 'bug', condition: 'generalist', trial: 1, findings: ['b'], status: 'fail', versions },
  { caseId: 'clean', condition: 'specialist', trial: 1, findings: [], status: 'pass', versions },
];
const report = evaluate(suite, trials);
assert.equal(report.summary['development/specialist'].recall, 1);
assert.equal(report.summary['development/generalist'].falsePositives, 1);
assert.equal(report.summary['development/generalist'].missedFindings, 1);
assert.equal(report.summary['development/specialist'].measuredCostUsd, null, 'unknown cost is not zero');
assert.ok(report.warnings.some((s) => /baseline coverage/.test(s)));
assert.throws(() => evaluate(suite, [...trials, trials[0]]), /duplicate/);
assert.throws(() => evaluate(suite, [{ ...trials[0], findings: ['invented'] }]), /criterion/);
const blockedReport=evaluate(suite,[{...trials[0],status:'blocked',findings:[]}]);
assert.equal(blockedReport.summary['development/specialist'].attempts,1);
assert.equal(blockedReport.summary['development/specialist'].trials,0);
assert.equal(blockedReport.summary['development/specialist'].correctness,null);
assert.equal(blockedReport.summary['development/specialist'].missedFindings,0);
assert.equal(blockedReport.coverage[0].specialist,0);
assert.equal(blockedReport.trials[0].evaluated,false);
assert.equal(evaluate(suite,[...trials,{...trials[0],trial:2,status:'blocked',findings:[]}]).summary['development/specialist'].recall,1);
console.log('specialist contracts, routing, evidence and eval scoring: ok');
