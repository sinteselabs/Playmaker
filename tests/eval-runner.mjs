// The live runner's entry point, with fake CLIs only. No model calls or quality measurement.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {installFakes} from './lib/fakes.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'playmaker-eval-runner-'));
try {
  const env=installFakes(path.join(temp,'bin'),['codex']);
  const run=(...args)=>spawnSync(process.execPath,[path.join(root,'evals','run-spec.mjs'),...args],{env,cwd:temp,encoding:'utf8'});
  assert.equal(run().status,0,'default invocation does not run models');
  assert.notEqual(run('--run','--adapter','unknown').status,0);
  const out=path.join(temp,'output'),args=['--run','--inline','--repetitions','1','--out',out];
  const execution=run(...args);assert.equal(execution.status,0,execution.stdout+execution.stderr);
  const text=fs.readFileSync(path.join(out,'trials.json'),'utf8'),rows=JSON.parse(text);
  assert.equal(rows.length,4);
  for(const row of rows){
    assert.equal(row.status,'pass','fake reviewer emits a valid result, not a seeded quality outcome');
    assert.match(row.result.invocationId,/^review-[a-f0-9]{16}$/);
    assert.ok(!/ambiguous|clear|specialist|generalist/.test(row.result.invocationId),'model-visible IDs cannot disclose expected case labels');
    assert.equal(row.inputMode,'inline');assert.equal(row.costUsd,null);
  }
  for(const caseId of ['ambiguous-spec','clear-spec']){
    const pair=rows.filter(r=>r.caseId===caseId);
    assert.equal(pair[0].sourceSha256,pair[1].sourceSha256,'conditions receive identical source bytes');
    assert.notEqual(pair[0].promptSha256,pair[1].promptSha256,'the compared methods are explicit');
  }
  assert.notEqual(run(...args).status,0,'existing receipts cannot be overwritten');
  assert.equal(fs.readFileSync(path.join(out,'trials.json'),'utf8'),text);
  console.log('Live evaluation opt-in, opaque IDs, paired sources and immutable receipts: ok (fake CLIs)');
}finally{if(path.dirname(temp)===os.tmpdir()&&path.basename(temp).startsWith('playmaker-eval-runner-'))fs.rmSync(temp,{recursive:true,force:true});}
