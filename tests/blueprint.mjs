import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { designMetadata, designText } from '../scripts/lib/blueprint.mjs';
import { blueprintRecord, deliveryDesignIssues, qualifiedCriterionId, reviewPacketText, textDigest } from '../scripts/lib/handoff.mjs';

const spec = '# Store\n\n**Phase:** 1 · Base · **Situation:** not started · **Needs:** 01-01, 01-02\n\n## Done when\n- [ ] **AC-01:** Save a filter.\n- [x] **AC-02.1:** Reload preserves it.\n\n## Tests\n- Browser: save, reload and compare state.\n\n## Context for implementation\nUse category null for All.\n**Design readiness:** **blocked**, producer interface conflicts.\n\n## Where in the code\napp/store.mjs\n\n## Review\nPrevious reviewer approved AC-01.\n- [x] **AC-01:** A duplicate inside review is not another criterion.\n';
const meta = designMetadata(spec);
assert.equal(meta.readiness, 'blocked');
assert.deepEqual(meta.needs, ['01-01', '01-02']);
assert.deepEqual(meta.criteria.map((c) => c.localId), ['AC-01', 'AC-02.1']);
assert.match(meta.evidence, /Browser/);
assert.match(meta.scope, /app\/store/);
assert.equal(designMetadata('**Prontidão de design:** pronta\n**Depende de:** Nada.').readiness, 'ready');
assert.deepEqual(designMetadata('**Prontidão de design:** pronta\n**Depende de:** Nada.').needs, []);
assert.equal(designMetadata('**Design readiness:** not reviewed').readiness, 'unreviewed');
assert.equal(designMetadata('**Situation:** done').readiness, 'unverified', 'delivery status is not approval');
assert.equal(designMetadata('**Needs:** somebody must decide').needs, null, 'unclear dependencies are not silently none');
assert.ok(!reviewPacketText(spec).includes('Previous reviewer'));
assert.ok(!reviewPacketText(spec).includes('Design readiness'));
assert.ok(reviewPacketText(spec).includes('category null'));
assert.equal(textDigest(designText(spec + '\nMore review text')), textDigest(designText(spec)), 'delivery review notes do not rewrite the design');
assert.equal(textDigest(spec.replace(/\n/g, '\r\n')), textDigest(spec));
assert.notEqual(qualifiedCriterionId('task-a', 'AC-01'), qualifiedCriterionId('task-b', 'AC-01'));
assert.notEqual(qualifiedCriterionId('task', 'AC-01.2'), qualifiedCriterionId('task', 'AC-01-2'));
assert.ok(qualifiedCriterionId('a'.repeat(31), 'AC-' + '1'.repeat(60)).length <= 64);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-design-'));
try {
  fs.writeFileSync(path.join(tmp,'spec.md'),spec); fs.writeFileSync(path.join(tmp,'plan.md'),'Plan'); fs.writeFileSync(path.join(tmp,'source.md'),'Canonical');
  const task = {spec:'spec.md',blueprint:blueprintRecord(tmp,'plan.md','spec.md'),preparation:{sources:[{path:'source.md',sha256:textDigest('Canonical')}]}};
  assert.deepEqual(deliveryDesignIssues(tmp,task),[]);
  fs.appendFileSync(path.join(tmp,'spec.md'),'\nDelivery review notes'); assert.deepEqual(deliveryDesignIssues(tmp,task),[]);
  fs.writeFileSync(path.join(tmp,'spec.md'),spec.replace('Save a filter.','Rewrite the design.')); assert.match(deliveryDesignIssues(tmp,task)[0],/spec design/);
  fs.writeFileSync(path.join(tmp,'spec.md'),spec); fs.appendFileSync(path.join(tmp,'plan.md'),' changed'); assert.match(deliveryDesignIssues(tmp,task)[0],/plan.md/);
  fs.writeFileSync(path.join(tmp,'plan.md'),'Plan'); fs.appendFileSync(path.join(tmp,'source.md'),' changed'); assert.match(deliveryDesignIssues(tmp,task)[0],/source.md/);
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
console.log('Blueprint metadata, canonical identities and qualified criteria: ok');
