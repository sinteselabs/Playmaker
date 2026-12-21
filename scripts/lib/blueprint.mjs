// Reading a Blueprint plan: its tasks, in phases, each with a spec of its own. Pure functions, no
// Node APIs. Blueprint writes its documents in the project's language, so nothing here depends on
// a heading's wording: a task is a numbered line (or a table row) that names its spec in backticks, a phase is the
// heading above it, and a spec's situation is the second bold label of its first metadata line.

/** The plan's tasks, in order: `{ phase, title, summary, spec }`. */
export function parsePlan(text) {
  const tasks = [];
  let phase = null;
  for (const line of String(text).split(/\r?\n/)) {
    const heading = line.match(/^#{2,4}\s+(.+?)\s*$/);
    if (heading) {
      phase = heading[1];
      continue;
    }
    const row = tableRow(line);
    if (row) {
      tasks.push({ phase, ...row });
      continue;
    }
    const item = line.match(/^\s*\d+\.\s+(.*`([^`]+\.md)`.*)$/);
    if (!item || !/(^|\/)specs\//.test(item[2])) continue;
    const before = item[1].slice(0, item[1].indexOf('`')).replace(/[\s.:—-]+[^\s.:—-]*:?\s*$/, '');
    const colon = before.indexOf(':');
    tasks.push({
      phase,
      title: (colon >= 0 ? before.slice(0, colon) : before).trim(),
      summary: colon >= 0 ? before.slice(colon + 1).trim().replace(/\.$/, '') : '',
      spec: item[2],
    });
  }
  return tasks;
}

/**
 * A task written as a Markdown table row, as agents often lay out the plan:
 * `| 01-01 | Create API | `specs/01-01-api.md` |`. The spec is the cell that names it in backticks,
 * the title the first other cell that is more than a number, the summary the next such cell.
 * Header and separator rows name no spec, so they are skipped like any other line.
 */
function tableRow(line) {
  if (!/^\s*\|.*\|\s*$/.test(line)) return null;
  const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim());
  const spec = cells.map((c) => c.match(/`((?:[^`]*\/)?specs\/[^`]+\.md)`/)).find(Boolean);
  if (!spec) return null;
  const text = cells.filter((c) => c && !c.includes(spec[0]) && !/^[\d.\s-]+$/.test(c)).map((c) => c.replace(/`/g, ''));
  return { title: text[0] || '', summary: (text[1] || '').replace(/\.$/, ''), spec: spec[1] };
}

/** What the first metadata line of a spec says about where the task stands, as written. */
export function specSituation(text) {
  const meta = String(text).split(/\r?\n/).find((l) => /^\*\*[^*]+:\*\*/.test(l.trim()));
  const labels = meta ? [...meta.matchAll(/\*\*[^*]+:\*\*\s*([^·*]+)/g)].map((m) => m[1].trim()) : [];
  return labels[1] || null;
}

/** A board task id from a spec's file name: `specs/01-02-users-api.md` gives `01-02-users-api`. */
export function idFromSpec(spec) {
  const stem = String(spec).split('/').pop().replace(/\.md$/i, '');
  let id = stem
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 31).replace(/-$/, '');
  if (/-r\d+$/.test(id)) id = `${id}x`;
  return id || 'task';
}

const folded = (value) => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Explicit design metadata. Situation describes delivery progress, never design approval. */
export function designMetadata(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const fields = [];
  for (const line of lines) {
    for (const match of line.matchAll(/\*\*([^*]+):\*\*\s*(.*?)(?=\s*[·|]\s*\*\*[^*]+:\*\*|$)/g)) fields.push({ name: folded(match[1]), value: match[2].trim().replace(/^\*\*([^*]+)\*\*/, '$1') });
  }
  const valueOf = (names) => fields.find((f) => names.includes(f.name))?.value ?? null;
  const readinessText = valueOf(['design readiness', 'prontidao de design', 'prontidao do design', 'prontidao do projeto', 'prontidao']);
  const token = folded(readinessText || '').replace(/^[`"'*]+/, '').split(/[\s,;:(.]/)[0];
  const readiness = ['ready', 'pronto', 'pronta'].includes(token) ? 'ready' : ['blocked', 'bloqueado', 'bloqueada'].includes(token) ? 'blocked' : ['unreviewed', 'nao', 'not'].includes(token) ? 'unreviewed' : 'unverified';
  const needsText = valueOf(['needs', 'precisa', 'depende de', 'dependencias', 'requer']);
  let needs = null;
  if (needsText !== null) {
    const normalized = folded(needsText).replace(/[.!]$/, '');
    needs = /^(nothing|none|nada|nenhuma?|nenhum requisito|independent|independente)$/.test(normalized) ? [] : [...new Set(needsText.match(/\b\d{2}-\d{2}(?:-[a-z0-9-]+)?\b/gi) || [])];
    if (!needs.length && !/^(nothing|none|nada|nenhuma?|nenhum requisito|independent|independente)$/.test(normalized)) needs = null;
  }
  const criteria = [];
  const criterionHeadings = ['done when', 'pronto quando', 'acceptance criteria', 'criterios de aceitacao'];
  const hasCriterionHeading = lines.some((line) => /^#{1,6}\s+/.test(line) && criterionHeadings.includes(folded(line.replace(/^#{1,6}\s+/, ''))));
  let inCriteria = !hasCriterionHeading;
  for (const line of designText(text).split('\n')) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading && hasCriterionHeading) { inCriteria = criterionHeadings.includes(folded(heading[1])); continue; }
    if (!inCriteria) continue;
    const m = line.match(/^\s*-\s+\[[ xX]\]\s+(?:\*\*)?((?:AC|CA)-\d+(?:[-.]\d+)*)(?::(?:\*\*)?|\*\*:?)\s*(.+)$/i);
    if (m) criteria.push({ localId: m[1].toUpperCase(), text: m[2].trim() });
  }
  const section = (names) => {
    let active = false;
    const content = [];
    for (const line of lines) {
      const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
      if (heading) { if (active) break; active = names.includes(folded(heading[1])); continue; }
      if (active) content.push(line);
    }
    return content.join('\n').trim();
  };
  return { readiness, readinessText, needs, needsText, criteria,
    context: section(['context for implementation', 'contexto para implementacao']),
    evidence: section(['tests', 'testes']),
    scope: section(['where in the code', 'onde no codigo']),
  };
}

/** Delivery notes may evolve without silently changing the design being implemented. */
export function designText(text) {
  const delivery = new Set(['result of the delivery', 'resultado da entrega', 'how to test', 'como testar', 'review', 'revisao']);
  const result = [];
  let skip = false;
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) skip = delivery.has(folded(heading[1]));
    if (!skip) result.push(line);
  }
  return result.join('\n').trim();
}
