// Reviews that were kept with a decision. They are read as text, so nothing that changes later can make a decision unreadable.
/** The number of the shape that `Review` in contract.ts has now, saved with every decision. The page draws a kept review only if it has this number, and shows any other as it was saved.
 *  Raise it with every change to `Review`, and add the new fingerprint to executive.test.ts. Never change an old one: reviews with that number are on record. */
export const SHAPE = 1;
