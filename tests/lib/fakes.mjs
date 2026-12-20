// Fake agent CLIs for the end-to-end tests, in Node so they run on Windows, macOS and Linux.
// Each provider name gets a launcher on PATH (a .cmd on Windows, a shell script elsewhere)
// that runs the same agent with FAKE_NAME set to that name.
//
// Named gh, it is the GitHub CLI instead: pr create, view and close, kept in the JSON file FAKE_GH_STATE.
//
// What the fake agent does:
//   --version                 prints "<name> 9.9.9-fake"
//   a prompt with PLAYMAKER-OK  answers it (the doctor's smoke test), also into codex's -o file
//   a brief with "WRITE: <path>" writes that file and commits it (the board test)
//     "BREAK-FIRST" leaves a file named BAD on the first round, which the test gate rejects
//     "SLOW" waits a minute first, so a test can stop it while it runs
//     "HOWTO: <text>" ends the report with a "How to test" section holding that text
//     "OUTCOME" ends it with the JSON outcome block
//     "FAIL-ON: <name>" leaves BAD whenever <name> does the work (the escalation test)
//     "QUOTA-ON: <name>" makes <name> fail as out of quota, before doing anything
//     "BLOCKED" stops at once with a "blocked" outcome
//     "DENIED" prints the notice of a soft-denied command on stderr, then works as usual
//   a challenger brief          answers "pass", or "fail" when the reviewed task holds CHALLENGE-FAIL
//   any other brief          writes <name>-was-here.txt and leaves the commit to the supervisor
import fs from 'node:fs';
import path from 'node:path';

