// Exercise the actual distributable, outside this checkout, with no registry installation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCommand } from '../scripts/lib/util.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'playmaker-package-'));
try {
  const packed = runCommand('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp], { cwd: root, env: { ...process.env, npm_config_cache: path.join(tmp, 'cache') } });
  assert.equal(packed.status, 0, packed.stderr);
  const metadata = JSON.parse(packed.stdout)[0];
  assert.ok(!metadata.files.some((f) => f.path.startsWith('tests/')));
  const extracted = path.join(tmp, 'unpacked');
  fs.mkdirSync(extracted);
  execFileSync('tar', ['-xzf', path.join(tmp, metadata.filename), '-C', extracted]);
  const installed = path.join(extracted, 'package');
  for (const shipped of ['scripts/lib/handoff.mjs', 'schemas/blueprint-preparation.v1.json', 'docs/blueprint-handoff.md', 'examples/blueprint-pilot/server.mjs', 'examples/blueprint-pilot/catalog.html', 'examples/blueprint-pilot/products.json', 'examples/blueprint-pilot/browser-check.html', 'evals/run-spec.mjs']) assert.ok(fs.existsSync(path.join(installed, shipped)), `missing ${shipped}`);
  const consumer = path.join(tmp, 'consumer');
  fs.mkdirSync(consumer);
  const cli = (...args) => spawnSync(process.execPath, [path.join(installed, 'cli', 'playmaker.mjs'), ...args], { cwd: consumer, encoding: 'utf8' });
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  assert.equal(cli('--version').stdout.trim(), version);
  const init = cli('init', '--agent', 'codex');
  assert.equal(init.status, 0, init.stderr);
  const copied = fs.readFileSync(path.join(consumer, '.agents', 'skills', 'playmaker-specialist', 'SKILL.md'), 'utf8');
  assert.ok(copied.includes(`npx -y playmakerlabs@${version} specialist`));
  assert.ok(!copied.includes('CLAUDE_PLUGIN_ROOT'));
  assert.ok(fs.existsSync(path.join(consumer, '.agents', 'skills', 'playmaker-specialist', 'references', 'contract.md')));
  assert.equal(cli('specialist', 'roles').status, 0);
  execFileSync('git', ['init', '-q'], { cwd: consumer });
  const validated = cli('specialist', 'validate', path.join(installed, 'examples', 'specialist-spec.json'));
  assert.equal(validated.status, 0, validated.stderr);
  for (const name of ['specialist-contract.v1.json', 'specialist-result.v1.json']) assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'schemas', name), 'utf8')).type, 'object');
  const trials = path.join(consumer, 'trials.json');
  fs.writeFileSync(trials, '[]');
  const evaluated = cli('eval', '--suite', path.join(installed, 'evals', 'specialists.json'), '--results', trials);
  assert.equal(evaluated.status, 0, evaluated.stderr);
  assert.equal(JSON.parse(evaluated.stdout).coverage.length, 3);
  console.log(`package: ${version}, ${metadata.files.length} files, extracted CLI/skills/contracts/evals ok`);
} finally {
  if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('playmaker-package-')) fs.rmSync(tmp, { recursive: true, force: true });
}
