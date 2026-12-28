// Dates: which formats are understood, and which birthdays and anniversaries
// are coming up. Everything that's a judgement call is in the two sections
// below (assumptions and formats); the code after them only applies it.
// No DOM dependencies.

// ---------------------------------------------------------------------------
// Assumptions

/**
 * Someone with no `died` is presumed living until they'd be older than this.
 * Any `died` value, even "unknown", means they aren't.
 */
export const MAX_LIVING_AGE = 105;

/** Whether someone with neither a birth year nor a `died` is presumed living. */
export const LIVING_IF_BIRTH_YEAR_UNKNOWN = true;

/** Longest a marriage is presumed to last; catches old couples with no birth years. */
export const MAX_MARRIAGE_YEARS = 80;

/** When 29 February is marked in a year that doesn't have one. */
export const LEAP_DAY_FALLBACK = { month: 3, day: 1 };

// Also assumed: only current partnerships (no `current: false`) with two or
// more partners, all presumed living, have an anniversary. See `anniversaryOf`.

// ---------------------------------------------------------------------------
// Formats

const ABOUT = String.raw`(?:c\.|ca\.?|circa|about|abt\.?)\s*`;
const YEAR = String.raw`(?<year>\d{4})`;
const NO_YEAR = String.raw`\?{4}`;
const MONTH = String.raw`(?<month>\d{2})`;
const DAY = String.raw`(?<day>\d{2})`;
const whole = (...parts) => new RegExp(`^${parts.join("")}$`, "i");

/**
 * Every date format the viewer understands. To support another, add a line:
 * `pattern` must match the whole value and name the parts it finds `year`,
 * `month` and `day` (leave out any that aren't known); `approx` marks the year
 * as uncertain. `example` is shown to people and checked by the tests.
 *
 * A date with a day is listed on that day, one with only a month under that
 * month, and one with only a year can't be listed (but does give an age).
 * Anything else is kept and shown exactly as written.
 */
export const DATE_FORMATS = [
  { example: "1910-06-15", pattern: whole(YEAR, "-", MONTH, "-", DAY) },
  { example: "????-06-15", pattern: whole(NO_YEAR, "-", MONTH, "-", DAY) },
  { example: "c. 1910-06-15", pattern: whole(ABOUT, YEAR, "-", MONTH, "-", DAY), approx: true }, // day known, year a guess

  { example: "1910-06", pattern: whole(YEAR, "-", MONTH) },
  { example: "????-12", pattern: whole(NO_YEAR, "-", MONTH) },
  { example: "c. 1910-06", pattern: whole(ABOUT, YEAR, "-", MONTH), approx: true },

  { example: "1910", pattern: whole(YEAR) },
  { example: "c. 1910", pattern: whole(ABOUT, YEAR), approx: true },
  { example: "1910?", pattern: whole(YEAR, String.raw`\?`), approx: true },
  { example: "1910/1911", pattern: whole(YEAR, String.raw`\/(?:\d{4}|\d{2})`), approx: true },
  { example: "before 1910", pattern: whole(String.raw`(?:before|bef\.?)\s*`, YEAR), approx: true },
  { example: "after 1910", pattern: whole(String.raw`(?:after|aft\.?)\s*`, YEAR), approx: true },
];

