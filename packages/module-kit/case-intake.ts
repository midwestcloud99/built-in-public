// The foundation's own safe synthetic task, and the smallest example of one.
import { z } from 'zod';
import type { SimpleTask } from './index.ts';

export const caseIntake: SimpleTask = {
  action: 'run.start',
  input: z.strictObject({}),
  async execute({ tx }) {
    // Row-level security limits this to the run's organization.
    const { rows } = await tx.query('SELECT category, count(*)::int AS n FROM service_case GROUP BY category ORDER BY category');
    return [{ kind: 'case_intake_summary', result: { caseCount: rows.reduce((sum, r) => sum + r.n, 0), byCategory: Object.fromEntries(rows.map(r => [r.category, r.n])), source: 'Synthetic service cases' } }];
  },
};
