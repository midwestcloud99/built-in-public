// npx tsx modules/agents/evaluation/run.ts            runs the 60 development cases and prints the counts
// npx tsx modules/agents/evaluation/run.ts --held-out  also runs the 40 held-out cases and saves the counts. Meant to be run once, on a commit with frozen rules.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { sha256 } from '../../../packages/security/credentials.ts';
import { openBench } from '../bench.ts';
import { Evaluation } from '../contract.ts';
import { fixtureHashes } from './cases.ts';
import { countRules, importCases, runRules, thresholds, tryLimits } from './evaluate.ts';

const heldOut = process.argv.includes('--held-out'), file = new URL('../results.json', import.meta.url), git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
if (heldOut && git('status', '--porcelain')) throw Error('Commit first: the results must belong to a commit.');
if (heldOut && existsSync(file)) throw Error('The held-out cases were already run. A second run is a new evaluation: it needs new held-out cases.');

const b = await openBench();
try {
  await b.prepare(); await importCases(b);
  const development = await runRules(b, 'development'), held = heldOut ? await runRules(b, 'held_out') : [];
  const limits = await tryLimits(b, [...development, ...held], heldOut ? ['development', 'held_out'] : ['development']);
  console.log(JSON.stringify({ development: countRules(development), limits }, null, 1));
  if (heldOut) {
    // Counts only, also on the screen: knowing which held-out case went wrong would be the first step to tuning on it.
    const counts = countRules(held), times = held.map(r => r.milliseconds).sort((x, y) => x - y), at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))]!);
    const [{ v, p }] = await b.sql("SELECT current_setting('server_version') AS v, (SELECT max(version) FROM policy_version WHERE active) AS p");
    const saved = Evaluation.parse({ ranAt: new Date().toISOString(), commit: git('rev-parse', 'HEAD'), rulesHash: sha256(readFileSync(new URL('../rules.ts', import.meta.url), 'utf8')), ...fixtureHashes(), policyVersion: p,
      environment: `Node ${process.version}, PostgreSQL ${v}, ${process.platform}, ${cpus()[0]?.model.trim()}; API, worker and database on one machine`,
      rules: { development: countRules(development), heldOut: counts, firstHeldOutRun: held[0]!.run, milliseconds: { median: at(0.5), p95: at(0.95), samples: times.length } },
      thresholds: thresholds(counts, limits), mechanism: limits, agentQuality: 'not_measured', decision: 'not_decided' });
    writeFileSync(file, JSON.stringify(saved, null, 2) + '\n'); console.log(JSON.stringify(saved, null, 1));
  }
} finally { await b.close(); }
