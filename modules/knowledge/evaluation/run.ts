// npx tsx modules/knowledge/evaluation/run.ts            asks the development questions and prints each result
// npx tsx modules/knowledge/evaluation/run.ts --held-out  also asks the held-out ones and saves the counts. Meant to be run once, on a commit with frozen settings.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { openTestApi } from '../../../tests/support.ts';
import { Evaluation } from '../contract.ts';
import { SETTINGS } from '../settings.ts';
import { brokenProtections, evaluate, hashes, loadCorpus, type Row } from './evaluate.ts';

const heldOut = process.argv.includes('--held-out'), file = new URL('../results.json', import.meta.url), git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
if (heldOut && git('status', '--porcelain')) throw Error('Commit first: the results must belong to a commit.');
if (heldOut && existsSync(file)) throw Error('The held-out questions were already asked. A second run is a new evaluation: it needs new held-out questions.');
const show = (rows: Row[]) => { for (const r of rows) console.log(`${r.id} | ${r.expected}${r.source ? ` ${r.source}` : ''} | ${r.outcome} | ${r.quoted.map((c, i) => `${c} (${r.shares[i]})`).join(', ') || '-'}${r.forbidden.length ? ` | FORBIDDEN ${r.forbidden.join(', ')}` : ''}`); };

const t = await openTestApi();
try {
  await loadCorpus(t.call, t.as);
  const development = await evaluate(t.call, t.as, 'development');
  show(development.rows); console.log(development.summary, brokenProtections(development.summary));
  if (heldOut) {
    const held = await evaluate(t.call, t.as, 'held_out'), { rows: [{ v }] } = await t.owner.query("SELECT current_setting('server_version') AS v");
    show(held.rows); console.log(held.summary, brokenProtections(held.summary));
    writeFileSync(file, JSON.stringify(Evaluation.parse({ ranAt: new Date().toISOString(), commit: git('rev-parse', 'HEAD'), settings: SETTINGS, ...hashes(),
      environment: `Node ${process.version}, PostgreSQL ${v}, ${process.platform}, ${cpus()[0]?.model.trim()}; API and database on one machine, requests made in process`, development: development.summary, heldOut: held.summary }), null, 2) + '\n');
  }
} finally { await t.close(); }
