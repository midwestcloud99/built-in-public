# Data Platform

Status: **built.** It imports service cases from CSV files, quarantines bad rows, holds files whose columns changed, and reconciles the totals.

It also holds party records from several source systems in three layers, with record matching, described under "Parties and record matching".

**Every file is loaded by a person**, through the page or the API. No connector fetches anything from a source system, and nothing loads by the clock.

| Who | Can |
|---|---|
| Operator | Import files of cases and of parties, propose a column mapping |
| Reviewer | Approve a mapping someone else proposed. Say whether two party rows are the same, unless they imported either row |
| Everyone in the organization, including admin, sponsor and auditor | See files, row outcomes, cases and totals |

## How it behaves

- **Every row gets one outcome**: accepted, duplicate, or quarantined with a reason.
- **A file with other columns is held.** Nothing loads until an operator proposes which column fills each field and a different person approves it. Approval loads every file waiting with those columns. Later files with the same columns use the approved mapping.
- **A new proposal replaces the open one.** Approval applies only to the exact proposal and the exact files that were shown. If another file started waiting meanwhile, nothing is approved.
- **A file needs a header**: at least 8 columns, 4 of them with the expected names. Otherwise the first row may be someone's data, so the file is refused whole and none of its text is kept.
- **A file that cannot be read reliably is refused whole**, for example when a quote is never closed. Nothing is saved.
- **Limits**: about 15 KB a file (the server's 16,384-byte request limit), 1,000 rows, 40 columns, and 20 files waiting for one mapping.

## A later file never changes a saved case

If a row has the reference of a saved case but different values, it is quarantined as `changed_existing_case` and the saved case stays. The export has no "last changed" time, so nothing shows which version is newer, and loading an old file last would undo a correction. Accepting such a change is not built.

**The one exception hides text.** If a row says a case is `restricted`, or gives a label that is neither `internal` nor `restricted`, the saved case becomes restricted and its text is no longer shown. This applies to:

- a later file, the same file, and a held file once its mapping is approved
- rows saved before this rule existed (migration 018), if their recorded outcome or the kept file shows it (migration 029)
- a row that is quarantined, even for another reason, as long as it belongs to this organization and has a valid reference
- a case that does not exist yet: the reference is remembered in `case_restriction`, and a later row that calls the case internal creates it with its text hidden
- a row with too many or too few values, if it is clear which case it is about (see below), whatever its label seems to be
- a seeded `CASE-` record

**A row with the wrong number of values** usually has a comma in a text without quotes, such as `restricted,Fraud, by a manager`. Its label then proves nothing, because values after the comma have moved. Its case is found by counting columns, with one look per row (`unevenReference` in `rules.ts`). Free text is the summary and every column that fills no field.

1. If the reference and the organization both come before all free text, columns are counted from the left. The standard format is like this.
2. If both come after all free text, columns are counted from the right, but only if there are too many values. With too few, the missing value may be the reference itself.
3. Every field before the first free text and after the last one has to look right: the reference valid, the organization this one, times and counts in their form, and the label `internal` or `restricted`.

If all of that holds, the case is hidden, whatever the label says. The page names the case and asks a person to check it. Everyone who can see the file can also see the references of this organization's cases.

**Otherwise the row hides nothing** and gets the reason `unclear_row`. The page names these rows and asks for a corrected file. They include every uneven row that:

- belongs to a file with free text both before and after these two columns, or between them, for example a file whose first column is a note
- also has a bad date or count, or an unknown label
- is cut short before the label
- names another organization, which the page does not say

A row like that is quarantined as usual, and nothing else in the case changes. If a row that calls the case internal is loaded all the same, the file's result says which row of which file hides the text. A `case.restricted` event names the cases and the import. Nothing makes a case internal again, so a mistaken `restricted` stays, and loading the original file again then quarantines that row as a change.

An import cannot take over a seeded `CASE-` record either. A restricted row hides its text and changes nothing else, and the totals still count only cases from files.

## Parties and record matching

Parties are customers, suppliers or members as several systems hold them (`parties.ts`, `matching.ts`, migrations 041 and 042). A file names its source system, and needs a header with at least `external_id` and `name`. `email`, `phone`, `postcode` and `classification` are read too. Without a `classification` column every row counts as internal. A file can have 1,000 rows and 40 columns.

| Layer | Holds |
|---|---|
| Bronze | Every row exactly as it arrived, with one outcome: accepted, duplicate, or quarantined with a reason. The file's text and hash are kept |
| Silver | The cleaned row, which points to its bronze row |
| Gold | One record for each party. Every silver row points to its record, so a record can be followed back to its rows and files |

- **Cleaning is the same every time.** A name is compared without accents, capitals, punctuation and legal forms such as "Ltd" or "GmbH". An email is in small letters, a phone number is digits only, and a postcode is letters and digits in capitals.
- **A row sent twice** by the same system with the same values is a duplicate. With the same `external_id` and other values it is quarantined as `conflicting_record`, and the saved row stays. Changing a saved party is not built.
- **The same email or the same phone number means the same party.** Phone numbers are compared by their last ten digits.
- **Otherwise there is a score from 0 to 1**: the likeness of the two names counts 0.8 and the postcode 0.2. The likeness is the share of three-letter groups the names have in common. An unknown postcode counts as half.
- **At 0.92 or more the rows become one record** without a person. **From 0.7 up to 0.92 a person decides.** Below 0.7 they stay apart. One row raises at most three questions.
- **The person who decides is a reviewer who imported neither row.** Accepting merges the two records. A rejection is remembered: the pair is not asked again, and no later row merges those two records by itself.
- **Every merge says why**: the rule, the score, and who accepted it if a person did.
- **A label only goes up.** What any row calls restricted stays restricted, in silver and in gold, also when that row cannot be used. A restricted row, and every row of a restricted record, shows its place, its source and its label, and no text.
- **Text of a restricted row is used to match it**, in the API's process, and goes nowhere else: not into an answer, an event or an access decision. The reasons shown for a pair are numbers and yes or no.
- **Rows are added and never removed.** The worker's database account cannot write to any party table. Since migration 044 it may read the cleaned rows and count the others, for the record matcher and the weekly brief of the Agents module. No task writes parties.

The matching is plain code with fixed numbers. No model takes part, and every answer can be worked out again. The page can also show, for a pair that waits for a person, what the record matcher of the Agents module recommends. That agent decides nothing. The two limits, 0.92 and 0.7, and the weights were chosen by hand. **Nothing has measured how often they are right**: there is no labelled set of pairs.

## Tracing a row

`import_row` holds the file, row number, outcome and case. `import_batch` holds the text exactly as received, its SHA-256 hash (checked by the database) and the mapping used. A bad row's reference is shown only if it is a valid one on this organization's internal row, or if the row has the wrong number of values and hid that case. Mapping version 1 is the standard format in `fields.ts`. Rows are counted as a spreadsheet does, with the header as row 1.

## For other modules

Use `readCases(tx)` or `readCase(tx, id)` from `cases.ts`, typed by `Case` in `contract.ts`, or `GET /api/v1/modules/data/cases`. It works in the API and the worker, and the caller checks permission.

- It holds no expected answers. Only the tests and the evaluation of the Agents module (`modules/agents/evaluation/`) read `case-labels.csv`. The running platform never does.
- `summary` is `null` for a restricted case. Reading that text needs a permission that does not exist yet.
- Imported cases have the category `unsorted`, because the export does not say which team they belong to. The foundation's "Start run" summary counts them under that name.

## Changes to shared files

Four actions: `data.read`, `data.import`, `mapping.propose`, `mapping.approve`. Only `mapping.approve` depends on the record; an unknown author, status or ID refuses, and no policy setting allows self-approval.

Migration 007 gives each organization that has a readable policy a new version with these actions, as migration 006 did. Older versions are kept. An unreadable or missing policy is left alone, so those organizations stay refused. The seed adds the name each organization uses in its exports; without one, imports are refused.

Migration 012 adds the function that hides a case's text. Migration 032 adds `case_restriction`, fills it from the files loaded before, and hides cases that were loaded in between. Migrations 033 and 035 do the same for rows with the wrong number of values, and 035 removes the function that 033 added.

## Tests

`rules.test.ts` covers the CSV reader and row rules. `data.test.ts` uses the real API on a private database and compares with `docs/scenario/fixtures/expected.json`. `matching.test.ts` covers cleaning, the rules and the score, a pair that waits for a person, who may decide, that every row is accounted for, a restricted row whose text is in no answer, event or decision, another organization, and what the worker's account may not do.

## Not built, and known gaps

- An upgrade from before migration 012 looks for restricted rows line by line in the kept files (migration 022). It can hide a case that a restricted line only mentions, but no longer misses one: migration 029 then reads the same files as CSV, by the rule for new files, and hides nothing else. Events and saved replies from then may still hold the first row of a file without a header.
- A connector to any source system. The "source" of a party file is the name the person gives with it.
- Taking a merge apart, correcting a party, and lowering a party's label. A wrong merge stays.
- A measure of the matching. The score cannot tell two different parties with nearly the same name at one postcode from one party written twice.
- Each party import reads every cleaned row of the organization to compare with, so it gets slower as the rows grow.
- An HTTP API source. The stage for network calls exists (ADR 0004); the source is not built.
- JSON files, scheduled imports, and larger files.
- Accepting a changed case, and correcting a quarantined row in place. Correct the file and import it again.
- A file whose columns were nearly all renamed is refused, not held.
- A row with the wrong number of values can still name the wrong case, always one of this organization. If the reference stands directly after a text, a comma inside `NL-0471` reads as `L-0471`. If it stands directly before one, `NL-0,471` reads as `NL-0`, and where the reference is missing, a text that looks like one is taken for it. In that order, 989 of 20,000 generated rows with one split value named a wrong case. If the organization stands next to the text, a text that is exactly this organization's code can pass for it. The hidden case is then still one of this organization, but the reference shown to the people who uploaded the file can come from another organization's row. The standard column order showed none of this for a single fault.
- An upgrade from before migration 033 first runs its older rule, which guesses more. What that rule hid stays hidden, and migration 035 names it, or says "its case" if no case has that reference. The upgrade can therefore hide more than importing the same files today. It can also give another row as the reason a case is hidden, if several rows say so. For 80 files with 64,000 uneven rows, most with 40 columns, migration 033 took 73 seconds and 035 took 10, in one trial on a laptop.
- Approving a mapping loads up to 20 waiting files in one transaction, which has 20 seconds. The slowest full set found so far took 6.4 seconds in one trial on a busy laptop: 20 files of valid-looking rows that restrict about 13,000 different references. A full set of uneven rows took 1.2 seconds. The time a request waits for another import of the organization counts too, but then it can be tried again.
- If a missing line break joins two rows, only the case of the first is hidden. The second is not named anywhere.
- A row with only a comma too many at its end hides its case too, even if it calls the case internal.
- Nobody can lift a restriction, not even an admin or a reviewer. A row with a wrong label, or one that was refused for another mistake, hides its case for good.
- Rejecting a proposal, withdrawing an approved mapping, or discarding a held file. A wrong mapping stays in use for its columns.
- Imports are not linked to an initiative or a run.
- Uploaded text, including restricted summaries, is kept in the database with no deletion rule. No route returns it.
- The page lists held files only from the page of files being shown.

- No check with a screen reader.
