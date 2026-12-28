// This file loads nothing else, because scripts/start.ts needs it at once.
/** The longest that one call to the outside may take. */
export const MAX_CALL_MS = 60_000;
/** How long a stop waits for the worker: the longest call, and time to save how it ended. Derived, so that no allowed call can lose its result at a stop. */
export const STOP_MS = MAX_CALL_MS + 15_000;
