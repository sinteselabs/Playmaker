import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pidAlive } from './util.mjs';

// A failed competing command retries explicitly. No waiting process can silently overwrite a board.
export function acquireLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const token = randomUUID();
  let fd;
  try { fd = fs.openSync(file, 'wx'); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    throw new Error(`operation locked at ${file}; another command is active, or a crashed command needs recovery`);
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() }));
  fs.closeSync(fd);
  const release = () => {
    process.removeListener('exit', release);
    try {
      if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.unlinkSync(file);
    } catch { /* a recovery operation may have removed it */ }
  };
  process.once('exit', release);
  return release;
}

export function unlockAbandoned(file) {
  if (!fs.existsSync(file)) return false;
  let lock;
  try { lock = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error(`unreadable lock ${file}; inspect it manually`); }
  if (pidAlive(lock.pid)) throw new Error(`lock owner ${lock.pid} is still alive; do not unlock an active operation`);
  fs.unlinkSync(file);
  return true;
}

export function withLock(file, fn) {
  const release = acquireLock(file);
  try { return fn(); } finally { release(); }
}
