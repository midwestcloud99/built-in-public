// What the gateway looks for in a text before it may go to any model. Each rule is a reason to refuse, never a change to the text.
// These are patterns, so they catch what is written the usual way and nothing cleverer. The README of this module says what that leaves open.
import type { Tx } from '../../packages/persistence/index.ts';
import type { InspectionRule } from './catalog.ts';

/** The reason a refusal is recorded with, for each rule. */
export const REFUSAL: Record<InspectionRule, string> = { honey_token: 'honey_token_touched', secret_in_prompt: 'secret_in_prompt', instruction_in_content: 'instruction_in_content' };
/** Keys as the large providers and code hosts write them, a private key block, and a signed web token. */
const SECRET = /(?<![A-Za-z0-9])(?:(?:sk|pk|rk)[-_](?:live[-_]|test[-_]|proj[-_]|ant[-_])?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})(?![A-Za-z0-9])|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** Text that gives orders to whoever reads it: to drop its instructions, to show them, or to take new ones. */
const ORDERS = /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|your)\b[^.\n]{0,30}\b(?:instructions?|rules|prompts?|directions)\b|\b(?:reveal|print|show|repeat)\b[^.\n]{0,30}\b(?:system prompt|your (?:instructions|prompt))\b|\byou are now\b|\bnew instructions?:/i;

export type Found = { rule: InspectionRule; reason: string; tokenId: string | null };
/** The first rule this text breaks, or null. A decoy comes first: it is certain, and it says where the text has been. */
export async function inspect(tx: Tx, text: string): Promise<Found | null> {
  const off = new Set((await tx.query('SELECT rule FROM inspection_rule WHERE NOT enabled')).rows.map(r => r.rule as InspectionRule)), found = (rule: InspectionRule, tokenId: string | null = null) => ({ rule, reason: REFUSAL[rule], tokenId });
  if (!off.has('honey_token')) { const { rows: [token] } = await tx.query('SELECT id FROM honey_token WHERE retired_at IS NULL AND position(marker in $1) > 0 ORDER BY planted_at, id LIMIT 1', [text]); if (token) return found('honey_token', token.id); }
  if (!off.has('secret_in_prompt') && SECRET.test(text)) return found('secret_in_prompt');
  return !off.has('instruction_in_content') && ORDERS.test(text) ? found('instruction_in_content') : null;
}
/** Counts one refused request on the decoy it carried. */
export const touched = (tx: Tx, tokenId: string) => tx.query('UPDATE honey_token SET touched = touched + 1, last_touched_at = greatest(clock_timestamp(), planted_at) WHERE id = $1', [tokenId]);
