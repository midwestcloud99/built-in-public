// Auto: the cheapest approved model that may read the text and is large enough for it. A rule of thumb in code, not a judgement by a model:
// the size of the text chooses the tier, the label rules models out, and the price decides among the rest. If the answer does not come, the request goes one tier up, once.
import type { Tx } from '../../packages/persistence/index.ts';
import { LEVELS, NAMED, TIERS, type Tier } from './catalog.ts';

export type Candidate = { id: string; name: string; status: string; maxClassification: string; maxInputTokens: number; inputPrice: number; outputPrice: number };
export type Routed = { modelId: string; tier: Tier; /** In words, for the record of the request. */ why: string };
/** Up to 600 bytes is a short question, up to 3,000 a document to read, and more than that is long. */
export const sizeOf = (bytes: number): Tier => bytes <= 600 ? 'Fast' : bytes <= 3000 ? 'Balanced' : 'Deep';
const tierOf = (name: string): Tier | undefined => (NAMED as Record<string, { tier: Tier }>)[name]?.tier;

/**
 * Null when no approved model of that tier or a higher one may read the text. `above` asks for a tier higher than that one.
 * `granted` is for an agent, whose models are the few its version was given: one the catalogue gives no tier counts as Fast, the smallest,
 * and when none of the tier the text needs or a higher one may read it, the highest tier below is taken, so that a grant of small models still gets an answer.
 */
export function route(models: readonly Candidate[], ask: { classification: string | null; text: string }, above?: Tier, granted = false): Routed | null {
  const bytes = Buffer.byteLength(ask.text), sized = sizeOf(bytes), level = LEVELS.indexOf(ask.classification as (typeof LEVELS)[number]), from = above ? TIERS.indexOf(above) + 1 : TIERS.indexOf(sized);
  const tier = (name: string) => tierOf(name) ?? (granted ? TIERS[0] : undefined);
  const may = models.filter(m => m.status === 'approved' && tier(m.name) && level >= 0 && level <= LEVELS.indexOf(m.maxClassification as (typeof LEVELS)[number]) && bytes + 16 <= m.maxInputTokens);
  const best = (t: Tier) => may.filter(m => tier(m.name) === t).sort((a, b) => a.inputPrice + a.outputPrice - (b.inputPrice + b.outputPrice) || a.name.localeCompare(b.name));
  for (const t of TIERS.slice(from)) {
    const [first, ...rest] = best(t);
    if (first) return { modelId: first.id, tier: t, why: `${t}: ${above ? `one tier up after ${above} gave no answer` : t === sized ? { Fast: 'a short text', Balanced: 'a text of medium length', Deep: 'a long text' }[sized] : `no ${sized.toLowerCase()} model may read ${ask.classification} text`}, cheapest of ${rest.length + 1} allowed` };
  }
  if (granted) for (const t of TIERS.slice(0, from).reverse()) {
    const [first, ...rest] = best(t);
    if (first) return { modelId: first.id, tier: t, why: `${t}: no ${sized.toLowerCase()} or larger model is granted, cheapest of ${rest.length + 1} allowed` };
  }
  return null;
}

const CANDIDATES = 'SELECT id, name, status, max_classification AS "maxClassification", max_input_tokens AS "maxInputTokens", input_price::float8 AS "inputPrice", output_price::float8 AS "outputPrice" FROM ai_model';
/** Every model of the organization, or those with these ids, as the router reads them. */
export const candidates = async (tx: Tx, ids?: readonly string[]): Promise<Candidate[]> => (await tx.query(ids ? `${CANDIDATES} WHERE id = ANY($1)` : CANDIDATES, ids ? [ids] : [])).rows;
