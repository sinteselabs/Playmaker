// What a finished worker left behind, read without asking the manager to read it all: the structured
// outcome at the end of its report, and two signals in its log (out of quota, an action denied).
// Also the escalation ladder: which provider and model a task moves to after a failed round.
// Pure functions, no Node APIs.

/** The block the brief asks every worker to end its report with. */
export const OUTCOME_SPEC = [
  'End your report with this JSON block, filled in (the board reads it; the prose above stays for people):',
  '```json',
  '{"status": "done | partial | blocked", "doneWhen": ["each done-when item you met"], "notDone": ["what you did not do or could not verify"], "howToTest": "how a person checks it works", "blockedBy": "only when blocked: what you need, and from whom"}',
  '```',
  'Use "blocked" when the task cannot be done as briefed (an interface is not what the brief says, a decision is missing, a file you would need is outside your scope): stop and say so instead of improvising.',
].join('\n');

/** The JSON outcome at the end of a report, or null. The last fenced block with a "status" wins. */
export function parseOutcome(text) {
  const blocks = [...String(text).matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n\s*```/g)].map((m) => m[1]);
  for (const raw of blocks.reverse()) {
    try {
      const o = JSON.parse(raw);
      if (!o || typeof o !== 'object' || typeof o.status !== 'string') continue;
      const list = (v) => (Array.isArray(v) ? v.map(String).filter((s) => s.trim()) : []);
      return {
        status: o.status.trim().toLowerCase(),
        doneWhen: list(o.doneWhen),
        notDone: list(o.notDone),
        howToTest: typeof o.howToTest === 'string' && o.howToTest.trim() ? o.howToTest.trim() : undefined,
        blockedBy: typeof o.blockedBy === 'string' && o.blockedBy.trim() ? o.blockedBy.trim() : undefined,
        findings: list(o.findings),
      };
    } catch {
      // not JSON, or not ours: keep looking
    }
  }
  return null;
}

// What each CLI prints when the account is out of quota or rate-limited. Checked only when the worker
// did not deliver, so a worker that writes "429" into a test file is never mistaken for one.
const QUOTA = [
  /\b429\b.*(too many requests|rate|quota)/i,
  /resource[_ ]exhausted/i,
  /quota (?:has been |was )?(?:exceeded|exhausted|reached)/i,
  /exceeded (?:your )?(?:current )?quota/i,
  /rate[- ]?limit(?:ed| exceeded| reached)/i,
  /usage limit (?:reached|exceeded)|reached (?:your|the) usage limit|limit will reset/i,
  /out of (?:credits|quota)/i,
];

/** The log line that says the worker ran out of quota, or null. */
export function detectQuota(log) {
  for (const line of String(log).split(/\r?\n/)) if (QUOTA.some((re) => re.test(line))) return line.trim().slice(0, 300);
  return null;
}

// Headless runs that cannot ask for approval skip the action and go on: agy "soft-denies" it, exits 0
// and leaves a notice on stderr. A worker can then deliver code whose tests it never ran.
const DENIED = [/soft[- ]denied/i, /permission (?:was )?denied for/i, /requires? (?:user )?approval/i, /tool (?:call )?(?:was )?denied/i, /not allowed to run/i];

/** Up to five log lines that say an action was denied. */
export function detectDenied(log) {
  const found = [];
  for (const line of String(log).split(/\r?\n/)) {
    if (DENIED.some((re) => re.test(line))) found.push(line.trim().slice(0, 300));
    if (found.length === 5) break;
  }
  return found;
}

/** The escalation ladder of a task: its own steps, or the board's. */
export const ladderOf = (b, t) => (Array.isArray(t.escalation) ? t.escalation : Array.isArray(b.escalation) ? b.escalation : []);

/**
 * Failed rounds a task gets before it is parked: two, or one per step of its ladder plus the first.
 * With `agy` → `agy pro` → `claude`, the task fails at most three times, each on a stronger step.
 */
export const maxRounds = (b, t, base = 2) => Math.max(base, ladderOf(b, t).length + 1);

/**
 * The next step of the ladder from where the task is (`t.rung`, 0 = its own provider), skipping
 * providers out of quota. `exhausted` maps a provider to the time its pause ends. Null when none is left.
 */
export function nextRung(b, t, now, exhausted = {}) {
  const ladder = ladderOf(b, t);
  for (let i = t.rung || 0; i < ladder.length; i += 1) {
    const step = ladder[i];
    const until = exhausted[step.provider];
    if (until && Date.parse(until) > now) continue;
    return { index: i + 1, step };
  }
  return null;
}

/** Move a task onto a step of its ladder. `allow` rules belong to one CLI, so they follow the step. */
export function applyRung(t, { index, step }) {
  const from = `${t.provider}${t.model ? ` ${t.model}` : ''}`;
  const otherCli = step.provider !== t.provider;
  if (step.allow || otherCli) t.allow = step.allow || [];
  if (step.extraArgs || otherCli) t.extraArgs = step.extraArgs || undefined;
  t.provider = step.provider;
  t.model = step.model || undefined;
  t.rung = index;
  return { from, to: `${t.provider}${t.model ? ` ${t.model}` : ''}` };
}

/** The brief of a challenger: a worker of another provider that tries to break a delivery. */
export function challengeBrief(t, base) {
  return [
    `# Challenge the delivery of task "${t.id}"`,
    '',
    `Another agent delivered the task below on this branch. Your job is to find what is wrong with it before it merges: you review, you do not fix.`,
    '',
    `1. Read the change: \`git diff ${base}...HEAD\`.`,
    '2. Check it against the task and each of its done-when items. Look for what breaks quietly: edge cases, error paths, missing tests, code outside the task\'s scope, behaviour the task did not ask for.',
    '3. Run the tests. Where you suspect a bug, write a small test that shows it and run it. Your commits are thrown away after the review, so do not polish anything.',
    '',
    'End your report with this JSON block, filled in:',
    '```json',
    '{"status": "pass | fail", "findings": ["each problem, specific: file, what happens, how you showed it"], "doneWhen": ["done-when items the delivery meets"], "notDone": ["done-when items it misses"]}',
    '```',
    '"pass" means you found nothing that should stop the merge. Style preferences are not findings.',
    '',
    '<details><summary>The task as it was briefed</summary>',
    '',
    t.brief,
    '',
    '</details>',
  ].join('\n');
}
