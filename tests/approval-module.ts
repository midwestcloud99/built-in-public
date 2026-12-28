// A task that changes a record only after a person approved it. For tests; never registered in the product.
import { z } from 'zod';
import { defineChange, type PlatformModule, type Proposal, type SteppedTask, type TaskContext } from '../packages/module-kit/index.ts';

const Category = z.enum(['access', 'device', 'network']);
export const setCategory = defineChange({
  name: 'set_category', action: 'data.import',
  payload: z.strictObject({ reference: z.string(), category: Category }),
  revision: async (c, recordId) => (await c.tx.query('SELECT md5(s::text) AS r FROM service_case s WHERE id = $1 FOR UPDATE', [recordId])).rows[0]?.r ?? null,
  apply: async (c, recordId, { reference, category }) => {
    await c.tx.query('UPDATE service_case SET category = $2 WHERE id = $1', [recordId, category]);
    return [{ kind: 'category_set', result: { reference, category } }];
  },
});
/** What the task proposes. A test can replace it, as a model that answers differently would. */
export type Propose = (c: TaskContext) => Proposal | Promise<Proposal>;
export const setCategoryTask = (over: Partial<typeof setCategory> = {}, propose?: Propose): SteppedTask => ({
  action: 'run.start', input: z.strictObject({ caseId: z.uuid(), category: Category, agentVersionId: z.uuid().optional() }), calls: {}, changes: [{ ...setCategory, ...over }],
  next: async c => {
    if (propose) return propose(c);
    const { caseId, category, agentVersionId } = c.input as { caseId: string; category: z.infer<typeof Category>; agentVersionId?: string };
    const { rows: [found] } = await c.tx.query('SELECT reference, summary FROM service_case WHERE id = $1', [caseId]);
    return setCategory.propose(caseId, { reference: found?.reference ?? 'none', category }, { source: found?.summary, agentVersionId });
  },
});
export const approvalModule = (task = setCategoryTask()): PlatformModule => ({ name: 'data', tasks: { 'data.set_category': task } });
/** The worker may not change cases in the product. */
export const GRANT = 'GRANT UPDATE (category) ON service_case TO platform_worker';
