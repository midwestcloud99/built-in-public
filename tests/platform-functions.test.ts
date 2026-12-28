// Who may run the database's functions. A trigger function left open can be attached to anybody's temporary table.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openTestApi } from './support.ts';

test('no function that acts with the owner\'s rights, and no trigger function, is open to every login', async () => {
  const t = await openTestApi();
  try {
    const { rows } = await t.owner.query(`SELECT p.proname AS name, p.prosecdef AS definer, p.prorettype = 'trigger'::regtype AS trigger, has_function_privilege('public', p.oid, 'EXECUTE') AS open, p.proconfig::text AS config
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`);
    assert.ok(rows.length > 20, 'the functions were found');
    assert.deepEqual(rows.filter(f => f.open).map(f => f.name), ['current_tenant']);
    assert.deepEqual(rows.filter(f => f.definer && !f.config?.includes('search_path')).map(f => f.name), [], 'each one fixes where it looks for tables');
  } finally { await t.close(); }
});
