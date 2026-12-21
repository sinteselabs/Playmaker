// Deterministic scoring of independently collected trials, not a model-quality claim.
export function evaluate(suite, trials) {
  if (suite?.schemaVersion !== 1 || !Array.isArray(suite.cases) || !suite.cases.length || !Array.isArray(trials)) throw new Error('suite v1 and trials array required');
  const cases = new Map(suite.cases.map((c) => [c.id, c]));
  if (cases.size !== suite.cases.length) throw new Error('duplicate eval case id');
  const grouped = {};
  const seen = new Set();
  const trialRows = [];
  for (const trial of trials) {
    const c = cases.get(trial.caseId);
    if (!c || !['specialist', 'generalist'].includes(trial.condition) || !Number.isInteger(trial.trial) || trial.trial < 1 || !Array.isArray(trial.findings) || !trial.versions?.cli || !trial.versions?.model || !trial.versions?.prompt || !trial.versions?.tools) throw new Error('each trial requires case, condition, trial number, finding labels and CLI/model/prompt/tool versions');
    if (!Array.isArray(c.expectedFindings) || !Array.isArray(c.criteria) || trial.findings.some((f) => typeof f !== 'string' || !c.criteria.includes(f))) throw new Error('findings must be criterion labels from the seeded case');
    if (c.expectedFindings.some((f) => !c.criteria.includes(f))) throw new Error('suite has unknown expected finding');
    if (!['pass', 'fail', 'blocked'].includes(trial.status)) throw new Error('trial needs a result status');
    const key = `${trial.caseId}/${trial.condition}/${trial.trial}`;
    if (seen.has(key)) throw new Error('duplicate eval trial');
    seen.add(key);
    const truth = new Set(c.expectedFindings);
    const found = new Set(trial.findings);
    const tp = [...found].filter((f) => truth.has(f)).length;
    const fp = found.size - tp;
    const fn = truth.size - tp;
    const expectedStatus = truth.size ? 'fail' : 'pass';
    const evaluated = trial.status !== 'blocked';
    const row = { caseId: c.id, condition: trial.condition, trial: trial.trial, split: c.split || 'development', evaluated, tp: evaluated ? tp : null, fp: evaluated ? fp : null, fn: evaluated ? fn : null, correct: evaluated ? trial.status === expectedStatus && !fp && !fn : null, versions: trial.versions };
    trialRows.push(row);
    const group = `${row.split}/${trial.condition}`;
    const g = grouped[group] ||= { attempts: 0, blocked: 0, trials: 0, correct: 0, tp: 0, fp: 0, fn: 0, durationMs: [], costUsd: [], interventions: [] };
    g.attempts++;
    for (const metric of ['durationMs', 'costUsd', 'interventions']) {
      if (trial[metric] != null && (!Number.isFinite(trial[metric]) || trial[metric] < 0)) throw new Error(`invalid ${metric}`);
      if (evaluated && trial[metric] != null) g[metric].push(trial[metric]);
    }
    if (!evaluated) { g.blocked++; continue; }
    g.trials++; g.correct += Number(row.correct); g.tp += tp; g.fp += fp; g.fn += fn;
  }
  const mean = (v) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  const summary = Object.fromEntries(Object.entries(grouped).map(([key, g]) => [key, { attempts: g.attempts, blocked: g.blocked, trials: g.trials, correctness: g.trials ? g.correct / g.trials : null, recall: g.tp + g.fn ? g.tp / (g.tp + g.fn) : null, precision: g.tp + g.fp ? g.tp / (g.tp + g.fp) : null, falsePositives: g.fp, missedFindings: g.fn, meanDurationMs: mean(g.durationMs), measuredCostUsd: g.costUsd.length ? g.costUsd.reduce((a, b) => a + b, 0) : null, costCoverage: g.trials ? g.costUsd.length / g.trials : null, meanInterventions: mean(g.interventions) }]));
  const coverage = suite.cases.map((c) => ({ caseId: c.id, specialist: trials.filter((t) => t.caseId === c.id && t.condition === 'specialist' && t.status !== 'blocked').length, generalist: trials.filter((t) => t.caseId === c.id && t.condition === 'generalist' && t.status !== 'blocked').length }));
  return { schemaVersion: 1, suite: suite.id, summary, coverage, trials: trialRows, warnings: [
    ...(trials.some(t => t.status === 'blocked') ? ['Blocked/unavailable attempts are excluded from quality metrics and completed baseline coverage.'] : []),
    ...(coverage.some((c) => !c.specialist || !c.generalist) ? ['incomplete paired baseline coverage'] : []),
    ...(coverage.some((c) => c.specialist < 3 || c.generalist < 3) ? ['fewer than three trials per condition: repeat stochastic runs'] : []),
    'Finding labels require human adjudication against observed evidence; label matching does not verify the report.',
    'Public seeded cases are development cases. Keep private held-out cases separate and do not tune against them.',
  ] };
}
