// Kinship naming: "B is A's first cousin once removed", etc.
//
// Blood relationships are found through minimal common ancestors: if A is
// `da` generations below the common ancestor and B is `db` generations below,
// the standard English term follows from (da, db). Relationships by
// partnership (in-laws, step-relations) are derived from blood relations of
// partners, and anything else falls back to a possessive chain along the
// shortest path ("A's parent's partner's child").
//
// Terms are gender-neutral: the YAML format has no gender field.

import { shortestPath, displayName } from "./model.js";

const ORD = ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const ordinal = (n) => ORD[n] ?? `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
const times = (n) => (n === 1 ? "once" : n === 2 ? "twice" : n === 3 ? "three times" : `${n} times`);
const numOrd = (n) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
const greats = (n) => (n <= 0 ? "" : n <= 3 ? "great-".repeat(n) : `${numOrd(n)} great-`);

/** Term for B where A is `da` and B is `db` generations below their common ancestor. */
export function bloodTerm(da, db, half = false) {
  const h = half ? "half-" : "";
  if (da === 0 && db === 0) return "self";
  if (da === 0) {
    // B is a descendant of A
    if (db === 1) return "child";
    return greats(db - 2) + "grandchild";
  }
  if (db === 0) {
    if (da === 1) return "parent";
    return greats(da - 2) + "grandparent";
  }
  if (da === 1 && db === 1) return h + "sibling";
  if (da === 1) return h + greats(db - 2) + "niece/nephew";
  if (db === 1) return h + greats(da - 2) + "aunt/uncle";
  const degree = Math.min(da, db) - 1;
  const removed = Math.abs(da - db);
  return `${h}${ordinal(degree)} cousin${removed ? ` ${times(removed)} removed` : ""}`;
}

/** Map ancestorId -> Set of generation depths (self at depth 0). Handles pedigree collapse. */
function ancestorDepths(idx, id, cache) {
  if (cache.has(id)) return cache.get(id);
  const out = new Map();
  const seen = new Set();
  const q = [[id, 0]];
  while (q.length) {
    const [cur, d] = q.shift();
    const key = cur + "\u0000" + d;
    if (seen.has(key) || d > 40) continue;
    seen.add(key);
    (out.get(cur) ?? out.set(cur, new Set()).get(cur)).add(d);
    for (const p of idx.parents(cur)) q.push([p, d + 1]);
  }
  cache.set(id, out);
  return out;
}

/** Relationship indexes linking ancestor `anc` to the child on the line down towards `desc`. */
function lineRels(idx, anc, desc, depth, cache) {
  const f = idx.family;
  const descAnc = ancestorDepths(idx, desc, cache);
  const out = new Set();
  f.relationships.forEach((r, ri) => {
    if (!r.partners.includes(anc)) return;
    for (const c of r.children) {
      if (descAnc.get(c)?.has(depth - 1)) out.add(ri);
    }
  });
  return out;
}

/**
 * All blood relationships of B to A.
 * @returns {{da:number, db:number, half:boolean, ancestors:string[], term:string}[]}
 */
export function bloodRelations(idx, a, b, cache = new Map()) {
  const A = ancestorDepths(idx, a, cache);
  const B = ancestorDepths(idx, b, cache);
  const common = [...A.keys()].filter((k) => B.has(k));
  // Minimal common ancestors: not an ancestor of another common ancestor.
  const minimal = common.filter((c) => !common.some((c2) => c2 !== c && ancestorDepths(idx, c2, cache).has(c)));

  const groups = new Map();
  for (const c of minimal) {
    const da = Math.min(...A.get(c));
    const db = Math.min(...B.get(c));
    const key = `${da},${db}`;
    (groups.get(key) ?? groups.set(key, { da, db, ancestors: [] }).get(key)).ancestors.push(c);
  }

  const out = [];
  for (const grp of groups.values()) {
    let half = false;
    if (grp.da > 0 && grp.db > 0 && grp.ancestors.length === 1) {
      // Half if the two lines descend from the ancestor through different relationships.
      const c = grp.ancestors[0];
      const ra = lineRels(idx, c, a, grp.da, cache);
      const rb = lineRels(idx, c, b, grp.db, cache);
      half = ![...ra].some((r) => rb.has(r));
    }
    out.push({ ...grp, half, term: bloodTerm(grp.da, grp.db, half) });
  }
  // Closest relationships first.
  out.sort((x, y) => x.da + x.db - (y.da + y.db));
  return out;
}

const STEP_WORD = {
  parent: () => "parent",
  child: () => "child",
  sibling: () => "sibling",
  partner: (current) => (current === false ? "former " : "") + "partner",
};

/** "parent's partner's child" style chain along a path, describing the last person relative to the first. */
export function pathPhrase(f, path) {
  const words = [];
  const steps = path.slice(1);
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], n = steps[i + 1];
    // "parent's child" (someone other than where we started) reads better as "sibling"
    if (s.kind === "parent" && n?.kind === "child") {
      words.push("sibling");
      i++;
      continue;
    }
    words.push(STEP_WORD[s.kind](s.current));
  }
  return words.join("’s ");
}

const IN_LAW = {
  sibling: "sibling-in-law",
  "half-sibling": "sibling-in-law",
  child: "child-in-law",
  parent: "parent-in-law",
};

/**
 * Describe B relative to A. `name` turns an identifier into the name to show.
 * @returns {{ terms: {term:string, detail?:string, kind:string}[], path: {id,kind}[]|null }}
 */
export function describe(idx, a, b, name = (id) => displayName(idx.family, id)) {
  const f = idx.family;
  const path = shortestPath(idx, a, b);
  if (a === b) return { terms: [{ term: "self", kind: "self" }], path };
  const cache = new Map();
  const terms = [];

  // Partners
  for (const p of idx.partners(a)) {
    if (p.id === b) terms.push({ term: (p.current ? "" : "former ") + "partner", kind: "partner" });
  }

  // Blood
  for (const r of bloodRelations(idx, a, b, cache)) {
    const via = r.ancestors.map(name).join(" & ");
    terms.push({
      term: r.term,
      kind: "blood",
      detail: r.da && r.db ? `common ancestor${r.ancestors.length > 1 ? "s" : ""}: ${via}` : null,
    });
  }

  if (!terms.some((t) => t.kind === "blood")) {
    // B is the partner of A's blood relative R
    for (const p of idx.partners(b)) {
      if (p.id === a) continue;
      for (const r of bloodRelations(idx, a, p.id, cache)) {
        if (r.da === 0 && r.db === 0) continue;
        const base = bloodTerm(r.da, r.db, r.half);
        let term;
        if (r.da === 1 && r.db === 0) {
          if (idx.parents(a).includes(b)) continue;
          term = "step-parent";
        } else if (IN_LAW[base] && r.db === 1 && r.da <= 1) term = IN_LAW[base];
        else term = `${base}’s ${p.current ? "" : "former "}partner`;
        terms.push({ term, kind: "affinal", detail: `via ${name(p.id)}` });
      }
    }
    // Step-sibling: B is a child of a partner of one of A's parents
    for (const par of idx.parents(a)) {
      for (const q of idx.partners(par)) {
        if (idx.parents(a).includes(q.id)) continue;
        if (idx.children(q.id).includes(b)) {
          terms.push({ term: "step-sibling", kind: "affinal", detail: `via ${name(par)} and ${name(q.id)}` });
        }
      }
    }
    // Co-sibling-in-law: B's partner and A's partner are siblings
    for (const q of idx.partners(a)) {
      const sibs = idx.siblings(q.id);
      for (const p of idx.partners(b)) {
        if (p.id !== q.id && sibs.has(p.id)) {
          terms.push({ term: "sibling-in-law", kind: "affinal", detail: `partner of ${name(q.id)}’s ${sibs.get(p.id) === "half" ? "half-" : ""}sibling ${name(p.id)}` });
        }
      }
    }
    // B is a blood relative of A's partner Q
    for (const q of idx.partners(a)) {
      if (q.id === b) continue;
      for (const r of bloodRelations(idx, q.id, b, cache)) {
        if (r.da === 0 && r.db === 0) continue;
        let term;
        if (r.da === 0 && r.db === 1) {
          if (idx.children(a).includes(b)) continue;
          term = "stepchild";
        } else if ((r.da === 1 && r.db === 0) || (r.da === 1 && r.db === 1)) term = IN_LAW[r.term] ?? `partner’s ${r.term}`;
        else term = `${q.current ? "" : "former "}partner’s ${r.term}`;
        terms.push({ term, kind: "affinal", detail: `via ${name(q.id)}` });
      }
    }
  }

  // Dedupe identical terms
  const seen = new Set();
  const uniq = terms.filter((t) => (seen.has(t.term) ? false : seen.add(t.term)));

  if (!uniq.length && path) uniq.push({ term: pathPhrase(f, path), kind: "path" });
  return { terms: uniq, path };
}

/** "the" vs bare possessive: “B is A’s first cousin.” */
export function sentence(f, a, b, d, name = (id) => displayName(f, id)) {
  const nb = name(b);
  const na = name(a);
  if (!d.terms.length) return `${nb} and ${na} aren’t connected in this file.`;
  if (d.terms[0].kind === "self") return `That’s the same person.`;
  const parts = d.terms.map((t) => t.term);
  const list = parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts.at(-1) : parts[0];
  return `${nb} is ${na}’s ${list}.`;
}
