// Family data model: normalisation from parsed YAML, indexing, mutation and
// serialisation back to the same YAML shape the Python generator reads.
//
// Everything here is pure (no DOM, no d3) so it can be unit-tested in Node.

/**
 * @typedef {{ partners: string[], children: string[], current: boolean, extra: object }} Rel
 * @typedef {{ people: Map<string, object>, relationships: Rel[], config: object, extra: object }} Family
 */

/**
 * Person fields the viewer understands, in the order they're written out.
 * Only `name` and `secondaryName` are read by the PNG generator; the rest are
 * optional extras it ignores. Any other key is kept as a custom field.
 */
export const PERSON_FIELDS = ["name", "secondaryName", "previousName", "maidenName", "gender", "born", "birthPlace", "died", "deathPlace", "burialPlace", "burialPlot", "notes"];
/** Optional relationship fields (stored in `extra`), written after `current`. */
export const RELATIONSHIP_FIELDS = ["married", "marriagePlace"];

/** YAML turns unquoted 1908-12-04 into a Date; keep dates as the text the user wrote. */
function plainValue(v) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  return v;
}
function plainObject(o) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, plainValue(v)]));
}

/** Turn the object produced by yaml.load into a Family. Never throws on bad shape; collects warnings. */
export function normalize(raw) {
  const warnings = [];
  raw = raw && typeof raw === "object" ? raw : {};

  const people = new Map();
  const rawPeople = raw.people && typeof raw.people === "object" ? raw.people : {};
  for (const [id, p] of Object.entries(rawPeople)) {
    people.set(String(id), p && typeof p === "object" ? plainObject(p) : {});
  }

  const relationships = [];
  const rawRels = Array.isArray(raw.relationships) ? raw.relationships : [];
  rawRels.forEach((r, i) => {
    r = r && typeof r === "object" ? r : {};
    const { partners, children, current, ...extra } = r;
    const rel = {
      partners: (Array.isArray(partners) ? partners : []).map(String),
      children: (Array.isArray(children) ? children : []).map(String),
      current: current !== false,
      extra: plainObject(extra),
    };
    for (const id of [...rel.partners, ...rel.children]) {
      if (!people.has(id)) {
        warnings.push(`Relationship #${i + 1} references unknown person “${id}” — added a placeholder.`);
        people.set(id, {});
      }
    }
    relationships.push(rel);
  });

  const rc = raw.config && typeof raw.config === "object" ? raw.config : {};
  const { origin, skipExpansion, skipVisit, ...configExtra } = rc;
  const config = {
    origin: origin != null ? String(origin) : null,
    skipExpansion: (Array.isArray(skipExpansion) ? skipExpansion : []).map(String),
    skipVisit: (Array.isArray(skipVisit) ? skipVisit : []).map(String),
    extra: configExtra,
  };
  if (config.origin && !people.has(config.origin)) {
    warnings.push(`config.origin “${config.origin}” is not a known person — ignoring it.`);
    config.origin = null;
  }
  if (!config.origin) config.origin = people.keys().next().value ?? null;

  const { people: _p, relationships: _r, config: _c, ...extra } = raw;
  return { family: { people, relationships, config, extra }, warnings };
}

export function emptyFamily() {
  const people = new Map([["Me", { name: "Me" }]]);
  return {
    people,
    relationships: [],
    config: { origin: "Me", skipExpansion: [], skipVisit: [], extra: {} },
    extra: {},
  };
}

export function cloneFamily(f) {
  return {
    people: new Map([...f.people].map(([k, v]) => [k, structuredClone(v)])),
    relationships: f.relationships.map((r) => ({ ...r, partners: [...r.partners], children: [...r.children], extra: structuredClone(r.extra) })),
    config: { ...structuredClone(f.config) },
    extra: structuredClone(f.extra),
  };
}

