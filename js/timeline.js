// Timeline: what's known about when each person lived, for drawing their life
// as a bar. The assumptions are up top; the code after them only applies them.
// No DOM dependencies.

import { parseDate, presumedLiving } from "./dates.js";

// ---------------------------------------------------------------------------
// Assumptions

/** With no usable death date, how long a life is guessed to have been. */
export const GUESSED_LIFESPAN = 75;

/** Years someone who died "after" a year is guessed to have lived past it, at least. */
export const GUESSED_YEARS_AFTER = 5;

// Also assumed: someone was alive when they married and when their children were
// born. Up to there their bar is certain; from there to a guessed death it isn't.

const BEFORE = /^\s*bef/i, AFTER = /^\s*aft/i;

/** A date as a point in time: 1850-07 → 1850.5. Only the year → the start of that year. */
const at = (d) => d.year + (d.month ? (d.month - 1) / 12 : 0) + (d.day ? (d.day - 1) / 365 : 0);

/**
 * @typedef {{
 *   id: string,
 *   born: number, bornApprox: boolean,
 *   known: number,   the bar is certain from `born` to here
 *   end: number,     and a guess from there to here (the same if nothing's guessed)
 *   status: "died"|"living"|"unknown",  "died" only if there's a year to mark
 *   diedApprox: boolean,
 *   marriages: { at: number, rel: number }[],
 * }} Life
 *
 * @param f the family
 * @param {Iterable<string>} ids who to include
 * @param {{year: number, month: number, day: number}} today
 * @returns {{ lives: Life[], undated: string[] }} oldest first; `undated` have no known birth year
 */
export function timeline(f, ids, today) {
  const now = at(today);
  const include = new Set(ids);
  const marriages = new Map(), lastSeen = new Map();
  const seen = (id, t) => lastSeen.set(id, Math.max(lastSeen.get(id) ?? -Infinity, t));
  f.relationships.forEach((r, rel) => {
    const m = parseDate(r.extra.married);
    const births = r.children.map((c) => parseDate(f.people.get(c)?.born)).filter((d) => d?.year != null).map(at);
    for (const id of r.partners) {
      if (m?.year != null) {
        if (!marriages.has(id)) marriages.set(id, []);
        marriages.get(id).push({ at: at(m), rel });
        seen(id, at(m));
      }
      for (const t of births) seen(id, t);
    }
  });

  const lives = [], undated = [];
  for (const id of include) {
    const p = f.people.get(id);
    if (!p) continue;
    const b = parseDate(p.born);
    if (b?.year == null) { undated.push(id); continue; }
    const born = at(b);
    const life = { id, born, bornApprox: b.approx, diedApprox: false, marriages: marriages.get(id) ?? [] };
    const d = parseDate(p.died);
    const seenUntil = Math.min(now, Math.max(born, lastSeen.get(id) ?? born));
    const guess = Math.min(now, Math.max(born + GUESSED_LIFESPAN, seenUntil));
    if (d?.year != null && BEFORE.test(p.died)) {
      const end = Math.max(born, Math.min(at(d), guess));
      Object.assign(life, { status: "unknown", known: Math.min(seenUntil, end), end });
    } else if (d?.year != null && AFTER.test(p.died)) {
      const known = Math.max(born, at(d));
      Object.assign(life, { status: "unknown", known, end: Math.max(known, Math.min(now, Math.max(guess, known + GUESSED_YEARS_AFTER))) });
    } else if (d?.year != null) {
      const end = Math.max(born, at(d)); // "1850" for someone born Nov 1850
      Object.assign(life, { status: "died", known: end, end, diedApprox: d.approx });
    } else if (presumedLiving(p, today)) {
      const end = Math.max(born, now);
      Object.assign(life, { status: "living", known: end, end });
    } else {
      Object.assign(life, { status: "unknown", known: seenUntil, end: guess });
    }
    lives.push(life);
  }
  lives.sort((a, b) => a.born - b.born);
  return { lives, undated };
}

/** Whether two lives overlapped, as far as is known or guessed. */
export const overlap = (a, b) => a.born <= b.end && b.born <= a.end;

/** Years to label along the axis: round ones, at most about `max` of them. */
export function ticks(from, to, max) {
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => (to - from) / s <= max) ?? 1000;
  const out = [];
  for (let y = Math.ceil(from / step) * step; y <= to; y += step) out.push(y);
  return out;
}
