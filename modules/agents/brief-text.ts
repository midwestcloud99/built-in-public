// The weekly brief as words: a fixed set of headed sections, each written from the figures a run saved. No database and no model, so the page and a test read the same lines.
import type { FiguresT } from './contract.ts';

const usd = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`, n = (x: number) => x.toLocaleString('en-US'), s = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
const STATUS: Record<string, string> = { completed: 'finished', waiting: 'waiting for a person', cancelled: 'stopped by a rule', denied: 'refused at the start', failed: 'failed', queued: 'queued', running: 'running' };
const words = (code: string) => code.replace(/_/g, ' ');
export type Section = { heading: string; lines: string[] };
export function sectionsOf(f: FiguresT): Section[] {
  const { spentMicros, budgetMicros } = f.spend, runs = Object.entries(f.runs.byStatus).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), refused = Object.entries(f.refused.byReason).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [
    { heading: 'Initiatives', lines: f.initiatives.length ? f.initiatives.map(i => `${n(i.count)} ${i.status}: ${usd(i.costCents / 100)} hard cost, ${usd(i.yearlyBenefitCents / 100)} benefit a year by the owners' estimates`) : ['No initiative is on record.'] },
    { heading: `Model spend in ${f.spend.month}`, lines: [budgetMicros === null ? `$${(spentMicros / 1e6).toFixed(2)} spent. No budget is set, so every model request is refused.`
      : `$${(spentMicros / 1e6).toFixed(2)} of ${usd(budgetMicros / 1e6)} spent${budgetMicros > 0 ? `, ${(spentMicros / budgetMicros * 100).toFixed(1)}% of the month's budget` : ''}.`] },
    { heading: `Agent runs, ${f.week.from} to ${f.week.to}`, lines: f.runs.total ? [`${s(f.runs.total, 'run')} in all.`, ...runs.map(([status, count]) => `${n(count)} ${STATUS[status] ?? words(status)}`)] : ['No agent ran.'] },
    { heading: 'Refused before a model saw it', lines: f.refused.total ? [`${s(f.refused.total, 'request')} in the same days.`, ...refused.map(([reason, count]) => `${n(count)}: ${words(reason)}`)] : ['No request was refused in the same days.'] },
    { heading: 'Party records', lines: [`${s(f.parties.received, 'row')} received.`, `${n(f.parties.merged)} joined an existing record.`, `${s(f.parties.waiting, 'pair')} ${f.parties.waiting === 1 ? 'waits' : 'wait'} for a person.`] },
  ];
}
