// Compares two contract files on this machine: npx tsx modules/engineering/compare-files.ts <old.json> <new.json>
// Ends with 0 if nothing breaks callers, 1 if something does, 2 if only a person can tell, and 3 if a file cannot be read.
import { readFileSync } from 'node:fs';
import { compareContracts } from './compare.ts';

const NAMES = { breaking: 'BREAKS CALLERS', not_checked: 'NOT CHECKED', compatible: 'Compatible' };
const [from, to] = process.argv.slice(2);
if (!from || !to) { console.error('Give two files: the older contract, then the newer one.'); process.exit(3); }
let docs: unknown[];
try { docs = [from, to].map(f => JSON.parse(readFileSync(f, 'utf8'))); } catch (e) { console.error((e as Error).message); process.exit(3); }
const { findings, breaking, notChecked, compatible } = compareContracts(docs[0], docs[1]);
for (const f of findings) console.log(`${NAMES[f.level]}  ${[f.where, f.at].filter(Boolean).join(', ')}: ${f.message}`);
console.log(`${breaking} breaking, ${notChecked} not checked, ${compatible} compatible.`);
process.exit(breaking ? 1 : notChecked ? 2 : 0);
