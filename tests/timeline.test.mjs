// Unit tests for the timeline's bars.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../js/model.js";
import * as T from "../js/timeline.js";

const TODAY = { year: 2026, month: 1, day: 1 };
const lives = (people, relationships = []) => {
  const { family } = M.normalize({ people, relationships });
  const { lives, undated } = T.timeline(family, family.people.keys(), TODAY);
  return { by: Object.fromEntries(lives.map((l) => [l.id, l])), order: lives.map((l) => l.id), undated };
};
const bar = (l) => [l.born, l.known, l.end, l.status];

test("timeline: exact dates are certain to the end", () => {
  const { by } = lives({ A: { born: "1900", died: "1980" }, B: { born: "1950" }, C: { born: "c. 1900", died: "c. 1980" } });
  assert.deepEqual(bar(by.A), [1900, 1980, 1980, "died"]);
  assert.deepEqual(bar(by.B), [1950, 2026, 2026, "living"]);
  assert.deepEqual([by.A.bornApprox, by.A.diedApprox, by.C.bornApprox, by.C.diedApprox], [false, false, true, true]);
});

test("timeline: with no death date, certain until last heard of, then a guess", () => {
  const { by } = lives({ A: { born: "1700" }, K: { born: "1730" }, L: { born: "1700" }, M: { born: "1700" }, N: { born: "1790" } }, [
    { partners: ["A"], children: ["K"] },
    { partners: ["L"], married: "1720" },
    { partners: ["M"], children: ["N"] },
  ]);
  assert.deepEqual(bar(by.A), [1700, 1730, 1775, "unknown"]);
  assert.deepEqual(bar(by.L), [1700, 1720, 1775, "unknown"]);
  assert.deepEqual(bar(by.M), [1700, 1790, 1790, "unknown"]);
});

test("timeline: 'before' and 'after' are limits, not dates", () => {
  const { by } = lives({ A: { born: "1810", died: "before 1930" }, B: { born: "1820", died: "after 1890" }, C: { born: "1800", died: "before 1820" }, D: { born: "1800", died: "unknown" } });
  assert.deepEqual(bar(by.A), [1810, 1810, 1885, "unknown"]);
  assert.deepEqual(bar(by.B), [1820, 1890, 1895, "unknown"]);
  assert.deepEqual(bar(by.C), [1800, 1800, 1820, "unknown"]);
  assert.deepEqual(bar(by.D), [1800, 1800, 1875, "unknown"]);
});

test("timeline: a bar never runs backwards", () => {
  const { by } = lives({ A: { born: "1850-11", died: "1850" }, B: { born: "2027" } });
  for (const l of Object.values(by)) assert.ok(l.born <= l.known && l.known <= l.end, l.id);
});

test("timeline: oldest first; no birth year is listed apart", () => {
  const { order, undated } = lives({ A: { born: "1950" }, B: { born: "1900" }, C: {}, D: { born: "????-12-04" }, E: { died: "1950" } });
  assert.deepEqual(order, ["B", "A"]);
  assert.deepEqual(undated, ["C", "D", "E"]);
});

test("overlap and ticks", () => {
  const { by } = lives({ A: { born: "1800", died: "1850" }, B: { born: "1840", died: "1900" }, C: { born: "1890", died: "1950" } });
  assert.equal(T.overlap(by.A, by.B), true);
  assert.equal(T.overlap(by.A, by.C), false);
  assert.deepEqual(T.ticks(1595, 2026, 10), [1600, 1650, 1700, 1750, 1800, 1850, 1900, 1950, 2000]);
});
