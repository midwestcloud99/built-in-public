// The value calculation. Whole numbers only (BigInt), so nothing is lost before the last step. No imports: the page uses it too.
// Hours are never turned into money, and the comparison time is what the case claims for one eligible case, checked against the records elsewhere.

/** `eligiblePercent` and `operatingHours` have at most 2 decimals, minutes at most 4. */
export type Inputs = { volume: number; eligiblePercent: number; minutesNow: number; minutesAfter: number; operatingHours: number };
export type Value = { grossHours: number; operatingHours: number; netHours: number; /** Of the exact result, before rounding. */ sign: -1 | 0 | 1 };

// One hour is this many units: percent and minutes are kept in ten-thousandths, and an hour has 60 minutes.
const HOUR = 10_000n * 10_000n * 60n;
const whole = (x: number, scale: number) => BigInt(Math.round(x * scale));
const floorDiv = (a: bigint, b: bigint) => a / b - (a % b !== 0n && a < 0n ? 1n : 0n);
/** Rounded to hundredths, halves upwards. So gross less operating hours is always exactly the net that is shown. */
const hours = (units: bigint) => Number(floorDiv(units * 200n + HOUR, HOUR * 2n)) / 100;
const signOf = (n: bigint) => n > 0n ? 1 : n < 0n ? -1 : 0;
const savedPerCase = (i: Pick<Inputs, 'eligiblePercent' | 'minutesNow' | 'minutesAfter'>) => whole(i.eligiblePercent, 100) * (whole(i.minutesNow, 1e4) - whole(i.minutesAfter, 1e4));
const operating = (h: number) => whole(h, 100) * HOUR / 100n;
const result = (gross: bigint, run: bigint): Value => ({ grossHours: hours(gross), operatingHours: hours(run), netHours: hours(gross - run), sign: signOf(gross - run) });

export const calculate = (i: Inputs): Value => result(whole(i.volume, 1) * savedPerCase(i), operating(i.operatingHours));
/** From minutes that were really recorded: before, by the records, and after, by whoever timed them. */
export const observedValue = (minutesBefore: number, minutesAfter: number, operatingHours: number): Value =>
  result((whole(minutesBefore, 1e4) - whole(minutesAfter, 1e4)) * (HOUR / 600_000n), operating(operatingHours));
/** The smallest monthly volume with a net gain, or null if no volume has one. */
export function breakEven(i: Inputs): number | null {
  const saved = savedPerCase(i);
  return saved > 0n ? Number(operating(i.operatingHours) / saved + 1n) : null;
}
/** True if eligible cases would take more time than all recorded cases together. */
export const exceedsRecords = (i: Pick<Inputs, 'eligiblePercent' | 'minutesNow'>, minutes: number, cases: number) =>
  whole(i.eligiblePercent, 100) * whole(i.minutesNow, 1e4) * BigInt(cases) > whole(minutes, 1) * 100_000_000n;

const down = (x: number, factor: number, places: number) => Math.floor(Math.round(x * factor * 1e6) / 1e6 * places) / places;
/** One change at a time, each from the case as it was proposed, then the bad ones together. Costs get worse too, not only benefits. */
export function sensitivity(i: Inputs, recordedCases: number): { label: string; value: Value }[] {
  const half = Math.floor(i.volume / 2), fewer = down(i.eligiblePercent, 0.75, 100), slower = i.minutesAfter * 2, dearer = down(i.operatingHours, 1.5, 100);
  const rows: [string, Partial<Inputs>][] = [
    ['As proposed', {}], [`Only the ${recordedCases} cases on record in a month`, { volume: recordedCases }], ['Half the volume', { volume: half }], ['A quarter fewer cases are eligible', { eligiblePercent: fewer }],
    ['The remaining work takes twice as long', { minutesAfter: slower }], ['Running it takes half as much again', { operatingHours: dearer }],
    ['The last four together', { volume: half, eligiblePercent: fewer, minutesAfter: slower, operatingHours: dearer }],
  ];
  return rows.map(([label, change]) => ({ label, value: calculate({ ...i, ...change }) }));
}
