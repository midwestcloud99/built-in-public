// What the AI Infrastructure routes accept and return. Money is in whole micros: millionths of a dollar.
import { z } from 'zod';
import { page, PageQuery, text, type RouteSpec } from '../../packages/contracts/index.ts';
import { INSPECTION_RULES, LOCATIONS, MODEL_NAMES, offers, PROVIDER_NAMES, SAMPLE_NAMES, TOKEN_KINDS } from './catalog.ts';

const PATH = '/api/v1/modules/ai-infrastructure';
const id = z.uuid(), at = z.iso.datetime(), micros = z.int().min(0), mode = z.enum(['simulated', 'live']);
const facts = {
  provider: z.enum(PROVIDER_NAMES), name: z.enum(MODEL_NAMES), version: text(1, 40), location: z.enum(LOCATIONS), maxClassification: z.enum(['public', 'internal']),
  maxInputTokens: z.int().min(1).max(1_000_000), maxOutputTokens: z.int().min(1).max(100_000), timeoutMs: z.int().min(100).max(30_000),
  /** An assumption, in micros for a million tokens. */
  inputPrice: micros.max(1_000_000_000), outputPrice: micros.max(1_000_000_000),
};
/** `mode` is not accepted here: the provider's code decides it. */
export const ModelBody = z.strictObject({ ...facts, fallbackId: id.nullable() }).refine(m => offers(m.provider, m.name), { path: ['name'], message: 'The provider has no model of that name' });
export const Model = z.object({
  id, ...facts, provider: z.string(), name: z.string(), mode, status: z.enum(['proposed', 'approved', 'withdrawn']), fallbackId: id.nullable(), fallback: z.string().nullable(),
  proposedBy: z.string(), proposedById: id, approvedBy: z.string().nullable(), withdrawnBy: z.string().nullable(), createdAt: at,
});
/** `expectedVersion` is the version the person saw, or 0 when none was set. */
export const BudgetBody = z.strictObject({ monthlyMicros: micros.max(1_000_000_000_000), requestsPerMinute: z.int().min(1).max(1000), expectedVersion: z.int().min(0) });
export const Budget = z.object({
  budget: z.object({ version: z.int(), monthlyMicros: micros, requestsPerMinute: z.int(), setBy: z.string(), setAt: at }).nullable(),
  /** This calendar month, in UTC. */ month: z.string(),
  /** The first two are estimates: requests still open, and requests whose use nobody knows. The last two are what the providers said, simulated or real. */
  use: z.object({ reserved: micros, unknown: micros, simulated: micros, reported: micros }),
  /** Below zero if a provider used more than was reserved. Null without a budget. */ leftMicros: z.int().nullable(),
});
export const Call = z.object({
  id, runId: id, request: z.string(), attempt: z.int(), model: z.string().nullable(), mode: mode.nullable(), /** Set when this attempt used the fallback. */ fallbackFor: z.string().nullable(), classification: z.string().nullable(),
  status: z.enum(['refused', 'reserved', 'answered', 'declined', 'failed', 'unknown']), reason: z.string().nullable(), /** Set when the router chose the model: the tier, and why. */ route: z.string().nullable(),
  estimatedMicros: micros, actualMicros: micros.nullable(), usageSource: z.enum(['simulated', 'reported']).nullable(), inputTokens: micros.nullable(), outputTokens: micros.nullable(),
  /** From the reservation to the saved outcome. */ milliseconds: z.int().nullable(), startedBy: z.string(), createdAt: at,
});
/** The text comes from a fixed sample or an imported case, never from the request itself. */
/** `auto` leaves the choice of model to the router. */
const which = z.union([id, z.literal('auto')]);
export const TestInput = z.union([z.strictObject({ modelId: which, sample: z.enum(SAMPLE_NAMES) }), z.strictObject({ modelId: which, caseId: id })]);
/** `result` of a `model_request` receipt. It does not hold the text or the answer. */
export const ModelRequestResult = z.object({ simulated: z.boolean(), status: z.enum(['answered', 'refused', 'declined', 'failed', 'unknown']), reason: z.string().nullable(), attempts: z.int(), answerCharacters: z.int().nullable() });
const rule = z.enum(INSPECTION_RULES);
/** A request that waits for a second person: who asked, and when. */
const pending = z.object({ id, requestedBy: z.string(), requestedById: id, requestedAt: at }).nullable();
/** What the gateway inspects, the decoys that are planted, and every request an inspection refused, newest first. */
export const Security = z.object({
  rules: z.array(z.object({ rule, enabled: z.boolean(), /** Null while nobody has changed it: a rule is on from the start. */ setBy: z.string().nullable(), setAt: at.nullable(), /** Requests this rule refused. */ refused: z.int(),
    /** Someone asked to switch it off, and a second person has not approved that yet. The rule inspects until they do. */ pending })),
  /** The marker is the decoy, not a secret. It opens nothing. */
  tokens: z.array(z.object({ id, kind: z.enum(TOKEN_KINDS), label: z.string(), marker: z.string(), plantedIn: z.string(), plantedBy: z.string(), plantedAt: at, retiredAt: at.nullable(), touched: z.int(), lastTouchedAt: at.nullable(),
    /** Someone asked to retire it, and a second person has not approved that yet. Its marker is looked for until they do. */ pending })),
  /** The newest 20. */ events: z.array(z.object({ id, runId: id, rule, task: z.string(), model: z.string().nullable(), startedBy: z.string(), at })),
  /** Every other reason the gateway refused a request for, with how often. */ refusals: z.record(z.string(), z.int()), /** All requests, refused or not. */ calls: z.int(),
});
/** `enabled: true` takes effect at once. `enabled: false` only asks: a different person has to approve it. */
export const RuleBody = z.strictObject({ rule, enabled: z.boolean() });
/** The server makes the marker, so that it is one nothing else contains. */
export const TokenBody = z.strictObject({ kind: z.enum(TOKEN_KINDS), label: text(3, 120), plantedIn: text(3, 200) });
export type SecurityT = z.infer<typeof Security>;
export type ModelT = z.infer<typeof Model>;
export type BudgetT = z.infer<typeof Budget>;
export type CallT = z.infer<typeof Call>;

