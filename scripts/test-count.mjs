// A reporter for Node's test runner. One line for each test that really ran: the file it is in. A test that is skipped or still to do did not run, and Node's entry for a whole file is not a test.
// Plain JavaScript, because Node loads a reporter before it can read TypeScript.
import { resolve } from 'node:path';
export default async function* count(events) {
  for await (const { type, data: d } of events) if ((type === 'test:pass' || type === 'test:fail') && d.file && d.details?.type !== 'suite' && !d.skip && !d.todo && resolve(d.name) !== d.file) yield `${d.file}\n`;
}
