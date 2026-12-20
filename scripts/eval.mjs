#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { evaluate } from './lib/evaluation.mjs';

const args = process.argv.slice(2);
const option = (key) => args[args.indexOf(key) + 1];
try {
  if (!args.includes('--suite') || !args.includes('--results')) throw new Error('usage: playmaker eval --suite suite.json --results trials.json [--out report.json]');
  const suite = JSON.parse(fs.readFileSync(path.resolve(option('--suite')), 'utf8'));
  const trials = JSON.parse(fs.readFileSync(path.resolve(option('--results')), 'utf8'));
  const report = JSON.stringify(evaluate(suite, trials), null, 2);
  if (args.includes('--out')) fs.writeFileSync(path.resolve(option('--out')), report + '\n');
  console.log(report);
} catch (e) { console.error(`playmaker eval: ${e.message}`); process.exitCode = 2; }
