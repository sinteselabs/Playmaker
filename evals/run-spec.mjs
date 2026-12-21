// Opt-in, sequential live development evaluation. Never runs from npm test/CI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, ROLES, specialistPrompt, validateResult } from '../scripts/lib/specialists.mjs';
import { runCommand } from '../scripts/lib/util.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (!args.includes('--run')) { console.log('Opt-in live calls: node evals/run-spec.mjs --run --out <directory> [--repetitions 3]'); process.exit(0); }
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name)+1] : fallback;
const out = path.resolve(option('--out', '.playmaker/live-spec'));
const adapter = option('--adapter', 'codex');
const inline = args.includes('--inline');
if (!['codex','claude'].includes(adapter)) throw Error('adapter must be codex or claude');
const repetitions = Number(option('--repetitions', '3'));
if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 20) throw Error('repetitions must be 1-20');
fs.mkdirSync(out, {recursive:true});
const version = runCommand(adapter,['--version']);
if (version.status !== 0) throw Error(`${adapter} CLI unavailable`);
const cases = ['ambiguous-spec','clear-spec'];
const trials = [];
for (let trial=1; trial<=repetitions; trial++) for (const caseId of cases) {
  // Alternate order to avoid always favoring one condition by execution time.
  for (const condition of trial % 2 ? ['generalist','specialist'] : ['specialist','generalist']) {
    const label = `${caseId}-${condition}-${trial}`;
    // Case names like "ambiguous" or "clear" would disclose the expected answer.
    const id = `review-${digest(JSON.stringify([caseId,condition,trial])).slice(0,16)}`;
    const outputFile = path.join(out,`${label}.json`);
    if (fs.existsSync(outputFile)) throw Error(`refusing to overwrite ${label}; use a new output directory`);
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(),'playmaker-live-'));
    const source = fs.readFileSync(path.join(root,'evals','specs',caseId==='clear-spec'?'clear.md':'ambiguous.md'),'utf8').replace(/\r\n/g,'\n');
    const criteria = [{id:'response',text:'The response representation is coherent and implementable.'},{id:'recovery',text:'Failure states and recovery behavior are specified enough to implement and test.'}];
    const contract = {schemaVersion:1,id,role:'spec-comprehension',question:'Review whether this specification can be implemented consistently. Report consequential gaps and avoid inventing requirements.',context:'independent',artifacts:[{id:'spec',path:'spec.md'}],criteria,permissions:{write:false,tools:['read']},budget:{timeoutSec:120}};
    const inv = {id,contract,contractDigest:digest(contract),artifacts:[{id:'spec',file:'inputs/spec.md',sha256:digest(source)}]};
    let prompt = specialistPrompt(inv);
    if (condition==='generalist') {
      prompt=prompt.replace('# Playmaker specialist packet','# Software review packet').replace(/^Role:.*$/m,'General software reviewer. Context: independent.');
      for (const [i, method] of ROLES['spec-comprehension'].method.entries()) prompt=prompt.replace(`${i+1}. ${method}`,'');
      prompt=prompt.replace('Question:','Review the supplied specification as a general software reviewer.\nQuestion:');
    }
    fs.mkdirSync(path.join(workspace,'inputs'));
    fs.writeFileSync(path.join(workspace,'inputs','spec.md'),source);
    fs.writeFileSync(path.join(workspace,'packet.md'),prompt);
    fs.writeFileSync(path.join(workspace,'packet.json'),JSON.stringify({id,contractDigest:inv.contractDigest,artifacts:inv.artifacts,criteria}));
    const started = Date.now();
    console.log(`Running ${label}`);
    const responsePath = path.join(workspace,'response.json');
    const request='Read packet.md and only its selected inputs. Return exactly the required JSON review.';
    if(inline&&adapter!=='codex')throw Error('inline pilot currently supports codex only');
    const cliArgs=adapter==='codex'?['--ask-for-approval','never','exec','--ephemeral','--ignore-user-config','--no-subagents','--sandbox','read-only','--skip-git-repo-check','--json','-o',responsePath,inline?'-':request]:['-p',request,'--restricted','--safe-mode','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--no-session-persistence','--tools','Read,Grep,Glob','--output-format','json'];
    const input=inline?`This is a text-only review trial. Do not call tools or read files. All selected input bytes and the complete output schema are supplied below. Return only the required JSON.\n\n${prompt}\n\n## Attached artifact: inputs/spec.md\n${source}`:undefined;
    const result = runCommand(adapter,cliArgs,{cwd:workspace,input,timeout:125000,maxBuffer:4*1024*1024});
    const row = {caseId,condition,trial,findings:[],status:'blocked',versions:{cli:version.stdout.trim(),model:'CLI default; exact model unverified',prompt:`${condition}-v1/${digest(prompt)}`,tools:adapter==='codex'?'Codex read-only sandbox; ephemeral; user config ignored; no subagents':'Claude restricted/safe-mode; Read/Grep/Glob; strict empty MCP; no session persistence; managed behavior unverified'},durationMs:Date.now()-started,costUsd:null,interventions:0,sourceSha256:digest(source),promptSha256:digest(prompt)};
    if(inline){row.versions.tools='Text-only inline inputs; no tool calls allowed; Codex read-only sandbox';row.inputMode='inline';row.promptSha256=digest(input);row.versions.prompt=`${condition}-inline-v1/${row.promptSha256}`;}
    try {
      const diagnostics=`${result.stdout||''}\n${result.stderr||''}`;
      if(/usage_limit_reached|weekly limit|rate_limit_error/i.test(diagnostics)){row.failureKind='quota';throw Error('provider quota reached before a valid review');}
      if(/approval request failed/i.test(diagnostics)){row.failureKind='permission';throw Error('host approval channel unavailable');}
      if (result.status!==0) throw Error(result.error?.code || `CLI exit ${result.status}`);
      if(inline&&/"type":"(?:command_execution|tool_call|mcp_tool_call|web_search)"/.test(result.stdout))throw Error('inline trial attempted tool use');
      let raw;
      if(adapter==='claude'){
        const envelope=JSON.parse(result.stdout);
        raw=String(envelope.result||'').trim();
        if(envelope.modelUsage) row.versions.model=Object.keys(envelope.modelUsage).join(', ');
        if(Number.isFinite(envelope.total_cost_usd))row.costUsd=envelope.total_cost_usd;
        row.costBasis='CLI-reported API-equivalent cost, not subscription billing';
      }else raw=fs.readFileSync(responsePath,'utf8').trim();
      if(raw.startsWith('```')) raw=raw.replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'');
      const review=JSON.parse(raw), errors=validateResult(review,inv);
      if(errors.length) throw Error(errors.join('; '));
      row.status=review.status;
      row.findings=[...new Set(review.findings.filter(f=>f.severity!=='info').map(f=>f.criterionId))];
      row.result=review;
      row.grading='Provisional criterion-label extraction; inspect original evidence before interpreting quality.';
    } catch(error) { row.failureKind||='unavailable-or-invalid'; row.failure=error.message; }
    fs.writeFileSync(outputFile,JSON.stringify(row,null,2)+'\n');
    trials.push(row);
    fs.writeFileSync(path.join(out,'trials.json'),JSON.stringify(trials,null,2)+'\n');
    // Keep raw diagnostics local, outside published summaries. Never use them as model outcomes.
    fs.writeFileSync(path.join(out,`${label}.log`),`${result.stdout||''}\n${result.stderr||''}`);
    if(path.dirname(workspace)===os.tmpdir()&&path.basename(workspace).startsWith('playmaker-live-')) fs.rmSync(workspace,{recursive:true,force:true});
    console.log(`${label}: ${row.status} ${row.durationMs}ms`);
    if(['quota','permission'].includes(row.failureKind)){console.log(`${row.failureKind}: stopping without retrying.`);process.exitCode=2;process.exit();}
  }
}
