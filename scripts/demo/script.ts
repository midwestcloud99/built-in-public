// Reads the numbered lines of docs/DEMO.md as steps a browser can take. A line that is not one of these kinds is an error, so the script cannot hold a step that nobody checks.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../local.ts';

export type Step = { part: string; line: string } & ({ do: 'open' } | { do: 'sign in'; name: string; email: string } | { do: 'menu' | 'click' | 'tick'; text: string } | { do: 'type' | 'choose'; text: string; field: string } | { do: 'look'; under: string | null; texts: string[] });
export function readScript(text = readFileSync(join(ROOT, 'docs/DEMO.md'), 'utf8')): Step[] {
  let part = ''; const steps: Step[] = [];
  for (const row of text.split('\n')) {
    if (row.startsWith('## ')) part = row.slice(3);
    const line = /^\s*\d+[.)] (.+)$/.exec(row)?.[1]; if (!line) continue;
    const at = { part, line }, is = (pattern: RegExp) => pattern.exec(line)?.slice(1) as string[] | undefined; let m: string[] | undefined;
    if (line === 'Open the address from the terminal.') steps.push({ ...at, do: 'open' });
    else if ((m = is(/^Sign in as ([^`*]+) with `([^`]+)`\.$/))) steps.push({ ...at, do: 'sign in', name: m[0]!, email: m[1]! });
    else if ((m = is(/^Click \*\*([^*]+)\*\* in the menu\.$/))) steps.push({ ...at, do: 'menu', text: m[0]! });
    else if ((m = is(/^Click \*\*([^*]+)\*\*\.$/))) steps.push({ ...at, do: 'click', text: m[0]! });
    else if ((m = is(/^Tick \*\*([^*]+)\*\*\.$/))) steps.push({ ...at, do: 'tick', text: m[0]! });
    else if ((m = is(/^Type `([^`]+)` in \*\*([^*]+)\*\*\.$/))) steps.push({ ...at, do: 'type', text: m[0]!, field: m[1]! });
    else if ((m = is(/^Choose \*\*([^*]+)\*\* in \*\*([^*]+)\*\*\.$/))) steps.push({ ...at, do: 'choose', text: m[0]!, field: m[1]! });
    else if ((m = is(/^Look (?:under \*\*([^*]+)\*\* )?for ((?:\*\*[^*]+\*\*(?:, | and )?)+)\.?$/))) steps.push({ ...at, do: 'look', under: m[0] ?? null, texts: [...m[1]!.matchAll(/\*\*([^*]+)\*\*/g)].map(x => x[1]!) });
    else throw Error(`DEMO.md, "${part}": nobody can check this line: ${line}`);
  }
  return steps;
}
