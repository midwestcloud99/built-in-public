// Real worker processes, killed without warning again and again while agents and rules ask for changes to the same cases. Our own made-up cases: not the labelled ones.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NORTHLINE } from '../../fixtures/seed.ts';
import { ROOT, stopProcess } from '../../scripts/local.ts';
import { spawn } from 'node:child_process';
import { TASKS } from './answers.ts';
import { openBench } from './bench.ts';


test('workers killed at any moment record no queue twice and none without an approval', async t => {
  const b = await openBench(); let worker: ReturnType<typeof spawn> | undefined;
  try {
    await b.prepare(); const agent = await b.agent([(await b.model('sim-queue')).grant]), CASES = 20;
    const url = b.t.workerPool.options.connectionString!, open = () => spawn(process.execPath, ['--import', 'tsx', 'apps/worker/main.ts'], { cwd: ROOT, stdio: 'ignore', env: { PATH: process.env.PATH, WORKER_DATABASE_URL: url, WORKER_LEASE_MS: '1000', MODEL_PROVIDER_ORIGIN: b.double.origin } });
    const cases = await b.cases(Array.from({ length: CASES }, (_, i) => ({ text: `Password reset ${i} fails` }))), runs: string[] = []; for (const c of cases) runs.push(await b.start(c, agent.id), await b.start(c));
    let kills = 0, holding = 0;
    const left = async (states: string[]) => (await b.sql('SELECT count(*)::int AS n FROM run WHERE id = ANY($1) AND status = ANY($2)', [runs, states]))[0].n as number;
    /** Kills the worker as soon as it holds a job, after a random moment, and starts another. */
    const until = async (states: string[]) => {
      const end = Date.now() + 240_000;
      while (await left(states)) {
        assert.ok(Date.now() < end, 'it takes too long'); worker = open(); const n = await left(states), stop = Date.now() + 8000;
        while (await left(states) > n - 3 && Date.now() < stop) await new Promise(r => setTimeout(r, 5));
        await new Promise(r => setTimeout(r, Math.random() * 40)); await stopProcess(worker, 'SIGKILL');
        kills++; holding += (await b.sql("SELECT count(*)::int AS n FROM outbox WHERE run_id = ANY($1) AND status = 'pending' AND attempts > 0 AND available_at > now() AND NOT EXISTS (SELECT 1 FROM run r WHERE r.id = outbox.run_id AND r.status = 'waiting' AND outbox.available_at > now() + interval '1 second')", [runs]))[0].n ? 1 : 0;
      }
    };
    await until(['queued', 'running']); const asked = (await b.sql("SELECT run_id AS run FROM approval WHERE run_id = ANY($1) AND status = 'waiting'", [runs])).map(r => r.run as string);
    for (const run of asked) assert.equal((await b.decide(run)).status, 200);
    await until(['queued', 'running', 'waiting']);
    const [r] = await b.sql(`SELECT count(*)::int AS receipts, count(DISTINCT t.case_id)::int AS cases, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM approval a WHERE a.run_id = e.run_id AND a.status = 'used' AND a.approver_id <> a.requested_by AND a.payload = e.result))::int AS approved
      FROM effect_receipt e JOIN triage_run t USING (run_id) JOIN run r ON r.id = e.run_id WHERE r.tenant_id = $1 AND r.task = ANY($2)`, [NORTHLINE.id, Object.values(TASKS)]);
    const sorted = (await b.sql("SELECT count(*)::int AS n FROM service_case WHERE id = ANY($1) AND category <> 'unsorted'", [cases]))[0].n;
    t.diagnostic(`${kills} kills, ${holding} while a job was held; ${asked.length} approvals; ${r.receipts} queues recorded for ${CASES} cases`);
    assert.deepEqual([r.receipts, r.cases, r.approved, sorted], [CASES, CASES, CASES, CASES]); assert.ok(kills >= 5 && holding >= 1, `${kills} kills, ${holding} while a job was held`);
  } finally { if (worker) await stopProcess(worker, 'SIGKILL'); await b.close(); }
});