/** Plain object in the exact key order the Python tool's example uses. */
export function toPlain(f) {
  const people = {};
  for (const [id, p] of f.people) {
    const o = {};
    for (const k of PERSON_FIELDS) if (p[k] != null && p[k] !== "") o[k] = p[k];
    for (const [k, v] of Object.entries(p)) if (!PERSON_FIELDS.includes(k) && v !== undefined) o[k] = v;
    people[id] = o;
  }
  const relationships = f.relationships.map((r) => {
    const o = { partners: [...r.partners] };
    if (r.current === false) o.current = false;
    for (const k of RELATIONSHIP_FIELDS) if (r.extra[k] != null && r.extra[k] !== "") o[k] = r.extra[k];
    if (r.children.length) o.children = [...r.children];
    for (const [k, v] of Object.entries(r.extra)) if (!RELATIONSHIP_FIELDS.includes(k) && v !== undefined) o[k] = v;
    return o;
  });
  const config = {};
  if (f.config.origin) config.origin = f.config.origin;
  config.skipExpansion = [...f.config.skipExpansion];
  config.skipVisit = [...f.config.skipVisit];
  Object.assign(config, f.config.extra);
  return { people, relationships, config, ...f.extra };
}

/**
 * Serialise to YAML text. `dump` is js-yaml's dump. Blank lines are added
 * between relationship entries to match the hand-written house style.
 */
export function toYaml(f, dump) {
  const text = dump(toPlain(f), { lineWidth: -1, noRefs: true, quotingType: '"' });
  return text
    .replace(/\n(relationships:|config:)/g, "\n\n$1")
    .replace(/\n {2}- partners:/g, "\n\n  - partners:")
    .replace(/relationships:\n\n/, "relationships:\n");
}

// ---------------------------------------------------------------------------
// Index

export function buildIndex(f) {
  const parents = new Map();
  const children = new Map();
  const partners = new Map(); // id -> [{ id, rel, current }]
  const relsOf = new Map(); // id -> [relIndex]
  const add = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v);

  f.relationships.forEach((r, ri) => {
    for (const id of new Set([...r.partners, ...r.children])) add(relsOf, id, ri);
    for (const c of r.children) for (const p of r.partners) {
      add(parents, c, p);
      add(children, p, c);
    }
    for (const a of r.partners) for (const b of r.partners) {
      if (a !== b) add(partners, a, { id: b, rel: ri, current: r.current });
    }
  });
  const uniq = (a) => [...new Set(a ?? [])];

  return {
    family: f,
    parents: (id) => uniq(parents.get(id)),
    children: (id) => uniq(children.get(id)),
    partners: (id) => partners.get(id) ?? [],
    rels: (id) => relsOf.get(id) ?? [],
    siblings(id) {
      const out = new Map(); // id -> "full" | "half"
      for (const ri of this.rels(id)) {
        const r = f.relationships[ri];
        if (!r.children.includes(id)) continue;
        for (const s of r.children) if (s !== id) out.set(s, "full");
      }
      // Children of one of my parents in a *different* relationship = half siblings.
      const myRels = new Set(this.rels(id).filter((ri) => f.relationships[ri].children.includes(id)));
      for (const p of this.parents(id)) {
        for (const ri of this.rels(p)) {
          if (myRels.has(ri)) continue;
          const r = f.relationships[ri];
          if (!r.partners.includes(p)) continue;
          for (const s of r.children) if (s !== id && !out.has(s)) out.set(s, "half");
        }
      }
      return out;
    },
    /** Neighbours with edge kind, used by traversal and path finding. */
    neighbors(id) {
      const out = [];
      for (const p of this.parents(id)) out.push({ id: p, kind: "parent" });
      for (const c of this.children(id)) out.push({ id: c, kind: "child" });
      for (const p of this.partners(id)) out.push({ id: p.id, kind: "partner", current: p.current });
      return out;
    },
  };
}

export function displayName(f, id) {
  const p = f.people.get(id);
  return (p && p.name) || id;
}

// ---------------------------------------------------------------------------
// Traversal

/**
 * Distances from `focus`, walking parent/child edges (cost 1), partner edges
 * (cost `partnerCost`, 0 or 1) and, with `siblingCost` 1, sibling edges
 * (otherwise a sibling is 2 steps away, through a parent). People in `blocked`
 * are never visited; people in `noExpand` are visited but not walked through
 * (config.skipExpansion). maxDepth = Infinity for unlimited.
 */