const AGENT = String.raw`
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const name = process.env.FAKE_NAME || 'agent';
const argv = process.argv.slice(2);

// The GitHub CLI: pull requests kept in the JSON file FAKE_GH_STATE, which the test reads and edits.
if (name === 'gh') {
  const file = process.env.FAKE_GH_STATE;
  const prs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const save = () => fs.writeFileSync(file, JSON.stringify(prs, null, 2));
  const flag = (f) => argv[argv.indexOf(f) + 1];
  const number = (url) => String(url).split('/').pop();
  const [area, verb] = argv;
  if (argv.includes('--version')) console.log('gh version 9.9.9-fake');
  else if (area === 'auth') console.log('Logged in to github.com as fake');
  else if (area === 'pr' && verb === 'create') {
    const n = String(Object.keys(prs).length + 1);
    prs[n] = { state: 'OPEN', base: flag('--base'), head: flag('--head'), title: flag('--title'), body: fs.readFileSync(flag('--body-file'), 'utf8'), reviews: [], statusCheckRollup: [] };
    save();
    console.log('https://github.com/fake/repo/pull/' + n);
  } else if (area === 'pr' && verb === 'view') {
    const pr = prs[number(argv[2])];
    if (!pr) process.exit(1);
    console.log(JSON.stringify({ state: pr.state, mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null, reviewDecision: pr.reviewDecision || '', reviews: pr.reviews, statusCheckRollup: pr.statusCheckRollup }));
  } else if (area === 'pr' && verb === 'close') {
    const pr = prs[number(argv[2])];
    pr.state = 'CLOSED';
    pr.closeComment = flag('--comment');
    save();
  } else process.exit(2);
  process.exit(0);
}
const outAt = argv.indexOf('-o');
const out = outAt >= 0 ? argv[outAt + 1] : null;
const say = (text) => {
  console.log(text);
  if (out) fs.writeFileSync(out, text + '\n');
};

if (argv.includes('--version')) {
  console.log(name + ' 9.9.9-fake');
  process.exit(0);
}
if (argv.includes('--help')) {
  say('--ephemeral --ignore-user-config --ignore-rules --no-subagents --sandbox --skip-git-repo-check --restricted --safe-mode --strict-mcp-config --no-session-persistence --tools');
  process.exit(0);
}
if (fs.existsSync('packet.json')) {
  const packet = JSON.parse(fs.readFileSync('packet.json', 'utf8'));
  const prompt = fs.readFileSync('packet.md', 'utf8');
  if (prompt.includes('SLOW-SPECIALIST')) await new Promise((r) => setTimeout(r, 60000));
  if (prompt.includes('QUOTA-SPECIALIST')) { console.error('RESOURCE_EXHAUSTED'); process.exit(1); }
  if (prompt.includes('DENIED-SPECIALIST')) console.error('Tool call soft-denied: read');
  const result = { schemaVersion: 1, invocationId: packet.id, contractDigest: packet.contractDigest, status: 'pass', artifacts: packet.artifacts.map(({ id, sha256 }) => ({ id, sha256 })), criteria: packet.criteria.map(({ id }) => ({ id, status: 'met', evidence: ['supplied artifact:1'] })), findings: [], unknowns: [] };
  if (prompt.includes('BAD-SPECIALIST')) delete result.invocationId;
  if (prompt.includes('DIAGNOSTIC-WORDS')) result.criteria[0].evidence = ['spec:1 describes rate-limited requests and an action that requires approval'];
  say(JSON.stringify(result));
  process.exit(0);
}
if (argv.join(' ').includes('PLAYMAKER-OK')) {
  say('PLAYMAKER-OK');
  process.exit(0);
}
const briefFile = '.playmaker/brief.md';
if (!fs.existsSync(briefFile)) {
  console.error('no brief');
  process.exit(3);
}
const brief = fs.readFileSync(briefFile, 'utf8');
if (/^SLOW/m.test(brief)) await new Promise((r) => setTimeout(r, 60000));
// A challenger: answers with a verdict, "fail" when the task it reviews says CHALLENGE-FAIL.
if (brief.startsWith('# Challenge the delivery')) {
  const fail = brief.includes('CHALLENGE-FAIL');
  say('challenge by ' + name + '\n\n` + '```json' + String.raw`\n' + JSON.stringify({ status: fail ? 'fail' : 'pass', findings: fail ? ['src/x.txt: breaks on empty input, shown by a test'] : [] }) + '\n` + '```' + String.raw`');
  process.exit(0);
}
// Out of quota on the named provider: the message a CLI prints, and a non-zero exit.
const quotaOn = (brief.match(/^QUOTA-ON: (.+)$/m) || [])[1];
if (quotaOn === name) {
  console.error('Error: 429 Too Many Requests: RESOURCE_EXHAUSTED, quota exceeded for this model');
  process.exit(1);
}
// Stops without doing the work, and says why in the outcome block.
if (/^BLOCKED/m.test(brief)) {
  say('cannot do it\n\n` + '```json' + String.raw`\n{"status": "blocked", "blockedBy": "the API in the brief does not exist"}\n` + '```' + String.raw`');
  process.exit(0);
}
// A headless CLI that skipped a command it could not get approved, and went on.
if (/^DENIED/m.test(brief)) console.error('Tool call soft-denied: run_command "npm test" needs approval');
const target = (brief.match(/^WRITE: (.+)$/m) || [])[1];
if (!target) {
  fs.writeFileSync(name + '-was-here.txt', name + '\n');
  say(name + ' report');
  console.log(name + ' stdout');
  process.exit(0);
}
const retry = brief.includes('Previous attempt failed');
fs.mkdirSync(target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : '.', { recursive: true });
fs.writeFileSync(target, target + ' by ' + name + (retry ? ', again' : '') + '\n');
if (retry) fs.rmSync('BAD', { force: true });
if (/^BREAK-FIRST/m.test(brief) && !retry) fs.writeFileSync('BAD', 'bad\n');
// Fails the gate whenever the named provider does the work, on every round: only another provider gets it right.
const failOn = (brief.match(/^FAIL-ON: (.+)$/m) || [])[1];
if (failOn === name) fs.writeFileSync('BAD', 'bad\n');
else if (failOn) fs.rmSync('BAD', { force: true });
execFileSync('git', ['add', '-A'], { stdio: 'ignore' });
execFileSync('git', ['commit', '-q', '-m', 'feat: ' + target], { stdio: 'ignore' });
say('report for ' + target);
const howto = (brief.match(/^HOWTO: (.+)$/m) || [])[1];
if (howto) console.log('\n## How to test\n' + howto + '\n\n## Notes\nnothing else');
if (/^OUTCOME/m.test(brief)) console.log('\n` + '```json' + String.raw`\n{"status": "done", "doneWhen": ["writes the file"], "notDone": [], "howToTest": "open the file written by ' + name + '"}\n` + '```' + String.raw`');
`;

/** Write the fake agent and one launcher per name into `bin`. Returns an env with `bin` first on PATH. */
export function installFakes(bin, names, extraEnv = {}) {
  fs.mkdirSync(bin, { recursive: true });
  const agent = path.join(bin, 'fake-agent.mjs');
  fs.writeFileSync(agent, AGENT);
  for (const name of names) {
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(bin, `${name}.cmd`), `@echo off\r\nset "FAKE_NAME=${name}"\r\n"${process.execPath}" "${agent}" %*\r\n`);
    } else {
      const file = path.join(bin, name);
      fs.writeFileSync(file, `#!/bin/sh\nFAKE_NAME=${name} exec "${process.execPath}" "${agent}" "$@"\n`);
      fs.chmodSync(file, 0o755);
    }
  }
  // Windows keeps the variable as "Path"; a second "PATH" key would leave which one wins to chance.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  env.PATH = `${bin}${path.delimiter}${process.env.PATH || process.env.Path || ''}`;
  return { ...env, ...extraEnv };
}
