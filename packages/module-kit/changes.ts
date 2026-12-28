// A change that a person must approve each time. The rules and reasons are in docs/adr/0007-approvals.md.
import { z } from 'zod';
import { ACTIONS, text, type Action } from '../contracts/index.ts';
import { sha256 } from '../security/credentials.ts';
import type { TaskContext, TaskReceipt } from './index.ts';
import { visible } from './visible.ts';
import { PermanentError, savable, type OutsideCall } from './outside.ts';

type Payload = Record<string, unknown>;
/** Asks for one change to one record. `source` is this record's own text that the proposal rests on, shown beside it. It must still be the same when the approval is used, and may not come from a restricted record. `agentVersionId` names the agent version that proposed it. */
export type Proposal = { change: string; recordId: string; payload: Payload; source?: string; agentVersionId?: string };
export type Change<P extends Payload = any> = {
  name: string;
  /** What the change does, in words the approver understands. Without one, the name is shown as words. */
  title?: string;
  /** What the person the run acts for must be allowed to do. */
  action: Action;
  /** Everything the change does. The approver sees all of it, so leave nothing out and put no restricted text in. */
  payload: z.ZodType<P>;
  /** A value that differs whenever the record has changed, or null if it does not exist. Lock the row here, so it cannot change before apply(). */
  revision: (c: TaskContext, recordId: string) => Promise<string | null>;
  /** Makes the change, in the transaction that uses the approval. Do only what the payload says. Database work only. */
  apply: (c: TaskContext, recordId: string, payload: P) => Promise<TaskReceipt[]>;
};
/** Defines a change. `propose()` is what a task's next() returns; it is typed by the payload. */
export const defineChange = <P extends Payload>(change: Change<P>) => ({ ...change,
  propose: (recordId: string, payload: P, more: Pick<Proposal, 'source' | 'agentVersionId'> = {}): Proposal => ({ change: change.name, recordId, payload, ...more }) });

/** What the approver reads as the kind of change. */
export const titleOf = ({ name, title }: Change) => title ?? (name[0]!.toUpperCase() + name.slice(1)).replaceAll('_', ' ');

/** The same content always gives the same hash, whatever the order of its keys. */
export const payloadHash = (payload: unknown) => sha256(JSON.stringify(payload, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v));
/** Names one change and everything it does. This is what an approver confirms having read. */
export const fingerprint = (change: string | null, payload: unknown) => payloadHash({ change, payload });
export const MAX_PROPOSAL_CHARS = 8000;
const Rest = z.object({ recordId: z.uuid(), source: text(0, MAX_PROPOSAL_CHARS).nullable(), agentVersionId: z.uuid().nullable() });
/** The proposal exactly as it will be stored, shown and applied. */
export function checkedProposal(change: Change, p: Proposal) {
  const json = savable(change.payload as OutsideCall['result'], p.payload), rest = Rest.safeParse({ recordId: p.recordId, source: p.source ?? null, agentVersionId: p.agentVersionId ?? null });
  if (!json || json.length > MAX_PROPOSAL_CHARS || !rest.success) throw new PermanentError('proposal_invalid');
  const payload = JSON.parse(json) as Payload;
  return { ...rest.data, payload, hash: fingerprint(change.name, payload) };
}
/** Returns what is wrong with a task's changes, or null. */
export function changeProblem(changes: readonly Change[]): string | null {
  for (const change of changes) {
    const { name, action } = change;
    if (!/^[a-z][a-z0-9_]{0,59}$/.test(name) || changes.filter(c => c.name === name).length > 1) return `Change ${name} needs a plain name of its own`;
    const title = titleOf(change);
    if (!text(3, 80).safeParse(title).success || visible(title) !== title || changes.filter(c => titleOf(c).toLowerCase() === title.toLowerCase()).length > 1) return `Change ${name} needs a title of its own, of 3 to 80 characters`;
    if (!ACTIONS.includes(action) || action.endsWith('.read') || action === 'run.start') return `Change ${name} must declare an action that changes something`;
  }
  return null;
}
