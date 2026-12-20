// Stable short worker names preserve the task identity across retries without overflowing ID_RE.
import { createHash } from 'node:crypto';

export function workerIdFor(id, suffix = '') {
  if (id.length + suffix.length <= 31) return id + suffix;
  const digest = createHash('sha256').update(id).digest('hex').slice(0, 8);
  const room = 31 - suffix.length - digest.length - 1;
  if (room < 1) throw new Error('worker suffix is too long');
  return `${id.slice(0, room)}-${digest}${suffix}`;
}
