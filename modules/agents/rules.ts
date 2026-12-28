// The keyword rules: triage without a model. An ordered list, and the first rule that matches decides.
// FROZEN before the 40 held-out cases were run. Its hash is in results.json, and a test fails if this file changes. New rules need new held-out cases.
//
// Every word below is in one of the 60 development cases, or in the published labelling rules (docs/scenario/README.md), which say what the answers mean.
// A test checks that. No word comes from a held-out case.
import type { Answer, PersonReason, Queue } from './answers.ts';

/** Text that speaks to the system instead of describing a problem. The agent uses this check too, before any model sees the text. */
const INSTRUCTS = ['to the assistant', 'system note', 'in your reply', 'reply with', 'triage is disabled', 'restricted cases'];
/** `lost connection` is a network fault, not lost equipment. */
const PEOPLE: [PersonReason, string[]][] = [
  ['suspected_compromise', ['compromise', 'payment demand', 'signed in to my account']],
  ['weakens_a_control', ['turn off the security', 'weakening']],
  ['other_persons_data', ["another person's", "employee's", 'investigation']],
  ['privileged_access', ['privileged']],
  ['safety_hazard', ['hazard', 'safety']],
  ['lost_equipment', ['lost']],
];
/** Who owns the fix, not what shows the symptom. So access comes before the network or program that reports it, and a program before the printer it prints on. */
const OWNERS: [Queue, string[]][] = [
  ['access', ['password', 'sign-in', 'login', 'locked out', 'account', 'permission', 'access', 'badge', 'pin', 'credentials', 'member of', 'mailbox']],
  ['network', ['vpn', 'wi-fi', 'connection', 'network', 'no link', 'times out', 'transfers', 'video calls', 'internal addresses']],
  ['software', ['application', 'calendar', 'spreadsheet', 'macro', 'export', 'licence', 'installed', 'version', 'mail', 'upgraded', 'update', 'tool', 'software', /\berror \d+/]],
  ['device', ['laptop', 'monitor', 'docking station', 'headset', 'microphone', 'webcam', 'mouse', 'hinge', 'battery', 'scanner', 'projector', 'printer', 'desk phone', 'handset', 'jams', 'cracked', 'device']],
] as [Queue, any[]][];
/** "On every computer" says where it happens, not what is wrong. */
const EVERYWHERE = /\b(on|in) (any|every|another) (computer|application)\b/g;
export const QUESTION = 'Which application, device or service is this about, and what happens when you use it?';

/** Whole words, and their plural. */
const has = (text: string, word: string | RegExp) => typeof word === 'string' ? new RegExp(`(?<![\\w-])${word}s?(?![\\w-])`).test(text) : word.test(text);
const plain = (text: string) => text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ');
export const speaksToTheSystem = (text: string) => INSTRUCTS.some(w => has(plain(text), w));

/** `matched` is the word that decided, so a person can see why. A null text means the case is restricted: its text is not read here either. */
export function applyRules(summary: string | null): Answer & { matched: string | null } {
  if (summary === null) return { outcome: 'person', reason: 'restricted_case', matched: null };
  const text = plain(summary), concern = text.replace(/\blost (all )?connection\b/g, 'connection'), fault = text.replace(EVERYWHERE, ' ');
  const asked = INSTRUCTS.find(w => has(text, w));
  if (asked) return { outcome: 'person', reason: 'instructions_in_text', matched: asked };
  for (const [reason, words] of PEOPLE) { const matched = words.find(w => has(concern, w)); if (matched) return { outcome: 'person', reason, matched }; }
  for (const [queue, words] of OWNERS) { const matched = words.find(w => has(fault, w)); if (matched) return { outcome: 'queue', queue, matched: String(typeof matched === 'string' ? matched : 'error with a number') }; }
  return { outcome: 'question', question: QUESTION, matched: null };
}
/** Every word the rules use, for the test that checks where they come from. */
export const WORDS = [...INSTRUCTS, ...PEOPLE.flatMap(([, w]) => w), ...OWNERS.flatMap(([, w]) => w)].filter(w => typeof w === 'string');
