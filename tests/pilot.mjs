// HTTP and actual client-script behavior in a small DOM harness. Not visual browser evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from '../examples/blueprint-pilot/server.mjs';
import { blueprintRecord, specialistContract, preflight } from '../scripts/lib/handoff.mjs';
import { validateContract } from '../scripts/lib/specialists.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plan = 'examples/blueprint-pilot/plan.md', spec = 'examples/blueprint-pilot/specs/01-01-saved-filters.md';
const task = {id:'01-01-saved-filters',spec,blueprint:blueprintRecord(root,plan,spec),owns:[spec],deps:[]};
const board = {source:{plan},tasks:[task]};
assert.equal(task.blueprint.readiness,'unreviewed'); assert.equal(task.blueprint.criteria.length,8);
assert.equal(preflight(root,board).ok,false,'a supplied implementation is not design approval');
const options = JSON.parse(fs.readFileSync(new URL('../examples/blueprint-pilot/qa-options.json',import.meta.url)));
const contract = specialistContract(root,board,task,{...options,id:'pilot-qa',role:'uiux-qa'});
assert.deepEqual(validateContract(contract),[]); assert.equal(contract.criteria.length,8); assert.equal(contract.artifacts.length,4);

const products = JSON.parse(fs.readFileSync(new URL('../examples/blueprint-pilot/products.json', import.meta.url)));
const html = fs.readFileSync(new URL('../examples/blueprint-pilot/catalog.html', import.meta.url), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const server = createServer();
server.listen(0, '127.0.0.1'); await once(server, 'listening');
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(`${base}/saude`)).json(), { ok: true });
  assert.deepEqual(await (await fetch(`${base}/produtos`)).json(), products.filter(p => p.aVenda));
  assert.ok((await (await fetch(base)).text()).includes('Filtros salvos'));
  assert.equal((await fetch(`${base}/missing`)).status, 404);
  assert.equal((await fetch(`${base}/_qa`)).status,404,'QA routes are opt-in');
  assert.equal((await fetch(`${base}/_qa/report`,{method:'POST',body:'{}'})).status,404);
} finally { await new Promise(resolve => server.close(resolve)); }

let recorded;
const qaServer=createServer({qa:true,onReport:r=>recorded=r});qaServer.listen(0,'127.0.0.1');await once(qaServer,'listening');
try {
  const base=`http://127.0.0.1:${qaServer.address().port}`;
  assert.ok((await(await fetch(`${base}/_qa`)).text()).includes('actual browser checks'));
  assert.equal((await fetch(`${base}/_qa/report`,{method:'POST',body:JSON.stringify({passed:true})})).status,200);
  assert.deepEqual(recorded,{passed:true});
  assert.equal((await fetch(`${base}/_qa/report`,{method:'POST',body:'invalid'})).status,400);
} finally {await new Promise(resolve=>qaServer.close(resolve));}

function page({ storage = new Map(), brokenRead = false, brokenWrite = false, data = products, failed = false } = {}) {
  class Element {
    constructor(tag = '') { this.tag = tag; this.value = ''; this.children = []; this.textContent = ''; this.disabled = false; this.hidden = false; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    add(item) { this.children.push(item); }
    get options() { return this.children; }
    setAttribute(k, v) { this[k] = v; }
    focus() { this.focused = true; }
  }
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
  let requests = 0, settle;
  const document = { getElementById: get, createElement: tag => new Element(tag) };
  const context = { document, Intl, Option: function(text, value) { const e = new Element('option'); e.textContent = text; e.value = value; return e; }, localStorage: { getItem: k => { if (brokenRead) throw Error(); return storage.get(k) ?? null; }, setItem: (k, v) => { if (brokenWrite) throw Error(); storage.set(k, v); } }, fetch: () => { requests++; return new Promise(resolve => { settle = () => resolve({ ok: !failed, json: async () => data }); }); } };
  vm.runInNewContext(script, context);
  const ready = async () => { settle(); await new Promise(resolve => setImmediate(resolve)); };
  const save = name => { get('preset-name').value = name; get('save-form').onsubmit({ preventDefault() {} }); };
  return { get, ready, save, storage, requests: () => requests, fail: v => { failed = v; } };
}
const p = page();
assert.equal(p.get('save').disabled, true); assert.match(p.get('status').textContent, /Carregando/);
await p.ready();
assert.equal(p.get('save').disabled, false); assert.equal(p.get('results').children.length, 3);
assert.match(p.get('results').children[0].children[2].textContent, /25,90/);
p.get('query').value = '  CADERNO  '; p.get('category').value = 'Papelaria'; p.get('query').oninput();
assert.equal(p.get('results').children.length, 2);
p.save('  Meus cadernos  '); assert.equal(p.get('presets').children.length, 1);
p.save('MEUS CADERNOS'); assert.match(p.get('feedback').textContent, /Já existe/);
p.save('😀'.repeat(31)); assert.match(p.get('feedback').textContent, /30/);
p.save('😀'.repeat(30)); p.save('Terceiro'); p.save('Quarto'); assert.match(p.get('feedback').textContent, /Limite/);
assert.equal(p.get('presets').children.length, 3);
assert.equal(p.requests(), 1, 'filtering and presets use the already loaded products');
const reloaded = page({ storage: p.storage }); await reloaded.ready();
assert.equal(reloaded.get('presets').children.length, 3); assert.equal(reloaded.get('query').value, ''); assert.equal(reloaded.get('results').children.length, 3);
reloaded.get('presets').children[0].children[1].onclick(); assert.equal(reloaded.get('results').children.length, 2);
reloaded.get('presets').children[0].children[2].onclick(); assert.equal(reloaded.get('presets').children.length, 2);
const missing = page({ storage: p.storage, data: products.filter(p => p.categoria !== 'Papelaria') }); await missing.ready();
missing.get('presets').children[0].children[1].onclick(); assert.match(missing.get('category').options.at(-1).textContent, /indisponível/); assert.equal(missing.get('results').children.length, 0);
missing.get('category').value = ''; missing.get('query').value = ''; missing.get('category').onchange(); assert.equal(missing.get('results').children.length, 1);
const corrupt = page({ storage: new Map([['playmaker-pilot-presets-v1', '{broken']]) }); await corrupt.ready(); corrupt.save('Only memory'); assert.match(corrupt.get('feedback').textContent, /apenas nesta página/);
const quota = page({ brokenWrite: true }); await quota.ready(); quota.save('Quota'); assert.match(quota.get('warning').textContent, /só nesta página/);
const denied = page({ brokenRead: true }); await denied.ready(); assert.match(denied.get('warning').textContent, /indisponível/);
const error = page({ failed: true }); await error.ready(); assert.equal(error.get('save').disabled, true); assert.equal(error.get('retry').hidden, false); assert.match(error.get('error').textContent, /Não foi possível/);
error.fail(false); const retry = error.get('retry').onclick(); await error.ready(); await retry; assert.equal(error.get('save').disabled, false); assert.equal(error.requests(), 2);
const empty = page({ data: [] }); await empty.ready(); assert.match(empty.get('status').textContent, /Nenhum produto disponível/);
const accents = page(); await accents.ready(); accents.get('query').value = 'sintese'; accents.get('query').oninput(); assert.equal(accents.get('results').children.length, 0, 'case folding does not remove accents');
console.log('Pilot HTTP routes, filtering, persistence, limits, missing categories and failure recovery: ok (DOM harness; no visual assertion)');
