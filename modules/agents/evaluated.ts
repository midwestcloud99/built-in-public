// The saved counts, or null before the held-out run. Never the cases or labels behind them.
import { existsSync, readFileSync } from 'node:fs';
import { Evaluation, type EvaluationT } from './contract.ts';

const file = new URL('./results.json', import.meta.url);
export const evaluation: EvaluationT | null = existsSync(file) ? Evaluation.parse(JSON.parse(readFileSync(file, 'utf8'))) : null;
