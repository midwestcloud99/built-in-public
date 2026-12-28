// What the Engineering routes accept and return.
import { z } from 'zod';
import { text, type RouteSpec } from '../../packages/contracts/index.ts';

const PATH = '/api/v1/modules/engineering';
const id = z.uuid(), at = z.iso.datetime(), hash = z.string().regex(/^[0-9a-f]{64}$/), commit = z.string().regex(/^[0-9a-f]{40}$/, 'Give the full 40-character commit ID'), count = z.int().min(0).max(1_000_000);

export const Contract = z.object({ hash, version: z.string(), /** running: what this server serves now. release: kept with a release. pinned: an earlier file kept in the code. */ source: z.enum(['running', 'release', 'pinned']), commit: commit.nullable() });
export const Findings = z.object({
  breaking: count, notChecked: count, compatible: count,
  /** At most 500, the most serious first. The counts are of all of them. */
  findings: z.array(z.object({ level: z.enum(['breaking', 'not_checked', 'compatible']), where: z.string(), at: z.string(), message: z.string(),
    /** For a list of values: those that stay, and those that are new in an answer or gone from a request. */ values: z.object({ kept: z.array(z.string()), changed: z.array(z.string()) }).optional() })),
  /** Every route of either contract, with the worst that was found about it. Missing for a release recorded before this was kept. */
  routes: z.array(z.object({ where: z.string(), result: z.enum(['breaking', 'not_checked', 'compatible', 'same', 'added']) })).optional(),
});
export const CompareQuery = z.strictObject({ /** The older contract. Defaults to the pinned one, from before this module. */ from: hash.optional(), /** The newer contract. Defaults to what this server serves. */ to: hash.optional() });

const release = {
  id, commit, summary: z.string(), contractVersion: z.string(), contractHash: hash, status: z.enum(['proposed', 'approved', 'turned_down']),
  author: z.string(), authorId: id, createdAt: at, decidedBy: z.string().nullable(), decidedAt: at.nullable(),
};
export const Release = z.object(release);
export const Evidence = z.object({
  id, kind: z.enum(['contract', 'database', 'tests', 'typecheck', 'build', 'other']), /** Null when this platform saw it for itself. Otherwise a person said so, and nothing here checked it. */ reportedBy: z.string().nullable(),
  outcome: z.enum(['recorded', 'passed', 'failed']), passed: count.nullable(), failed: count.nullable(), skipped: count.nullable(), command: z.string().nullable(), note: z.string().nullable(), createdAt: at,
  /** False once a newer result of the same kind was reported. */ current: z.boolean(),
});
export const Rollback = z.object({
  /** The approved release that would be restored, or null if there was none before this one. */
  target: z.object({ id, commit, contractVersion: z.string(), contractHash: hash, approvedAt: at }).nullable(),
  /** Applied to this database now and not for the target. None of them can be undone by this platform. */ databaseChanges: z.array(z.string()),
  /** Those of them that were applied after this release was proposed. */ appliedSinceProposed: z.array(z.string()),
  /** Actions the active policy names and the target's code does not know. Null if that could not be read. */ unknownActions: z.array(z.string()).nullable(),
  /** From contract 1.8.0 on, the code ignores those actions. Before that, it refuses the whole policy. */ ignoresUnknownActions: z.boolean().nullable(),
  /** The newest earlier policy that the target's code would understand and could restore. Null if there is none, or if that could not be read. */ restorablePolicy: z.int().nullable(),
  /** What going back would break for callers who already use this release. Null without a target, or if the comparison reached a limit. */ callersBroken: count.nullable(), callersNotChecked: count.nullable(),
});
export const ReleaseDetail = z.object({
  ...release, baselineId: id.nullable(), breakingStatement: z.string().nullable(), comparison: Findings.nullable(), evidence: z.array(Evidence), rollback: Rollback,
  /** The author and everyone who reported evidence. None of them may approve it. */ contributorIds: z.array(id),
  /** Stands for everything above that an approver has to read. */ seen: hash,
  /** The evidence the approver had in front of them. */ approvedEvidence: z.array(id).nullable(), acceptedBreaking: z.boolean().nullable(),
});

/** `contractHash` is the contract the person saw. The server records what it serves itself, and refuses if that is another one. */
export const ProposeBody = z.strictObject({ commit, contractHash: hash, summary: text(3, 200), breakingStatement: text(10, 1000).nullable() });
export const EvidenceBody = z.strictObject({
  kind: z.enum(['tests', 'typecheck', 'build', 'other']), outcome: z.enum(['passed', 'failed']), counts: z.strictObject({ passed: count, failed: count, skipped: count }).nullable(), command: text(1, 200), note: text(1, 500).nullable(),
}).refine(e => (e.kind === 'tests') === (e.counts !== null), 'Counts are given for tests, and only for tests').refine(e => !e.counts || (e.outcome === 'passed') === (e.counts.failed === 0 && e.counts.passed > 0), 'Tests passed only if some ran and none failed');
export const ApproveBody = z.strictObject({ seen: hash, evidenceIds: z.array(id).max(1000), acceptBreaking: z.boolean() });

export type ContractT = z.infer<typeof Contract>;
export type FindingsT = z.infer<typeof Findings>;
export type ReleaseT = z.infer<typeof Release>;
export type EvidenceT = z.infer<typeof Evidence>;
export type ReleaseDetailT = z.infer<typeof ReleaseDetail>;

export const SPECS = {
  contracts: { method: 'GET', path: `${PATH}/contracts`, summary: 'Contracts that can be compared, the running one first', response: z.object({ items: z.array(Contract) }), status: 200 },
  comparison: { method: 'GET', path: `${PATH}/comparison`, summary: 'What changed between two contracts, and what of it breaks callers', query: CompareQuery, response: Findings.extend({ from: Contract, to: Contract }), status: 200 },
  releases: { method: 'GET', path: `${PATH}/releases`, summary: 'Open candidates, then the latest approved and turned down releases', response: z.object({ items: z.array(Release) }), status: 200 },
  release: { method: 'GET', path: `${PATH}/releases/:id`, summary: 'A release with its evidence, contract comparison and what undoing it would take', response: ReleaseDetail, status: 200 },
  propose: { method: 'POST', path: `${PATH}/releases`, summary: 'Propose a release of the version this server runs; nothing is deployed', idempotent: true, body: ProposeBody, response: Release, status: 201 },
  report: { method: 'POST', path: `${PATH}/releases/:id/evidence`, summary: 'Report a check someone ran for a candidate; it is labelled as reported by a person', idempotent: true, body: EvidenceBody, response: Release, status: 201 },
  approve: { method: 'POST', path: `${PATH}/releases/:id/approve`, summary: 'Approve a release someone else worked on, naming the evidence that was read; nothing is deployed', idempotent: true, body: ApproveBody, response: Release, status: 200 },
  turnDown: { method: 'POST', path: `${PATH}/releases/:id/turn-down`, summary: 'Turn down a candidate, or take back your own, for good', idempotent: true, response: Release, status: 200 },
} satisfies Record<string, RouteSpec>;
