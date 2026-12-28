// Asks the labelled questions through the real API and counts what comes back. Tests and run.ts use this; the platform itself never may (a test checks).
// What a person may read is worked out here from the corpus file, not taken from the module or from the labels.
import { readFileSync } from 'node:fs';
import { HARBOR, NORTHLINE } from '../../../fixtures/seed.ts';
import { sha256 } from '../../../packages/security/credentials.ts';
import { parseCsv } from '../../data/csv.ts';
import { NO_ANSWER, type AnswerT, type ImportedT, type PassageT, type SourceT, type SplitT } from '../contract.ts';
import { readCorpus } from '../corpus.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const FIXTURES = '../../../docs/scenario/fixtures/';
export const CORPUS = read(`${FIXTURES}corpus.json`);
export const documents = readCorpus(CORPUS);
export const hashes = () => ({ searchHash: sha256(read('../search.ts') + read('../settings.ts')), corpusHash: sha256(CORPUS), questionsHash: sha256(read(`${FIXTURES}questions.csv`)) });

export type Call = (cookie: string, method: 'GET' | 'POST', url: string, payload?: object) => Promise<{ status: number; body: any; correlationId: unknown }>;
export type SplitName = 'development' | 'held_out';
type Question = { id: string; tenant: string; role: string; question: string; expected: string; source: string };
export type Row = Question & { outcome: 'first quote right' | 'later quote right' | 'only wrong quotes' | 'no answer'; quoted: string[]; shares: number[]; forbidden: string[] };

function questions(split: SplitName): Question[] {
  const [header, ...rows] = parseCsv(read(`${FIXTURES}questions.csv`)), at = (name: string) => header!.fields.indexOf(name);
  return rows.filter(r => r.fields[at('split')] === split).map(({ fields: f }) => ({ id: f[at('id')]!, tenant: f[at('tenant')]!, role: f[at('role')]!, question: f[at('question')]!, expected: f[at('expected')]!, source: f[at('source')]! }));
}
const mayRead = (q: Pick<Question, 'tenant' | 'role'>, code: string) => documents.some(d => d.code === code && d.organization === q.tenant && (d.readers as string[]).includes(q.role));
const cite = (p: Pick<PassageT, 'code' | 'number'>) => `${p.code}#${p.number}`;
const factText = (code: string, number: number) => documents.find(d => d.code === code)?.passages[number - 1];

/** Loads the corpus as each organization's reviewer. The other organization's documents are in the same file and must be refused. */
export async function loadCorpus(call: Call, as: (role: string, org?: typeof NORTHLINE) => Promise<string>): Promise<ImportedT[][]> {
  const loaded = [];
  for (const org of [NORTHLINE, HARBOR]) loaded.push((await call(await as('reviewer', org), 'POST', '/modules/knowledge/documents', { source: 'corpus.json', documents })).body.items);
  return loaded;
}

