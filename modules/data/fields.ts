// The standard export format (mapping version 1). Kept apart from contract.ts so the portal page can use it without loading Zod.
export const FIELDS = ['reference', 'organization', 'opened_at', 'first_assigned_at', 'reassignments', 'triage_minutes', 'classification', 'summary'] as const;
export type Field = (typeof FIELDS)[number];
export type Mapping = Record<Field, string>;
export const STANDARD = Object.fromEntries(FIELDS.map(f => [f, f])) as Mapping;
/** Fewer than this many field names in the first row means it is probably data, not a header. Its text must then not be saved or shown as column names. */
export const MIN_KNOWN_COLUMNS = 4;
/** The server's limit for a whole request (bodyLimit in apps/api/server.ts). The page checks it first to give a clearer message. */
export const MAX_REQUEST_BYTES = 16_384;
