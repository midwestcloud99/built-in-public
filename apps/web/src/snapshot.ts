// The public copy of the portal: built with VITE_SNAPSHOT=1 (scripts/snapshot.ts), it asks no server anything. Every answer comes from a file that was recorded from a running platform,
// and whatever would change something is refused here, in words. This file is not part of a normal build.
import { RequestError } from './api.ts';

/** `file`: where the answers recorded for this person are. Only the people the portal opens its pages as have one. */
type Person = { email: string; name: string; role: string; organization: string; file?: string };
/** Path and query, as the portal asked, to the status and the answer that were recorded. */
type Recorded = Record<string, [status: number, body: unknown]>;
export const READ_ONLY = 'This public copy is read-only, so nothing was changed. It shows what a running platform with synthetic data answered when the copy was made.';
const MISSING = 'This public copy does not hold that record. It keeps what each page showed when the copy was made, and looks nothing up.';
const KEY = 'platform.snapshot.person', refuse = (status: number, reason: string, message: string) => new RequestError(status, { code: reason, reason, message, correlationId: '' });

const files = new Map<string, Promise<unknown>>();
const read = <T>(name: string) => { if (!files.has(name)) files.set(name, fetch(`/snapshot/${name}.json`).then(r => r.ok ? r.json() : Promise.reject(Error(String(r.status))))); return files.get(name) as Promise<T>; };
/** The person the portal entered as. Kept for this tab only, as a session would be. */
let who = (() => { try { return sessionStorage.getItem(KEY); } catch { return null; } })();

/** If the page that asked shows the refusal itself, that is enough. If it does not, it is said here, so that no button seems to have worked. */
function say() {
  setTimeout(() => {
    if ([...document.querySelectorAll('.problem')].some(e => e.textContent?.includes(READ_ONLY))) return;
    const note = document.createElement('div'); note.className = 'problem read-only-note'; note.setAttribute('role', 'alert'); note.append(Object.assign(document.createElement('p'), { textContent: READ_ONLY }));
    document.querySelector('.read-only-note')?.remove(); (document.getElementById('main') ?? document.body).prepend(note); note.scrollIntoView({ block: 'nearest' });
    setTimeout(() => note.remove(), 12_000);
  }, 400);
}

export async function answer<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const people = await read<{ items: Person[] }>('people').catch(() => { throw refuse(0, 'offline', 'This copy could not load its recorded data. Check the connection, then load the page again.'); });
  // Entering as a person is how the portal chooses whose page it shows. Here it only chooses which recorded answers are read.
  if (method === 'POST' && path === '/open/session') {
    const email = (body as { email?: string } | undefined)?.email, person = people.items.find(p => p.email === email); if (!person) throw refuse(404, 'not_found', MISSING);
    // A button that acts as someone else of the company, such as its reviewer, does so to change something.
    if (!person.file) { say(); throw refuse(405, 'read_only', READ_ONLY); }
    who = email!; try { sessionStorage.setItem(KEY, who); } catch { /* Private mode: it lasts until the page is left. */ }
    return { ok: true } as T;
  }
  if (method !== 'GET') { say(); throw refuse(405, 'read_only', READ_ONLY); }
  if (path === '/open/people') return { items: people.items.map(({ file: _, ...p }) => p) } as T;
  const person = people.items.find(p => p.email === who);
  if (!person?.file) throw refuse(401, 'sign_in_required', 'Nobody is signed in.'); // The portal then enters as the person whose page this is.
  const recorded = await read<Recorded>(person.file).catch(() => { throw refuse(0, 'offline', 'This copy could not load its recorded data. Check the connection, then load the page again.'); });
  const hit = recorded[path]; if (!hit) { console.warn(`Not in this copy: ${person.file} ${path}`); throw refuse(404, 'not_in_copy', MISSING); }
  const [status, data] = hit;
  if (status >= 400) throw new RequestError(status, (data as { error: RequestError['detail'] }).error);
  return structuredClone(data) as T;
}
