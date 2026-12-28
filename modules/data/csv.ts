// A small CSV reader. Text whose quoting is broken is refused, never guessed at.
export type CsvRow = { row: number; fields: string[] };
export class CsvError extends Error {}

/** Handles quoted commas, quotes and line breaks, CRLF, LF or CR endings, and a byte order mark. Blank lines are counted but not returned, so row numbers match a spreadsheet: the header is row 1. */
export function parseCsv(text: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let row = 1, field = '', fields: string[] = [], state: 'plain' | 'quoted' | 'closed' = 'plain', wasQuoted = false;
  const endRow = () => {
    fields.push(field);
    if (fields.length > 1 || field || wasQuoted) rows.push({ row, fields });
    row++; field = ''; fields = []; state = 'plain'; wasQuoted = false;
  };
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i < text.length; i++) {
    const ch = text[i]!;
    if (state === 'quoted') { if (ch === '"') state = 'closed'; else field += ch; }
    else if (ch === '"' && state === 'closed') { field += ch; state = 'quoted'; }
    else if (ch === ',') { fields.push(field); field = ''; state = 'plain'; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else if (state === 'closed') throw new CsvError(`Row ${row} has text after a closing quote.`);
    else if (ch === '"') {
      if (field) throw new CsvError(`Row ${row} has a quote inside an unquoted value.`);
      state = 'quoted'; wasQuoted = true;
    } else field += ch;
  }
  if (state === 'quoted') throw new CsvError(`Row ${row} has a quote that is never closed.`);
  if (field || fields.length || wasQuoted) endRow();
  return rows;
}
