// Shared by the governance routes.
import type { Action } from '../../packages/contracts/index.ts';
import { recorded, refuse, type Ctx, type Result } from '../../packages/module-kit/index.ts';
import type { PolicyResult } from '../../packages/security/policy.ts';

export { body, tell } from '../../packages/module-kit/index.ts';
/** Records the final answer once and returns the refusal, or null to go ahead. `conflict` is a reason the permission rules do not cover, used only if they allow. */
export async function settle(c: Ctx, action: Action, resourceId: string, verdict: PolicyResult, conflict: string | false | null = null): Promise<Result | null> {
  const reasonCode = verdict.allow && conflict ? conflict : verdict.reasonCode, allow = verdict.allow && !conflict;
  await recorded(c, action, resourceId, { ...verdict, allow, reasonCode });
  if (allow) return null;
  // These say what state the record is in, not what this person may do.
  return verdict.allow || verdict.review || ['not_stopped', 'approval_used', 'approval_expired'].includes(reasonCode) ? refuse(c, 409, 'conflict', reasonCode) : refuse(c, 403, 'forbidden', reasonCode);
}