export function distances(idx, focus, { maxDepth = Infinity, partnerCost = 1, siblingCost = 2, blocked = new Set(), noExpand = new Set() } = {}) {
  const steps = siblingCost === 1
    ? (id) => [...idx.neighbors(id), ...[...idx.siblings(id).keys()].map((s) => ({ id: s, kind: "sibling" }))]
    : (id) => idx.neighbors(id);
  const dist = new Map();
  if (!idx.family.people.has(focus) || blocked.has(focus)) return dist;
  // 0-1 BFS over (person, arrivedByFreePartnerHop) states: a free partner hop
  // can't be chained, so a partner's ex-partner still costs a step.
  const best = new Map([[focus + "\u00000", 0]]);
  dist.set(focus, 0);
  const deque = [[focus, 0, false]];
  while (deque.length) {
    const [id, d, viaFree] = deque.shift();
    if (best.get(id + "\u0000" + (viaFree ? 1 : 0)) < d) continue;
    if (noExpand.has(id) && id !== focus) continue;
    for (const n of steps(id)) {
      if (blocked.has(n.id)) continue;
      const free = n.kind === "partner" && partnerCost === 0 && !viaFree;
      const nd = d + (free ? 0 : 1);
      if (nd > maxDepth) continue;
      const key = n.id + "\u0000" + (free ? 1 : 0);
      if (best.has(key) && best.get(key) <= nd) continue;
      best.set(key, nd);
      if (!dist.has(n.id) || dist.get(n.id) > nd) dist.set(n.id, nd);
      if (free) deque.unshift([n.id, nd, true]);
      else deque.push([n.id, nd, false]);
    }
  }
  return dist;
}

/**
 * Who a "+N" badge on `id` reveals: parents, children and partners not yet
 * `shown` and not `hidden`, plus, with `siblings` (a sibling counts as 1
 * step), siblings who aren't `blocked` either. A half-sibling comes only if a
 * parent they share with `id` will be shown, so they're never revealed with
 * no line back to `id`.
 */
export function revealable(idx, id, { siblings = false, shown = new Set(), hidden = new Set(), blocked = new Set() } = {}) {
  const out = new Set();
  for (const nb of idx.neighbors(id)) if (!shown.has(nb.id) && !hidden.has(nb.id)) out.add(nb.id);
  if (!siblings) return out;
  const myParents = new Set(idx.parents(id));
  const willShow = (p) => shown.has(p) || (out.has(p) && !blocked.has(p));
  for (const [s, kind] of idx.siblings(id)) {
    if (shown.has(s) || hidden.has(s) || blocked.has(s)) continue;
    if (kind === "half" && !idx.parents(s).some((p) => myParents.has(p) && willShow(p))) continue;
    out.add(s);
  }
  return out;
}

