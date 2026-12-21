// Blueprint preparation is an explicit host acknowledgement, not approval inferred from Markdown.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { designMetadata, designText } from './blueprint.mjs';
import { digest } from './specialists.mjs';

const list = (v) => Array.isArray(v);
const nonempty = (v) => typeof v === 'string' && Boolean(v.trim());
const strings = (v) => list(v) && v.every(nonempty);
const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
export const fingerprint = (v) => digest(JSON.stringify(canonical(v)));
export const normalizeText = (v) => String(v).replace(/\r\n/g, '\n');
export const textDigest = (v) => digest(normalizeText(v));
export const guarded = (board, task) => Boolean(task.blueprint || (board.source?.plan && task.spec));
export const gatesFor = (board, task) => [...new Set([...(board.gates || []), ...(task.gates || [])])];
const relative = (root, target) => { const p = path.relative(root, target); return p && p !== '..' && !p.startsWith(`..${path.sep}`) && !path.isAbsolute(p); };

export function sourceRef(root, named, { evidence = false } = {}) {
  if (!nonempty(named) || path.isAbsolute(named) || /^[a-z]:/i.test(named) || named.split(/[\\/]/).includes('..')) throw new Error('source must be a repository-relative path without traversal');
  const normalized = named.replace(/\\/g, '/').replace(/^\.\//, '');
  if (/(^|\/)(\.git|\.env(?:\.[^/]*)?)(\/|$)/i.test(normalized) || (!evidence && /(^|\/)\.playmaker(\/|$)/i.test(normalized))) throw new Error(`ineligible source ${named}`);
  const base = fs.realpathSync.native(root);
  const target = fs.realpathSync.native(path.resolve(root, named));
  if (!relative(base, target) || !fs.statSync(target).isFile() || fs.statSync(target).size > 2 * 1024 * 1024) throw new Error(`source is outside the repository or oversized: ${named}`);
  const bytes = fs.readFileSync(target);
  if (bytes.includes(0)) throw new Error(`source is not a text artifact: ${named}`);
  const text = normalizeText(bytes.toString('utf8'));
  return { path: path.relative(base, target).split(path.sep).join('/'), sha256: textDigest(text), normalization: 'lf', text };
}
const identity = ({ path, sha256, normalization }) => ({ path, sha256, normalization });

export function blueprintRecord(root, plan, spec) {
  const p = sourceRef(root, plan);
  const s = sourceRef(root, spec);
  return { schemaVersion: 1, plan: identity(p), spec: identity(s), designDigest: textDigest(designText(s.text)), ...designMetadata(s.text) };
}

export function taskBrief(text, spec) {
  return `${text.trim()}\n\n## When you deliver\nThis task comes from the project's plan, and the spec above is \`${spec}\`. When you finish, fill in that file the sections it leaves for the delivery (what was delivered, and how to test it), and keep the rest of it as it is.\n`;
}

export function resolveNeeds(board, task) {
  const needs = task.blueprint?.needs;
  if (!list(needs)) return { deps: [], issues: [] }; // Missing declarations require an explicit dependenciesReviewed receipt.
  const deps = [];
  const issues = [];
  for (const name of needs) {
    const found = board.tasks.filter((t) => t.id === name || t.spec === name || t.id.startsWith(`${name}-`));
    if (found.length !== 1) issues.push(`dependency ${name} is ${found.length ? 'ambiguous' : 'unknown'}`);
    else deps.push(found[0].id);
  }
  return { deps: [...new Set(deps)], issues };
}

const configOf = (board, task) => ({
  id: task.id, spec: task.spec, blueprint: task.blueprint, brief: task.brief, instructions: task.instructions || '',
  owns: task.owns, shared: task.shared || [], resources: task.resources || [], deps: task.deps || [],
  gates: gatesFor(board, task), interfaces: task.interfaces, gatePrerequisites: task.gatePrerequisites,
});

function configurationIssues(board, task) {
  const issues = [];
  const add = (code, message) => issues.push({ code, message });
  if (!strings(task.owns) || !task.owns.length || !task.owns.some((p) => p !== task.spec && p !== board.source?.plan)) add('scope-incomplete', 'owns must name deliverables beyond the imported spec placeholder');
  for (const field of ['owns', 'shared']) {
    for (const name of list(task[field]) ? task[field] : []) if (!nonempty(name) || path.isAbsolute(name) || /^[a-z]:/i.test(name) || name.split(/[\\/]/).includes('..') || /^\.git(?:\/|$)/.test(name)) add('scope-invalid', `${field} contains an invalid path`);
  }
  if (!strings(task.resources)) add('resources-unreviewed', 'resources must be explicitly listed, including [] when none');
  if (!strings(gatesFor(board, task)) || !gatesFor(board, task).length) add('gates-incomplete', 'at least one concrete verification command is required');
  const known = new Set(board.tasks.map((t) => t.id));
  if (!strings(task.deps)) add('dependencies-incomplete', 'deps must be an explicit list');
  for (const dependency of task.deps || []) if (!known.has(dependency) || dependency === task.id) add('dependency-invalid', `invalid dependency ${dependency}`);
  const declared = resolveNeeds(board, task);
  for (const message of declared.issues) add('dependency-unresolved', message);
  for (const dep of declared.deps) if (!task.deps.includes(dep)) add('dependency-missing', `spec explicitly requires ${dep}`);
  const closure = new Set();
  const visit = (id, trail) => {
    if (trail.includes(id)) { add('dependency-cycle', [...trail, id].join(' -> ')); return; }
    if (closure.has(id)) return;
    closure.add(id);
    for (const dep of board.tasks.find((t) => t.id === id)?.deps || []) visit(dep, [...trail, id]);
  };
  for (const dep of task.deps || []) visit(dep, [task.id]);
  if (!list(task.gatePrerequisites)) add('gate-prerequisites-unreviewed', 'gatePrerequisites must be explicitly listed, including []');
  for (const prerequisite of task.gatePrerequisites || []) {
    if (!prerequisite || !gatesFor(board, task).includes(prerequisite.gate) || !known.has(prerequisite.taskId) || (prerequisite.taskId !== task.id && !closure.has(prerequisite.taskId))) add('gate-prerequisite-missing', 'a gate requires work outside this task and its dependency closure');
  }
  const interfaces = task.interfaces;
  if (!interfaces || !list(interfaces.provides) || !list(interfaces.requires)) add('interfaces-unreviewed', 'interfaces.provides and interfaces.requires must be explicit lists');
  const provided = new Set();
  for (const entry of interfaces?.provides || []) {
    if (!nonempty(entry?.name) || entry.contract == null || provided.has(entry.name)) add('interface-invalid', 'provided interfaces need unique names and explicit contracts');
    provided.add(entry?.name);
  }
  for (const entry of interfaces?.requires || []) {
    const producer = board.tasks.find((t) => t.id === entry?.taskId);
    if (!producer || !closure.has(producer.id)) { add('interface-dependency-missing', 'an interface producer must be in the dependency closure'); continue; }
    const offered = producer.interfaces?.provides?.find((p) => p.name === entry.name);
    if (!offered || entry.contract == null || fingerprint(offered.contract) !== fingerprint(entry.contract)) add('interface-conflict', `${task.id} and ${producer.id} disagree on interface ${entry.name}`);
  }
  return issues;
}

/** Validate all selected acknowledgements before writing any preparation. */
export function prepareBoard(root, board, manifest, selected, now = new Date().toISOString()) {
  if (manifest?.schemaVersion !== 1 || !list(manifest.tasks)) throw new Error('preparation requires schemaVersion:1 and tasks');
  const next = structuredClone(board);
  const configured = [];
  const problems = [];
  const entries = new Map();
  for (const entry of manifest.tasks) {
    if (!entry || entries.has(entry.id)) throw new Error('duplicate or malformed preparation task');
    entries.set(entry.id, entry);
  }
  for (const id of selected) {
    const task = next.tasks.find((t) => t.id === id);
    const entry = entries.get(id);
    const problem = (code, message) => problems.push({ id, code, message });
    if (!task || !entry || !guarded(next, task)) { problem('task-missing', 'select an imported task and its preparation entry'); continue; }
    if (!['not_started', 'rework', 'refix', 'postponed'].includes(task.status || 'not_started')) { problem('task-active', 'cannot replace preparation while work is delivered, running or integrated'); continue; }
    try {
      const current = blueprintRecord(root, next.source.plan, task.spec);
      if (!task.blueprint || current.spec.sha256 !== task.blueprint.spec.sha256 || current.plan.sha256 !== task.blueprint.plan.sha256) { problem('source-stale', 'source changed or legacy import needs refresh; run board refresh first'); continue; }
      if (entry.spec?.path !== task.spec || entry.spec?.sha256 !== current.spec.sha256) problem('review-source-mismatch', 'review must identify the exact current spec');
      if (entry.readiness !== 'ready' || ['blocked', 'unreviewed'].includes(current.readiness)) problem('design-not-ready', 'resolve blocked/unreviewed design in the spec before approving execution');
      if (['owns', 'resources', 'deps', 'gates'].some((field) => !strings(entry[field])) || !list(entry.gatePrerequisites) || !entry.interfaces || !list(entry.interfaces.provides) || !list(entry.interfaces.requires)) { problem('configuration-incomplete', 'explicit owns/resources/deps/gates/gatePrerequisites/interfaces are required'); continue; }
      if (!entry.review || entry.review.verdict !== 'approved' || !nonempty(entry.review.reviewer) || !list(entry.review.unresolved) || entry.review.unresolved.length || !list(entry.review.evidence) || !entry.review.evidence.length) problem('review-incomplete', 'an approved reviewer receipt with evidence and no unresolved findings is required');
      if (entry.dependenciesReviewed !== true || entry.scopeReviewed !== true) problem('configuration-unreviewed', 'dependenciesReviewed and scopeReviewed must be explicitly acknowledged');
      const reviewEvidence = (entry.review?.evidence || []).map((ref) => {
        const actual = sourceRef(root, ref?.path, { evidence: true });
        if (actual.sha256 !== ref.sha256) throw new Error('review evidence identity mismatch');
        return identity(actual);
      });
      const sources = (entry.sources || []).map((ref) => {
        const actual = sourceRef(root, ref?.path);
        if (actual.sha256 !== ref.sha256) throw new Error('canonical source identity mismatch');
        return identity(actual);
      });
      const oldIds = new Set(task.blueprint.criteria.map((c) => c.localId));
      if ([...oldIds].some((old) => !current.criteria.some((c) => c.localId === old))) problem('criterion-removed', 'acceptance IDs must survive refresh/review');
      for (const field of ['owns', 'resources', 'deps', 'gates', 'gatePrerequisites', 'interfaces']) task[field] = structuredClone(entry[field]);
      task.preparation = { schemaVersion: 1, state: 'ready', approvedAt: now, review: structuredClone(entry.review), reviewEvidence, sources, dependenciesReviewed: true, scopeReviewed: true };
      configured.push(task);
    } catch (e) { problem('preparation-invalid', e.message); }
  }
  for (const task of configured) {
    const issues = configurationIssues(next, task);
    problems.push(...issues.map((issue) => ({ id: task.id, ...issue })));
    if (!task.blueprint.criteria.length || new Set(task.blueprint.criteria.map((c) => c.localId)).size !== task.blueprint.criteria.length) problems.push({ id: task.id, code: 'criteria-incomplete', message: 'supply unique stable AC/CA IDs before preparation' });
    if (!normalizeText(task.brief).startsWith(sourceRef(root, task.spec).text.trim())) problems.push({ id: task.id, code: 'brief-stale', message: 'brief must start with the current spec; refresh it before preparation' });
    task.preparation.contractDigest = fingerprint(configOf(next, task));
  }
  return { board: next, ok: problems.length === 0, issues: problems };
}

export function preflight(root, board, { base } = {}) {
  const tasks = board.tasks.map((task) => {
    if (!guarded(board, task)) return { id: task.id, ok: true, mode: 'manual-board', issues: [] };
    const issues = [];
    const add = (code, message) => issues.push({ code, message });
    if (!task.preparation || task.preparation.state !== 'ready') add('not-prepared', 'import is a draft; use board prepare with a reviewed preparation manifest');
    if (!task.blueprint) add('legacy-import', 'run board refresh to capture source identity and design metadata');
    else {
      if (['blocked', 'unreviewed'].includes(task.blueprint.readiness)) add('design-not-ready', `design is ${task.blueprint.readiness}`);
      if (!task.blueprint.criteria.length) add('criteria-incomplete', 'no stable acceptance IDs were found');
      const refs = [task.blueprint.spec, task.blueprint.plan, ...(task.preparation?.sources || []), ...(task.preparation?.reviewEvidence || [])];
      const designPaths = new Set([task.blueprint.spec, task.blueprint.plan, ...(task.preparation?.sources || [])].map((ref) => ref.path));
      for (const ref of refs) {
        try {
          const actual = sourceRef(root, ref.path, { evidence: true });
          if (actual.sha256 !== ref.sha256) add('source-stale', `source or review evidence changed: ${ref.path}`);
          // Evidence may live in ignored run state. Design sources must reach workers via the base commit.
          if (base && designPaths.has(ref.path)) {
            const committed = execFileSync('git', ['show', `${base}:${ref.path}`], { cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
            if (textDigest(committed) !== ref.sha256) add('source-not-on-base', `commit the reviewed source on ${base}: ${ref.path}`);
          }
        } catch (e) { add('source-unavailable', `${ref.path}: ${e.message.split('\n')[0]}`); }
      }
    }
    try { issues.push(...configurationIssues(board, task)); } catch (e) { add('configuration-invalid', e.message); }
    if (task.preparation && task.preparation.contractDigest !== fingerprint(configOf(board, task))) add('preparation-stale', 'execution configuration changed after preparation');
    return { id: task.id, ok: issues.length === 0, mode: 'blueprint', readiness: task.preparation?.state === 'ready' && !issues.length ? 'ready' : task.blueprint?.readiness || 'unverified', declaredReadiness: task.blueprint?.readiness || 'unverified', issues };
  });
  return { schemaVersion: 1, ok: tasks.every((t) => t.ok), tasks };
}

export function qualifiedCriterionId(taskId, localId) {
  const name = `${taskId}-${localId}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return `${name.slice(0, 55)}-${digest(JSON.stringify([taskId, localId])).slice(0, 8)}`;
}

/** Rebase and verification commands must not replace reviewed design inputs. */
export function deliveryDesignIssues(root, task) {
  const issues = [];
  try {
    if (textDigest(designText(sourceRef(root, task.spec).text)) !== task.blueprint.designDigest) issues.push('delivery changed the reviewed spec design');
    for (const ref of [task.blueprint.plan, ...(task.preparation?.sources || [])]) {
      if (ref.path === task.spec) continue;
      if (sourceRef(root, ref.path).sha256 !== ref.sha256) issues.push(`delivery changed reviewed source ${ref.path}`);
    }
  } catch (error) { issues.push(error.message); }
  return issues;
}

/** Remove delivery/review notes and readiness judgements from independent review inputs. */
export function reviewPacketText(text) {
  return designText(text).split('\n').filter((line) => !/^\s*\*\*(?:Design readiness|Prontid[aã]o[^*]*):\*\*/i.test(line)).join('\n').trim();
}

export function specialistContract(root, board, task, options) {
  if (!guarded(board, task) || !task.blueprint) throw new Error('contract export requires a refreshed Blueprint task');
  const record = blueprintRecord(root, board.source.plan, task.spec);
  if ((record.spec.sha256 !== task.blueprint.spec.sha256 && record.designDigest !== task.blueprint.designDigest) || record.plan.sha256 !== task.blueprint.plan.sha256) throw new Error('source changed; refresh the imported task before exporting a contract');
  if (!record.criteria.length || new Set(record.criteria.map((c) => c.localId)).size !== record.criteria.length) throw new Error('stable unique acceptance IDs are required');
  const source = sourceRef(root, task.spec);
  const artifacts = [{ id: 'spec', path: source.path, normalization: 'lf', view: 'design', sourceSha256: source.sha256, sha256: textDigest(reviewPacketText(source.text)) }, ...(task.preparation?.sources || []).map((ref, i) => ({ id: `source-${i + 1}`, ...ref }))];
  for (const extra of options.artifacts || []) {
    if (artifacts.some((a) => a.id === extra.id)) throw new Error('duplicate specialist artifact id');
    const current = sourceRef(root, extra.path);
    artifacts.push({ id: extra.id, path: current.path, sha256: current.sha256, normalization: 'lf' });
  }
  const criteria = record.criteria.map((c) => ({ id: qualifiedCriterionId(task.id, c.localId), text: c.text }));
  return { schemaVersion: 1, id: options.id, role: options.role || 'spec-comprehension', question: options.question || 'Independently assess this task against every supplied acceptance criterion and its source constraints. Report missing decisions, conflicts and unobserved behavior.', context: 'independent', artifacts, criteria,
    permissions: { write: false, tools: options.role === 'uiux-qa' ? ['read', 'browser'] : ['read'] }, budget: options.budget || { timeoutSec: 300 }, requires: options.requires || [], ...(options.runtime ? { runtime: options.runtime } : {}),
    provenance: { kind: 'blueprint', taskId: task.id, spec: record.spec, plan: record.plan, criteria: criteria.map((c, i) => ({ id: c.id, taskId: task.id, localId: record.criteria[i].localId, artifactId: 'spec' })), sourceConstraints: reviewPacketText(record.context), evidenceRequirements: record.evidence, dependencies: task.deps || [], interfaces: task.interfaces || null },
  };
}
