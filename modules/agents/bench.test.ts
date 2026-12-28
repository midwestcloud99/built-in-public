// The bench closes what it opened when it fails half way. The time limit of a file is in scripts/test-setup.ts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBench } from './bench.ts';

type Parts = NonNullable<Parameters<typeof openBench>[0]>;
test('a failure after the database has started closes the database', async () => {
  for (const fails of ['provider', 'sign-in']) {
    const closed: string[] = [], broken = Error(fails), api = async () => ({ as: async () => { throw broken; }, close: async () => { closed.push('database'); } });
    const provider = async () => { if (fails === 'provider') throw broken; return { origin: 'http://127.0.0.1:1', close: async () => { closed.push('provider'); } }; };
    await assert.rejects(openBench({ api, provider } as unknown as Parts), broken); assert.deepEqual(closed, fails === 'provider' ? ['database'] : ['provider', 'database']);
  }
});
