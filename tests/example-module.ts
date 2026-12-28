// A complete example of what a module provides. Tests run it through the real API server and worker code.
// It borrows the "data" name and is never registered in the product.
import { z } from 'zod';
import { authorize, notFound, ok, refuse, type PlatformModule } from '../packages/module-kit/index.ts';

const Totals = z.object({ cases: z.int() });
export const exampleModule: PlatformModule = {
  name: 'data',
  routes: [{
    spec: { method: 'GET', path: '/api/v1/modules/data/totals', summary: 'Example: completed run count', response: Totals, status: 200 },
    action: 'decision.read',
    handler: async c => ok((await c.tx.query("SELECT count(*)::int AS cases FROM run WHERE status = 'completed'")).rows[0]),
  }, {
    spec: { method: 'POST', path: '/api/v1/modules/data/approve/:id', summary: 'Example: a check that depends on the record', idempotent: true, response: z.object({ done: z.boolean() }), status: 200 },
    action: 'initiative.approve',
    handler: async c => {
      const { rows: [found] } = await c.tx.query('SELECT created_by, status FROM initiative WHERE id = $1', [c.id]);
      if (!found) return notFound(c, 'initiative.approve', c.id);
      const verdict = await authorize(c, 'initiative.approve', c.id, { id: c.id, proposerId: found.created_by, status: found.status });
      return verdict.allow ? ok({ done: true }) : refuse(c, 403, 'forbidden', verdict.reasonCode);
    },
  }, {
    spec: { method: 'POST', path: '/api/v1/modules/data/propose', summary: 'Example: a check of a different action', idempotent: true, response: z.object({ mayStart: z.boolean() }), status: 200 },
    action: 'initiative.create',
    handler: async c => ok({ mayStart: (await authorize(c, 'run.start', null, { id: null, proposerId: null, status: null })).allow }),
  }],
  tasks: {
    'data.count_category': {
      action: 'run.start',
      input: z.strictObject({ category: z.enum(['access', 'device', 'network']) }),
      async execute({ tx, input }) {
        const { rows } = await tx.query('SELECT count(*)::int AS n FROM service_case WHERE category = $1', [input.category]);
        return [{ kind: 'category_count', result: { category: input.category, count: rows[0].n } }, { kind: 'category_check', result: { verified: true } }];
      },
    },
    'data.look': { action: 'run.read', input: z.strictObject({}), execute: async () => [] },
    // Refused for an operator: starting a run is not enough, the task's own action is needed too.
    'data.needs_more': { action: 'initiative.create', input: z.strictObject({ note: z.string() }), execute: async () => [{ kind: 'never_saved', result: {} }] },
  },
};