/** Shown in empty date fields. */
export const DATE_HINT = "YYYY-MM-DD, YYYY, c. 1850…";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// ---------------------------------------------------------------------------
// Reading and showing dates

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** Days in a month; February has 29 when the year isn't known. */
const daysIn = (month, year) => (month === 2 ? (year == null || isLeap(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31);

/**
 * @typedef {{ year: number|null, month: number|null, day: number|null, approx: boolean }} ParsedDate
 * @returns {ParsedDate|null} null if it's empty, in no known format, or not a real date (e.g. month 13)
 */
export function parseDate(v) {
  const s = String(v ?? "").trim();
  for (const { pattern, approx = false } of DATE_FORMATS) {
    const g = pattern.exec(s)?.groups;
    if (!g) continue;
    const num = (x) => (x === undefined ? null : Number(x));
    const d = { year: num(g.year), month: num(g.month), day: num(g.day), approx };
    if (d.month !== null && (d.month < 1 || d.month > 12)) return null;
    // An approximate year can't rule out 29 February
    if (d.day !== null && (d.day < 1 || d.day > daysIn(d.month, approx ? null : d.year))) return null;
    return d;
  }
  return null;
}

/** "1910-06-15" → "15 Jun 1910", "????-06-15" → "15 Jun", "c. 1910-06" → "Jun, c. 1910"; anything without a month as written. */
export function formatDate(v) {
  const d = parseDate(v);
  if (!d?.month) return String(v ?? "");
  const dayMonth = [d.day, MONTHS[d.month - 1]].filter(Boolean).join(" ");
  if (d.year === null) return dayMonth;
  return d.approx ? `${dayMonth}, c. ${d.year}` : `${dayMonth} ${d.year}`;
}

// ---------------------------------------------------------------------------
// Upcoming dates

/** A JS Date's local calendar day. */
export const calendarDay = (date) => ({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });

export function presumedLiving(person, today) {
  if (person.died != null && person.died !== "") return false;
  const year = parseDate(person.born)?.year ?? null;
  return year === null ? LIVING_IF_BIRTH_YEAR_UNKNOWN : today.year - year <= MAX_LIVING_AGE;
}

/** Next time a month and day (or just a month) comes round, today included. */
function nextOccurrence({ month, day }, today) {
  const inYear = (year) => (day !== null && day > daysIn(month, year) ? { year, ...LEAP_DAY_FALLBACK } : { year, month, day });
  const thisYear = inYear(today.year);
  const passed = thisYear.month < today.month || (thisYear.month === today.month && thisYear.day !== null && thisYear.day < today.day);
  return passed ? inYear(today.year + 1) : thisYear;
}

/** The people and date of a relationship's anniversary, or null if it doesn't have one to mark. */
function anniversaryOf(f, r, today) {
  if (!r.extra.married || r.current === false || r.partners.length < 2) return null;
  if (!r.partners.every((id) => presumedLiving(f.people.get(id) ?? {}, today))) return null;
  const year = parseDate(r.extra.married)?.year ?? null;
  if (year !== null && today.year - year > MAX_MARRIAGE_YEARS) return null;
  return { kind: "anniversary", ids: r.partners, value: r.extra.married };
}

/**
 * Birthdays and anniversaries over the coming year, soonest first; ones with
 * no known day come at the end of their month.
 *
 * @param f the family
 * @param {{year: number, month: number, day: number}} today
 * @param {(ids: string[]) => boolean} [include] whose dates to list
 * @returns {{
 *   events: { kind: "birthday"|"anniversary", ids: string[], on: {year, month, day}, years: number|null, approx: boolean }[],
 *   incomplete: { kind: "birthday"|"anniversary", ids: string[], value: string }[],
 *   undated: string[],
 * }} `years` is the age or number of years married then. `incomplete` have a
 * date with no month, or in no known format; `undated` are people with
 * neither a birth nor a death date.
 */
export function upcomingDates(f, today, include = () => true) {
  const dated = [], undated = [];
  for (const [id, p] of f.people) {
    if (!presumedLiving(p, today) || !include([id])) continue;
    if (p.born == null || p.born === "") undated.push(id);
    else dated.push({ kind: "birthday", ids: [id], value: p.born });
  }
  for (const r of f.relationships) {
    const a = anniversaryOf(f, r, today);
    if (a && include(a.ids)) dated.push(a);
  }

  const events = [], incomplete = [];
  for (const { kind, ids, value } of dated) {
    const d = parseDate(value);
    if (!d?.month) { incomplete.push({ kind, ids, value: String(value) }); continue; }
    const on = nextOccurrence(d, today);
    const years = d.year === null ? null : on.year - d.year;
    if (years !== null && years < 0) continue; // hasn't happened yet
    events.push({ kind, ids, on, years, approx: d.approx });
  }
  const order = ({ on }) => on.year * 10000 + on.month * 100 + (on.day ?? 99);
  events.sort((a, b) => order(a) - order(b));
  return { events, incomplete, undated };
}
