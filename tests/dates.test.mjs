// Unit tests for reading dates and listing upcoming ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../js/model.js";
import * as D from "../js/dates.js";

const TODAY = { year: 2026, month: 12, day: 27 };
const family = (people, relationships = []) => M.normalize({ people, relationships }).family;
const list = (f, today = TODAY) => D.upcomingDates(f, today).events.map((e) => [e.ids.join("+"), e.on.year, e.on.month, e.on.day, e.years]);

test("DATE_FORMATS: each example is read by its own format and no other", () => {
  for (const { example, pattern } of D.DATE_FORMATS) {
    assert.deepEqual(D.DATE_FORMATS.filter((x) => x.pattern.test(example)).map((x) => x.pattern), [pattern], example);
    assert.ok(D.parseDate(example), example);
  }
});

test("parseDate: keeps what's known", () => {
  const parts = (v) => { const d = D.parseDate(v); return d && [d.year, d.month, d.day, d.approx]; };
  assert.deepEqual(parts("1910-06-15"), [1910, 6, 15, false]);
  assert.deepEqual(parts("????-06-15"), [null, 6, 15, false]);
  assert.deepEqual(parts("c. 1992-04-18"), [1992, 4, 18, true]);
  assert.deepEqual(parts("1978-10"), [1978, 10, null, false]);
  assert.deepEqual(parts("1893"), [1893, null, null, false]);
  assert.deepEqual(parts(1893), [1893, null, null, false]); // unquoted in YAML
  assert.deepEqual(parts("about 1831"), [1831, null, null, true]);
  assert.deepEqual(parts("1883/84"), [1883, null, null, true]);
  assert.deepEqual(parts("2000-02-29"), [2000, 2, 29, false]);
  assert.deepEqual(parts("????-02-29"), [null, 2, 29, false]);
});

test("parseDate: null for anything else, rather than a guess", () => {
  for (const v of [null, undefined, "", "unknown", "3/4/1990", "15 Jun 1910", "1910-13-15", "1910-00-15", "1910-04-31", "1900-02-29", "1910-06-15?"]) {
    assert.equal(D.parseDate(v), null, String(v));
  }
});

test("formatDate", () => {
  assert.equal(D.formatDate("1910-06-15"), "15 Jun 1910");
  assert.equal(D.formatDate("1832-08"), "Aug 1832");
  assert.equal(D.formatDate("????-01-09"), "9 Jan");
  assert.equal(D.formatDate("c. 1992-04-18"), "18 Apr, c. 1992");
  for (const v of ["1893", "c. 1831", "1883/1884", "before 1935", "15 Jun 1910", "1910-13-15"]) assert.equal(D.formatDate(v), v);
  assert.equal(D.formatDate(null), "");
});

test("presumedLiving: no death date, and not too old", () => {
  const living = (p) => D.presumedLiving(p, TODAY);
  assert.equal(living({ born: String(TODAY.year - D.MAX_LIVING_AGE) }), true);
  assert.equal(living({ born: String(TODAY.year - D.MAX_LIVING_AGE - 1) }), false);
  assert.equal(living({ born: "c. 1831" }), false);
  assert.equal(living({ born: "1990-01-01", died: "unknown" }), false);
  assert.equal(living({}), D.LIVING_IF_BIRTH_YEAR_UNKNOWN);
});

test("upcomingDates: soonest first, from today round to yesterday", () => {
  const f = family({
    Yesterday: { born: "1990-12-26" },
    Today: { born: "1961-12-27" },
    NewYear: { born: "1971-01-03" },
    NoYear: { born: "????-01-09" },
    Guess: { born: "c. 1992-04-18" },
    MonthOnly: { born: "1978-10" },
    LateOctober: { born: "1980-10-31" },
    ThisMonth: { born: "1980-12" },
    Dead: { born: "1950-01-01", died: "2001" },
    Old: { born: "1706-01-01" },
  });
  assert.deepEqual(list(f), [
    ["Today", 2026, 12, 27, 65],
    ["ThisMonth", 2026, 12, null, 46],
    ["NewYear", 2027, 1, 3, 56],
    ["NoYear", 2027, 1, 9, null],
    ["Guess", 2027, 4, 18, 35],
    ["LateOctober", 2027, 10, 31, 47],
    ["MonthOnly", 2027, 10, null, 49],
    ["Yesterday", 2027, 12, 26, 37],
  ]);
  assert.equal(D.upcomingDates(f, TODAY).events.find((e) => e.ids[0] === "Guess").approx, true);
});

test("upcomingDates: 29 February falls back when there isn't one", () => {
  const f = family({ Leap: { born: "2000-02-29" } });
  const { month, day } = D.LEAP_DAY_FALLBACK;
  assert.deepEqual(list(f, { year: 2027, month: 1, day: 1 }), [["Leap", 2027, month, day, 27]]);
  assert.deepEqual(list(f, { year: 2027, month, day }), [["Leap", 2027, month, day, 27]]);
  assert.deepEqual(list(f, { year: 2028, month: 1, day: 1 }), [["Leap", 2028, 2, 29, 28]]);
});

test("upcomingDates: anniversaries of current couples who are both living", () => {
  const f = family({ A: {}, B: {}, C: {}, D: { died: "2020" }, E: {}, F: {}, G: {}, H: {} }, [
    { partners: ["A", "B"], married: "2011-08-14" },
    { partners: ["A", "C"], married: "2001-06-01", current: false },
    { partners: ["C", "D"], married: "2002-06-01" },
    { partners: ["E", "F"], married: "1852-06-12" }, // no birth years, but long ago
    { partners: ["G"], married: "2003-06-01" },
    { partners: ["G", "H"], married: "2028-06-01" }, // hasn't happened yet
  ]);
  assert.deepEqual(list(f), [["A+B", 2027, 8, 14, 16]]);
});

test("upcomingDates: what can't be listed, and whose dates to include", () => {
  const f = family({ YearOnly: { born: "2025" }, Odd: { born: "3/4/1990" }, None: {}, Full: { born: "1990-01-01" }, OldYear: { born: "1851" } },
    [{ partners: ["Full", "None"], married: "2014" }]);
  const all = D.upcomingDates(f, TODAY);
  assert.deepEqual(all.incomplete.map((x) => [x.kind, x.ids.join("+"), x.value]),
    [["birthday", "YearOnly", "2025"], ["birthday", "Odd", "3/4/1990"], ["anniversary", "Full+None", "2014"]]);
  assert.deepEqual(all.undated, ["None"]);
  const some = D.upcomingDates(f, TODAY, (ids) => ids.includes("None"));
  assert.deepEqual([some.events.length, some.incomplete.length, some.undated.length], [0, 1, 1]);
});