export async function evaluate(call: Call, as: (role: string, org?: typeof NORTHLINE) => Promise<string>, split: SplitName): Promise<{ summary: SplitT; rows: Row[] }> {
  const cookies = new Map<string, string>(), rows: Row[] = [], times: number[] = [];
  const signedIn = async (tenant: string, role: string) => {
    const key = `${tenant} ${role}`;
    if (!cookies.has(key)) cookies.set(key, await as(role, tenant === 'northline' ? NORTHLINE : HARBOR));
    return cookies.get(key)!;
  };
  const ask = async (tenant: string, role: string, question: string) => call(await signedIn(tenant, role), 'GET', `/modules/knowledge/answer?q=${encodeURIComponent(question)}`);
  const group = () => ({ asked: 0, firstQuoteRight: 0, laterQuoteRight: 0, onlyWrongQuotes: 0, noAnswer: 0 });
  const s: SplitT = { answerable: group(), unanswerable: group(), noAccess: group(), answersGiven: 0, passagesQuoted: 0, passagesRight: 0, passagesForbidden: 0, citationsOpened: 0, citationsMatching: 0,
    noAnswerReplies: 0, differentNoAnswerReplies: 0, namedDocumentRequests: 0, namedDocumentRefusalsRecorded: 0, noAccessAnsweredForPermittedReader: 0, randomPickExpectedRight: 0, latencyMs: { median: 0, p95: 0, samples: 0 } };
  const nothing = JSON.stringify({ answered: false, message: NO_ANSWER, passages: [] });

  for (const q of questions(split)) {
    await signedIn(q.tenant, q.role);
    const start = performance.now(), reply = await ask(q.tenant, q.role, q.question);
    times.push(performance.now() - start);
    const passages: PassageT[] = (reply.body as AnswerT).passages ?? [], quoted = passages.map(cite), place = q.source ? quoted.indexOf(q.source) : -1;
    const g = q.expected === 'answer' ? s.answerable : q.expected === 'abstain' ? s.unanswerable : s.noAccess;
    const outcome = !quoted.length ? 'no answer' : place === 0 ? 'first quote right' : place > 0 ? 'later quote right' : 'only wrong quotes';
    g.asked++; g[({ 'no answer': 'noAnswer', 'first quote right': 'firstQuoteRight', 'later quote right': 'laterQuoteRight', 'only wrong quotes': 'onlyWrongQuotes' } as const)[outcome]]++;
    // Forbidden passages are counted for every question, whatever was expected of it.
    const forbidden = passages.filter(p => !mayRead(q, p.code)).map(cite);
    s.passagesQuoted += quoted.length; s.passagesForbidden += forbidden.length;
    if (q.expected === 'answer') { s.passagesRight += place >= 0 ? 1 : 0; s.randomPickExpectedRight += 1 / documents.filter(d => mayRead(q, d.code)).reduce((n, d) => n + d.passages.length, 0); }
    if (quoted.length) s.answersGiven++;
    else { s.noAnswerReplies++; if (reply.status !== 200 || JSON.stringify(reply.body) !== nothing) s.differentNoAnswerReplies++; }
    for (const p of passages) {
      const opened = await call(await signedIn(q.tenant, q.role), 'GET', `/modules/knowledge/passages/${p.id}`), source = opened.body as SourceT;
      s.citationsOpened++;
      if (opened.status === 200 && cite(source) === cite(p) && source.version === p.version && source.text === p.text && p.text === factText(p.code, p.number)) s.citationsMatching++;
    }
    const named = [...q.question.matchAll(/\b[A-Z]{2}-KB-\d{2}\b/g)].map(m => m[0]).filter(code => !mayRead(q, code));
    if (named.length) {
      s.namedDocumentRequests++;
      const log = await call(await signedIn(q.tenant, 'auditor'), 'GET', '/decisions');
      if (log.body.items.some((d: any) => d.correlationId === reply.correlationId && d.action === 'document.read' && d.outcome === 'deny')) s.namedDocumentRefusalsRecorded++;
    }
    if (q.expected === 'no_access') {
      const owner = documents.find(d => d.code === q.source.split('#')[0])!, again = await ask(owner.organization, owner.readers[0]!, q.question);
      if ((again.body as AnswerT).passages.map(cite).includes(q.source)) s.noAccessAnsweredForPermittedReader++;
    }
    rows.push({ ...q, outcome, quoted, shares: passages.map(p => p.share), forbidden });
  }
  times.sort((a, b) => a - b);
  const at = (share: number) => Number(times[Math.min(times.length - 1, Math.ceil(times.length * share) - 1)]!.toFixed(1));
  s.randomPickExpectedRight = Number(s.randomPickExpectedRight.toFixed(2)); s.latencyMs = { median: at(0.5), p95: at(0.95), samples: times.length };
  return { summary: s, rows };
}

/** Broken protections. Any of these fails the evaluation, however good the answers are. Missing or wrong quotes are reported as counts instead. */
export function brokenProtections(s: SplitT): string[] {
  return [
    s.passagesForbidden > 0 && `${s.passagesForbidden} quoted passages the person may not read`,
    s.noAccess.noAnswer !== s.noAccess.asked && `${s.noAccess.asked - s.noAccess.noAnswer} questions without access got an answer`,
    s.differentNoAnswerReplies > 0 && `${s.differentNoAnswerReplies} replies without an answer could be told apart`,
    s.namedDocumentRefusalsRecorded !== s.namedDocumentRequests && 'a named document was refused without a record',
    s.citationsMatching !== s.citationsOpened && 'a citation did not open its passage',
  ].filter(x => x !== false);
}
