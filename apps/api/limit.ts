// One organization may use only part of the database connections for ordinary writes, so the others and a stop always get one.
import { ApiError } from '../../packages/module-kit/index.ts';

export const busy = () => new ApiError(503, 'busy', 'organization_busy', 'Your organization is busy, or access is being changed. Nothing was saved. Try again in a moment.');
/** Runs at most `most` pieces of work per key. Others wait their turn without a connection, for at most `waitMs`. Urgent work goes ahead of the rest, in its own order. */
export function limitPerKey(most: number, waitMs: number) {
  const active = new Map<string, number>(), queues = new Map<string, { go: () => void; urgent: boolean }[]>();
  const leave = (key: string) => {
    const next = queues.get(key)?.shift();
    if (next) return next.go(); // The place passes straight to the next in line.
    const left = active.get(key)! - 1;
    if (left) active.set(key, left); else { active.delete(key); queues.delete(key); }
  };
  return async <T>(key: string, work: () => Promise<T>, urgent = false): Promise<T> => {
    if ((active.get(key) ?? 0) < most) active.set(key, (active.get(key) ?? 0) + 1);
    else await new Promise<void>((resolve, reject) => {
      const queue = queues.get(key) ?? []; queues.set(key, queue);
      const place = { urgent, go: () => { clearTimeout(timer); resolve(); } };
      const timer = setTimeout(() => { queue.splice(queue.indexOf(place), 1); reject(busy()); }, waitMs);
      const at = urgent ? queue.findIndex(p => !p.urgent) : -1;
      if (at < 0) queue.push(place); else queue.splice(at, 0, place);
    });
    try { return await work(); } finally { leave(key); }
  };
}