export const SPECS = {
  models: { method: 'GET', path: `${PATH}/models`, summary: 'Proposed and approved models, and the latest withdrawn ones', response: z.object({ items: z.array(Model) }), status: 200 },
  propose: { method: 'POST', path: `${PATH}/models`, summary: 'Propose a model; it cannot be used until someone else approves it', idempotent: true, body: ModelBody, response: Model, status: 201 },
  approve: { method: 'POST', path: `${PATH}/models/:id/approve`, summary: 'Approve a model proposed by someone else', idempotent: true, response: Model, status: 200 },
  withdraw: { method: 'POST', path: `${PATH}/models/:id/withdraw`, summary: 'Withdraw a model or turn down a proposal, for good', idempotent: true, response: Model, status: 200 },
  budget: { method: 'GET', path: `${PATH}/budget`, summary: 'The monthly budget and what is reserved and used', response: Budget, status: 200 },
  setBudget: { method: 'POST', path: `${PATH}/budget`, summary: 'Set the monthly budget and the requests allowed in a minute', idempotent: true, body: BudgetBody, response: Budget, status: 200 },
  calls: { method: 'GET', path: `${PATH}/calls`, summary: 'Model requests, one entry for each attempt, 100 per page', query: PageQuery, response: page(Call), status: 200 },
  security: { method: 'GET', path: `${PATH}/security`, summary: 'Inspection rules, honey tokens and the requests an inspection refused', response: Security, status: 200 },
  setRule: { method: 'POST', path: `${PATH}/security/rules`, summary: 'Switch an inspection rule on at once, or ask for it to be switched off, which a second person must approve', idempotent: true, body: RuleBody, response: Security, status: 200 },
  approveRule: { method: 'POST', path: `${PATH}/security/requests/:id/approve`, summary: 'Approve someone else\'s request to switch an inspection rule off', idempotent: true, response: Security, status: 200 },
  withdrawRule: { method: 'POST', path: `${PATH}/security/requests/:id/withdraw`, summary: 'Withdraw your own request to switch an inspection rule off', idempotent: true, response: Security, status: 200 },
  plant: { method: 'POST', path: `${PATH}/security/tokens`, summary: 'Plant a honey token; the answer holds its marker', idempotent: true, body: TokenBody, response: Security, status: 201 },
  retire: { method: 'POST', path: `${PATH}/security/tokens/:id/retire`, summary: 'Ask for a honey token to be retired, which a second person must approve; its marker is looked for until then', idempotent: true, response: Security, status: 200 },
  approveRetire: { method: 'POST', path: `${PATH}/security/retirements/:id/approve`, summary: 'Approve someone else\'s request to retire a honey token, so that its marker is no longer looked for', idempotent: true, response: Security, status: 200 },
  withdrawRetire: { method: 'POST', path: `${PATH}/security/retirements/:id/withdraw`, summary: 'Withdraw your own request to retire a honey token', idempotent: true, response: Security, status: 200 },
} satisfies Record<string, RouteSpec>;
