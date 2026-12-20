// The npm CLI: init, the script passthrough, help and version. Runs on Windows, macOS and Linux.
//   node tests/cli.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'cli', 'playmaker.mjs');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));

const cli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-cli-'));

// version and help --------------------------------------------------------
assert.equal(plugin.version, version, 'plugin.json and package.json carry the same version');
assert.equal(cli(['--version'], tmp).stdout.trim(), version);
assert.match(cli(['--help'], tmp).stdout, /^ {2}init /m);
assert.equal(cli([], tmp).status, 2, 'no command is a usage error');
assert.equal(cli(['nope'], tmp).status, 2, 'unknown command is a usage error');
assert.equal(cli(['init', '--agent', 'nope'], tmp).status, 2, 'unknown agent is a usage error');

// every skill's frontmatter is YAML a strict parser takes ---------------------
// Claude Code forgives a bare "word: word" in a description; the other agents' skill loaders do not.
for (const skill of fs.readdirSync(path.join(ROOT, 'skills'))) {
  const text = fs.readFileSync(path.join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8');
  for (const line of text.split(/\r?\n---/)[0].split(/\r?\n/).slice(1)) {
    const value = line.slice(line.indexOf(':') + 1).trim();
    if (/^["'[{]/.test(value)) continue;
    assert.doesNotMatch(value, /: | #/, `skills/${skill}/SKILL.md: quote this value: ${line.slice(0, 60)}`);
  }
}

// agy takes a model, like the others -----------------------------------------
const { PROVIDERS } = await import('../scripts/lib/providers.mjs');
const agyArgs = (model) => PROVIDERS.agy.build({ prompt: 'p', model, allow: [], extra: [] });
assert.deepEqual(agyArgs('m1').slice(-2), ['--model', 'm1']);
assert.ok(!agyArgs('').includes('--model'), 'no model, no flag');
assert.ok(!agyArgs('').includes('--settings'), 'no allow, no settings');
const agyAllow = PROVIDERS.agy.build({ prompt: 'p', model: '', allow: ['command(npm test)'], extra: [] });
const settings = agyAllow[agyAllow.indexOf('--settings') + 1];
assert.deepEqual(JSON.parse(settings), { permissions: { allow: ['command(npm test)'] } }, 'allow goes through --settings, for this session only');

// no provider pins a model: without one, each CLI runs its own current default ----
for (const [id, p] of Object.entries(PROVIDERS)) {
  const args = p.build({ prompt: 'p', model: '', allow: [], extra: [], resultPath: 'r.md' });
  assert.ok(!args.some((a) => /^(--model|-m)$/.test(a)), `${id}: no model given, no model flag`);
}

// what a finished worker left: outcome, quota, denied, the ladder ------------
const o = await import('../scripts/lib/outcome.mjs');
assert.deepEqual(o.parseOutcome('text\n```json\n{"status": "Blocked", "blockedBy": "no API"}\n```\n').status, 'blocked');
assert.equal(o.parseOutcome('```json\n{"status": "done"}\n```\nthen\n```json\n{"status": "partial", "notDone": ["x"]}\n```').status, 'partial', 'the last block wins');
assert.equal(o.parseOutcome('```json\nnot json\n```'), null);
assert.equal(o.parseOutcome('no block at all'), null);
assert.match(o.detectQuota('ok\nError: RESOURCE_EXHAUSTED\n'), /RESOURCE_EXHAUSTED/);
assert.match(o.detectQuota("You've reached your usage limit. Limit will reset at 5pm"), /usage limit/);
assert.equal(o.detectQuota('wrote test: expect(status).toBe(429)'), null, 'a bare 429 in code is not quota');
assert.deepEqual(o.detectDenied('a\nTool call soft-denied: run_command\nb'), ['Tool call soft-denied: run_command']);
const ladderBoard = { escalation: [{ provider: 'agy', model: 'pro' }, { provider: 'claude' }] };
const climber = { provider: 'agy', rung: 0 };
assert.equal(o.maxRounds(ladderBoard, climber), 3, 'one round per step, plus the first');
assert.equal(o.maxRounds({}, climber), 2, 'without a ladder, two rounds as before');
assert.deepEqual(o.nextRung(ladderBoard, climber, 0).step, { provider: 'agy', model: 'pro' });
const future = new Date(Date.now() + 60000).toISOString();
assert.deepEqual(o.nextRung(ladderBoard, climber, Date.now(), { agy: future }).step, { provider: 'claude' }, 'a paused provider is skipped');
const moved = { provider: 'agy', model: 'flash', allow: ['command(npm test)'], rung: 0 };
o.applyRung(moved, { index: 2, step: { provider: 'claude' } });
assert.deepEqual([moved.provider, moved.model, moved.allow, moved.rung], ['claude', undefined, [], 2], "allow rules stay with the CLI they belong to");

// a plan laid out as a table imports like a numbered list -------------------
const { withDefaults, computeReady } = await import('../scripts/lib/model.mjs');
const reviewedBoard = withDefaults({ cap: 1, tasks: [
  { id: 'reviewed', provider: 'claude', owns: ['a/'], status: 'delivered', challenger: { provider: 'codex' } },
  { id: 'waiting', provider: 'claude', owns: ['b/'] },
] });
assert.deepEqual(computeReady(reviewedBoard).batch, [], 'a challenger occupies the only worker slot');
reviewedBoard.tasks[0].challenger.verdict = 'pass';
assert.deepEqual(computeReady(reviewedBoard).batch, ['waiting'], 'a completed challenge frees its slot');
const { layout } = await import('../hooks/panel.js');
reviewedBoard.tasks[0].challenger.verdict = undefined;
const reviewLayout = layout({ board: reviewedBoard, ready: computeReady(reviewedBoard), workers: {}, now: Date.now() });
assert.equal(reviewLayout.sections[0].rows[0].action, undefined, 'a running challenge hides the merge button');
assert.ok(reviewLayout.actions.some((a) => a.skill === 'stop'), 'a challenge can be stopped from the panel');

const { parsePlan } = await import('../scripts/lib/blueprint.mjs');
assert.deepEqual(
  parsePlan(['## Tasks', '| No | Task | Spec |', '|---|---|---|', '| 01-01 | Create API | `specs/01-01-api.md` |', '| 01-02 | Login | Sign in. | `docs/specs/01-02-login.md` |', '| x | `notes.md` |'].join('\n')),
  [
    { phase: 'Tasks', title: 'Create API', summary: '', spec: 'specs/01-01-api.md' },
    { phase: 'Tasks', title: 'Login', summary: 'Sign in', spec: 'docs/specs/01-02-login.md' },
  ]
);

// init --dry-run writes nothing --------------------------------------------
const dry = cli(['init', '--dry-run'], tmp);
assert.equal(dry.status, 0, dry.stderr);
assert.match(dry.stdout, /would create/);
assert.deepEqual(fs.readdirSync(tmp), [], 'dry run wrote nothing');

// init writes the skills where each agent reads them ------------------------
const first = cli(['init'], tmp);
assert.equal(first.status, 0, first.stderr);
const SKILLS = fs.readdirSync(path.join(ROOT, 'skills')).sort();
assert.deepEqual(SKILLS, ['board', 'doctor', 'done', 'go', 'merge', 'park', 'plan', 'retry', 'scorecard', 'specialist', 'stop', 'totest']);
for (const dir of ['.claude/skills', '.agents/skills']) {
  for (const skill of SKILLS) {
    const file = path.join(tmp, dir, `playmaker-${skill}`, 'SKILL.md');
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, new RegExp(`^name: playmaker-${skill}$`, 'm'), `${file} is renamed`);
    assert.doesNotMatch(text, /CLAUDE_PLUGIN_ROOT/, `${file} does not depend on the plugin`);
    assert.doesNotMatch(text, /sintese-playmaker|playmaker:/, `${file} names the copied skills`);
  }
}
const goSkill = fs.readFileSync(path.join(tmp, '.claude/skills/playmaker-go/SKILL.md'), 'utf8');
assert.ok(goSkill.includes(`npx -y playmakerlabs@${version} board`), 'board goes through the pinned CLI');
assert.ok(goSkill.includes('`playmaker-merge`'), 'commands named by their copied names');
const doctorSkill = fs.readFileSync(path.join(tmp, '.agents/skills/playmaker-doctor/SKILL.md'), 'utf8');
assert.ok(doctorSkill.includes(`npx -y playmakerlabs@${version} doctor`), 'doctor goes through the pinned CLI');
assert.ok(fs.existsSync(path.join(tmp, '.agents/skills/playmaker-plan/references/board.md')), 'references are copied');
const reviewer = fs.readFileSync(path.join(tmp, '.claude/agents/playmaker-reviewer.md'), 'utf8');
assert.match(reviewer, /^name: playmaker-reviewer$/m, 'the reviewer agent comes too, for Claude Code');
assert.ok(goSkill.includes('`playmaker-reviewer`'), 'and the skills name it by its copied name');

// a second init keeps every file, and never overwrites one -------------------
const mine = path.join(tmp, '.claude/skills/playmaker-go/SKILL.md');
fs.writeFileSync(mine, 'edited by the user\n');
const second = cli(['init'], tmp);
assert.equal(second.status, 0, second.stderr);
assert.doesNotMatch(second.stdout, /created/);
assert.match(second.stdout, /kept/);
assert.equal(fs.readFileSync(mine, 'utf8'), 'edited by the user\n');

// --agent installs only that agent's folder --------------------------------
const one = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-cli-'));
assert.equal(cli(['init', '--agent', 'codex'], one).status, 0);
assert.deepEqual(fs.readdirSync(one), ['.agents']);
// the reviewer comes too, and the skills point at it where it was copied
assert.match(fs.readFileSync(path.join(one, '.agents/agents/playmaker-reviewer.md'), 'utf8'), /^name: playmaker-reviewer$/m);
assert.ok(fs.readFileSync(path.join(one, '.agents/skills/playmaker-merge/SKILL.md'), 'utf8').includes('.agents/agents/playmaker-reviewer.md'));

// --local keeps the copies out of git, and needs a repository ----------------
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-cli-'));
assert.equal(cli(['init', '--local'], repo).status, 2, '--local outside a git repository is an error');
assert.deepEqual(fs.readdirSync(repo), [], 'and it writes nothing');
spawnSync('git', ['init', '-q'], { cwd: repo });
const local = cli(['init', '--local', '--agent', 'antigravity'], repo);
assert.equal(local.status, 0, local.stderr);
const exclude = fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8');
assert.match(exclude, /^\.agents\/skills\/playmaker-\*\/$/m);
assert.match(exclude, /^\.agents\/agents\/playmaker-\*$/m);
assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).stdout, '', 'git sees nothing new');
cli(['init', '--local', '--agent', 'antigravity'], repo);
assert.equal(fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8'), exclude, 'a second run adds no line twice');
fs.rmSync(repo, { recursive: true, force: true });

// the scripts behind the CLI -----------------------------------------------
const detect = cli(['detect'], tmp);
assert.equal(detect.status, 0, detect.stderr);
assert.doesNotThrow(() => JSON.parse(detect.stdout), 'detect prints JSON');
const board = cli(['board', 'validate'], tmp);
assert.notEqual(board.status, 0, 'board outside a git repository fails');
assert.match(board.stderr, /playmaker:/);

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(one, { recursive: true, force: true });
console.log('cli: ok');