/** Shortest path a → b as [{id, kind}] where kind is how this step relates to the previous one. */
export function shortestPath(idx, a, b, blocked = new Set()) {
  if (a === b) return [{ id: a, kind: null }];
  const prev = new Map([[a, null]]);
  const q = [a];
  while (q.length) {
    const id = q.shift();
    for (const n of idx.neighbors(id)) {
      if (prev.has(n.id) || blocked.has(n.id)) continue;
      prev.set(n.id, { from: id, kind: n.kind });
      if (n.id === b) {
        const path = [];
        let cur = b;
        while (cur !== a) {
          const p = prev.get(cur);
          path.unshift({ id: cur, kind: p.kind });
          cur = p.from;
        }
        path.unshift({ id: a, kind: null });
        return path;
      }
      q.push(n.id);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Mutations (all mutate in place; the app snapshots before calling)

export function slugId(f, name) {
  let base = String(name || "Person")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""))
    .replace(/^[^A-Za-z]+/, "");
  if (!base) base = "Person";
  base = base[0].toUpperCase() + base.slice(1);
  let id = base;
  for (let i = 2; f.people.has(id); i++) id = base + i;
  return id;
}

export function addPerson(f, data) {
  const id = data.id && !f.people.has(data.id) ? data.id : slugId(f, data.name);
  const p = {};
  if (data.name) p.name = data.name;
  if (data.secondaryName) p.secondaryName = data.secondaryName;
  f.people.set(id, p);
  return id;
}

export function updatePerson(f, id, fields) {
  const p = f.people.get(id);
  for (const [k, v] of Object.entries(fields)) {
    if (v === "" || v == null) delete p[k];
    else p[k] = v;
  }
}

/** Rename an identifier everywhere. Returns error string or null. */
export function renamePerson(f, oldId, newId) {
  newId = String(newId).trim();
  if (!newId) return "Identifier can’t be empty.";
  if (newId === oldId) return null;
  if (f.people.has(newId)) return `“${newId}” is already used.`;
  f.people = new Map([...f.people].map(([k, v]) => [k === oldId ? newId : k, v]));
  const sub = (a) => a.map((x) => (x === oldId ? newId : x));
  for (const r of f.relationships) {
    r.partners = sub(r.partners);
    r.children = sub(r.children);
  }
  if (f.config.origin === oldId) f.config.origin = newId;
  f.config.skipExpansion = sub(f.config.skipExpansion);
  f.config.skipVisit = sub(f.config.skipVisit);
  return null;
}

export function removePerson(f, id) {
  f.people.delete(id);
  for (const r of f.relationships) {
    r.partners = r.partners.filter((x) => x !== id);
    r.children = r.children.filter((x) => x !== id);
  }
  pruneRelationships(f);
  f.config.skipExpansion = f.config.skipExpansion.filter((x) => x !== id);
  f.config.skipVisit = f.config.skipVisit.filter((x) => x !== id);
  if (f.config.origin === id) f.config.origin = f.people.keys().next().value ?? null;
}

/** Drop relationships that no longer connect anything. */
export function pruneRelationships(f) {
  f.relationships = f.relationships.filter((r) => r.partners.length + r.children.length >= 2 || (r.partners.length >= 1 && r.children.length >= 1));
}

/** Find a relationship whose partner set is exactly `partners`. */
export function findRel(f, partners) {
  const key = [...partners].sort().join("\u0000");
  return f.relationships.findIndex((r) => [...r.partners].sort().join("\u0000") === key);
}

export function addPartnership(f, a, b) {
  let ri = findRel(f, [a, b]);
  if (ri === -1) {
    f.relationships.push({ partners: [a, b], children: [], current: true, extra: {} });
    ri = f.relationships.length - 1;
  }
  return ri;
}

/** Add `child` to relationship `ri`, or to a single-parent relationship of `parent` if ri is null. */
export function addChild(f, child, { ri = null, parent = null } = {}) {
  if (ri == null) {
    ri = findRel(f, [parent]);
    if (ri === -1) {
      f.relationships.push({ partners: [parent], children: [], current: true, extra: {} });
      ri = f.relationships.length - 1;
    }
  }
  const r = f.relationships[ri];
  if (!r.children.includes(child)) r.children.push(child);
  return ri;
}

/**
 * Add `parent` as a parent of `child`. If the child is already in a
 * relationship with exactly one partner, the new parent joins it; otherwise
 * a new single-parent relationship is created.
 */
export function addParent(f, child, parent) {
  const ri = f.relationships.findIndex((r) => r.children.includes(child));
  if (ri !== -1) {
    const r = f.relationships[ri];
    if (r.partners.includes(parent)) return ri;
    if (r.partners.length < 2) {
      // If the new parent already has a relationship with the existing partner, move the child there instead.
      const existing = findRel(f, [...r.partners, parent]);
      if (existing !== -1 && existing !== ri) {
        r.children = r.children.filter((c) => c !== child);
        f.relationships[existing].children.push(child);
        pruneRelationships(f);
        return -1;
      }
      if (r.children.length === 1 || r.partners.length === 0) {
        r.partners.push(parent);
        return ri;
      }
      // Siblings share this single-parent relationship; split the child into a new two-parent one.
      r.children = r.children.filter((c) => c !== child);
      f.relationships.push({ partners: [...r.partners, parent], children: [child], current: true, extra: {} });
      return f.relationships.length - 1;
    }
  }
  return addChild(f, child, { parent });
}

export function removeFromRel(f, ri, id) {
  const r = f.relationships[ri];
  r.partners = r.partners.filter((x) => x !== id);
  r.children = r.children.filter((x) => x !== id);
  pruneRelationships(f);
}

export function removeRel(f, ri) {
  f.relationships.splice(ri, 1);
}
