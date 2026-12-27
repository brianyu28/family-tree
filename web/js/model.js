// Family data model: normalisation from parsed YAML, indexing, mutation and
// serialisation back to the same YAML shape the Python generator reads.
//
// Everything here is pure (no DOM, no d3) so it can be unit-tested in Node.

/**
 * @typedef {{ partners: string[], children: string[], current: boolean, extra: object }} Rel
 * @typedef {{ [field: string]: any, extra: object }} Config  fields of CONFIG_FIELDS; undefined = not set in the file
 * @typedef {{ people: Map<string, object>, relationships: Rel[], config: Config, configs: Map<string, Config>,
 *             defaultConfig: string|null, extra: object }} Family
 *   `config` is the default config. When the file's `config` names (or aliases)
 *   one of `configs`, `defaultConfig` is that name and `config` is that same object.
 */

/**
 * Person fields the viewer understands, in the order they're written out.
 * Only `name` and `secondaryName` are read by the PNG generator; the rest are
 * optional extras it ignores. Any other key is kept as a custom field.
 */
export const PERSON_FIELDS = ["name", "fullName", "secondaryName", "previousName", "maidenName", "gender", "born", "birthPlace", "died", "deathPlace", "burialPlace", "burialPlot", "notes"];
/** Optional relationship fields (stored in `extra`), written after `current`. */
export const RELATIONSHIP_FIELDS = ["married", "marriagePlace"];

/** YAML turns unquoted 1910-06-15 into a Date; keep dates as the text the user wrote. */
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

  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  const configs = new Map();
  const rawConfigs = isObj(raw.configs) ? raw.configs : {};
  if (raw.configs != null && !isObj(raw.configs)) warnings.push("`configs` should be a mapping of names to configs — ignoring it.");
  for (const [name, rc] of Object.entries(rawConfigs)) configs.set(String(name), normalizeConfig(rc, `configs.${name}`, people, warnings));

  // `config` is the default: a config of its own, or the name of one in `configs`
  // (`config: web`). A YAML alias (`config: *web`) loads as that same object.
  let config = null;
  let defaultConfig = null;
  if (typeof raw.config === "string") {
    if (configs.has(raw.config)) defaultConfig = raw.config;
    else warnings.push(`config names “${raw.config}”, which isn't one of configs — using an empty default.`);
  } else if (isObj(raw.config)) {
    defaultConfig = Object.keys(rawConfigs).find((k) => rawConfigs[k] === raw.config) ?? null;
    if (!defaultConfig) config = normalizeConfig(raw.config, "config", people, warnings);
  } else if (raw.config != null) {
    warnings.push("`config` should be a mapping or the name of a config — ignoring it.");
  }
  config ??= defaultConfig ? configs.get(defaultConfig) : normalizeConfig({}, "config", people, warnings);

  const { people: _p, relationships: _r, config: _c, configs: _cs, ...extra } = raw;
  return { family: { people, relationships, config, configs, defaultConfig, extra }, warnings };
}

export function emptyFamily() {
  const people = new Map([["Me", { name: "Me" }]]);
  return {
    people,
    relationships: [],
    config: { origin: "Me", extra: {} },
    configs: new Map(),
    defaultConfig: null,
    extra: {},
  };
}

export function cloneFamily(f) {
  const configs = new Map([...f.configs].map(([k, c]) => [k, structuredClone(c)]));
  return {
    people: new Map([...f.people].map(([k, v]) => [k, structuredClone(v)])),
    relationships: f.relationships.map((r) => ({ ...r, partners: [...r.partners], children: [...r.children], extra: structuredClone(r.extra) })),
    config: f.defaultConfig ? configs.get(f.defaultConfig) : structuredClone(f.config),
    configs,
    defaultConfig: f.defaultConfig,
    extra: structuredClone(f.extra),
  };
}

// ---------------------------------------------------------------------------
// Configs: saved views of the tree (who's shown, from whom, how far)

/**
 * Every config field, in the order they're written out. A config only stores
 * the fields its file sets; `resolveConfig` fills in the defaults. To add a
 * field: give it a `parse` (raw YAML value → stored value, or undefined with a
 * warning) and a `fallback`; `ref` marks fields naming people ("one" or
 * "list"), which renaming and deleting a person keep up to date.
 */
export const UNNAMED = ["identifier", "unknown", "blank"];

export const CONFIG_FIELDS = {
  origin: { ref: "one", parse: (v) => String(v), fallback: (f) => f.people.keys().next().value ?? null },
  view: oneOf(["family", "ancestors", "descendants"], "family"),
  degrees: {
    parse: (v) => (v === "all" || (Number.isInteger(v) && v >= 1) ? v : undefined),
    expect: "a whole number of 1 or more, or all",
    // Big files open a few steps around the origin rather than everyone at once
    fallback: (f) => (f.people.size > 150 ? 3 : "all"),
  },
  partnerSteps: oneOf([0, 1], 0),
  siblingSteps: oneOf([1, 2], 2),
  // How the tree is drawn
  showYears: oneOf([true, false], true),
  showBadges: oneOf([true, false], true),
  highlightLineage: oneOf([true, false], true),
  // Boxes of people with no name: their identifier, "Name unknown", or no text.
  // Editors see identifiers by default, viewers "Name unknown".
  unnamed: {
    parse: (v) => (UNNAMED.includes(v) ? v : undefined),
    expect: UNNAMED.join(" or "),
    fallback: (f, { editable = true } = {}) => (editable ? "identifier" : "unknown"),
  },
  // Show an English secondary name in place of a name in another script (see personNames)
  englishFirst: oneOf([true, false], false),
  // People whose "+N" badge is open: their hidden relatives are shown, in this order
  expand: personList(),
  skipExpansion: personList(),
  skipVisit: personList(),
};

function oneOf(values, fallback) {
  return { parse: (v) => (values.includes(v) ? v : undefined), expect: values.join(" or "), fallback: () => fallback };
}
function personList() {
  return { ref: "list", parse: (v) => (Array.isArray(v) ? v.map(String) : undefined), expect: "a list of identifiers", fallback: () => [] };
}

function normalizeConfig(rc, label, people, warnings) {
  if (rc == null) rc = {};
  if (typeof rc !== "object" || Array.isArray(rc)) {
    warnings.push(`${label} should be a mapping — ignoring it.`);
    rc = {};
  }
  const config = { extra: {} };
  for (const [k, v] of Object.entries(rc)) {
    const field = CONFIG_FIELDS[k];
    if (!field) { config.extra[k] = v; continue; }
    if (v == null) continue;
    const parsed = field.parse(v);
    if (parsed === undefined) warnings.push(`${label}.${k} should be ${field.expect} — ignoring ${JSON.stringify(v)}.`);
    else config[k] = parsed;
  }
  if (config.origin != null && !people.has(config.origin)) {
    warnings.push(`${label}.origin “${config.origin}” is not a known person — ignoring it.`);
    delete config.origin;
  }
  return config;
}

/** The config called `name` (null or an unknown name = the default config). */
export function getConfig(f, name) {
  return (name != null && f.configs.get(name)) || f.config;
}

/** Names of the configs to choose between: null stands for a default that isn't one of `configs`. */
export function configNames(f) {
  return [...(f.defaultConfig ? [] : [null]), ...f.configs.keys()];
}

/** Every config object once (the default may also be one of `configs`). */
export function allConfigs(f) {
  return [...new Set([f.config, ...f.configs.values()])];
}

/**
 * A config with every field filled in, in the viewer's terms: `focus`,
 * `mode` ("family" | "anc" | "desc"), `degree` (Infinity = all),
 * `partnerCost`, `siblingCost`, and the skip lists. `opts.editable` (default
 * true) picks the defaults that depend on whether the viewer can edit.
 */
export function resolveConfig(f, config, opts = {}) {
  const get = (k) => config[k] ?? CONFIG_FIELDS[k].fallback(f, opts);
  const origin = get("origin");
  const degrees = get("degrees");
  return {
    focus: origin != null && f.people.has(origin) ? origin : CONFIG_FIELDS.origin.fallback(f),
    mode: { family: "family", ancestors: "anc", descendants: "desc" }[get("view")],
    degree: degrees === "all" ? Infinity : degrees,
    partnerCost: get("partnerSteps"),
    siblingCost: get("siblingSteps"),
    showDates: get("showYears"),
    badges: get("showBadges"),
    lineage: get("highlightLineage"),
    unnamed: get("unnamed"),
    englishFirst: get("englishFirst"),
    expand: [...get("expand")],
    skipExpansion: [...get("skipExpansion")],
    skipVisit: [...get("skipVisit")],
  };
}

/** The view fields of a config describing what the viewer shows (the inverse of resolveConfig). */
export function viewToConfig({ focus, mode, degree, partnerCost, siblingCost, showDates, badges, lineage, unnamed, englishFirst }) {
  const out = {
    view: { family: "family", anc: "ancestors", desc: "descendants" }[mode],
    // No focus = everyone, which "all degrees from the origin" also shows
    degrees: focus && degree !== Infinity ? degree : "all",
    partnerSteps: partnerCost,
    siblingSteps: siblingCost,
    showYears: showDates,
    showBadges: badges,
    highlightLineage: lineage,
    unnamed,
    englishFirst,
  };
  if (focus) out.origin = focus;
  return out;
}

// Adding, renaming and removing configs. Each returns an error message or null.

/** Why `name` can't be used for a new or renamed config, or null. */
export function configNameError(f, name, current = undefined) {
  if (!name) return "Give the view a name.";
  if (name !== name.trim()) return "Names can't start or end with a space.";
  if (name !== current && f.configs.has(name)) return `“${name}” is already a view.`;
  return null;
}

/** `base`, or `base2`, `base3`… if that's taken. */
export function uniqueConfigName(f, base) {
  let name = base;
  for (let i = 2; f.configs.has(name); i++) name = base + i;
  return name;
}

/** Add a named config with these fields (see CONFIG_FIELDS), after the others. */
export function addConfig(f, name, fields = {}) {
  const err = configNameError(f, name);
  if (err) return err;
  const config = { extra: {} };
  setConfigFields(config, fields);
  f.configs.set(name, config);
  return null;
}

/**
 * Rename a config, keeping its place. Naming the default config when it has
 * no name of its own (oldName null) moves it into `configs`, first, still the default.
 */
export function renameConfig(f, oldName, newName) {
  if (oldName === newName) return null;
  const err = configNameError(f, newName);
  if (err) return err;
  if (oldName == null) {
    if (f.defaultConfig) return "The default view already has a name.";
    f.configs = new Map([[newName, f.config], ...f.configs]);
    f.defaultConfig = newName;
    return null;
  }
  if (!f.configs.has(oldName)) return `There's no view called “${oldName}”.`;
  f.configs = new Map([...f.configs].map(([k, c]) => [k === oldName ? newName : k, c]));
  if (f.defaultConfig === oldName) f.defaultConfig = newName;
  return null;
}

/** Remove a named config. The default can't be removed: make another the default first. */
export function deleteConfig(f, name) {
  if (name == null || name === f.defaultConfig) return "The default view can't be deleted. Make another view the default first.";
  if (!f.configs.delete(name)) return `There's no view called “${name}”.`;
  return null;
}

/**
 * Make the config `name` the default. A default with no name of its own is
 * kept, as a config named "default" (or default2…), unless it sets nothing.
 * Returns the name it was kept under, if it was.
 */
export function setDefaultConfig(f, name) {
  if (!f.configs.has(name) || f.defaultConfig === name) return null;
  let kept = null;
  if (!f.defaultConfig && Object.keys(configToPlain(f.config)).length) {
    kept = uniqueConfigName(f, "default");
    f.configs.set(kept, f.config);
  }
  f.defaultConfig = name;
  f.config = f.configs.get(name);
  return kept;
}

/** Set config fields; null removes one. */
export function setConfigFields(config, fields) {
  for (const [k, v] of Object.entries(fields)) {
    if (v == null) delete config[k];
    else config[k] = v;
  }
}

/** Add `id` to (or, with on = false, remove it from) one of a config's person lists. */
export function toggleConfigList(config, key, id, on) {
  const list = (config[key] ?? []).filter((x) => x !== id);
  if (on) list.push(id);
  config[key] = list;
}

function configToPlain(c) {
  const o = {};
  for (const k of Object.keys(CONFIG_FIELDS)) if (c[k] !== undefined) o[k] = Array.isArray(c[k]) ? [...c[k]] : c[k];
  return Object.assign(o, structuredClone(c.extra));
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
  const out = { people, relationships };
  // A default that is one of `configs` is written by name (`config: web`)
  if (f.defaultConfig) out.config = f.defaultConfig;
  else {
    const config = configToPlain(f.config);
    if (Object.keys(config).length) out.config = config;
  }
  if (f.configs.size) out.configs = Object.fromEntries([...f.configs].map(([k, c]) => [k, configToPlain(c)]));
  return { ...out, ...f.extra };
}

/**
 * Serialise to YAML text. `dump` is js-yaml's dump. Blank lines are added
 * between relationship entries and between named configs to match the
 * hand-written house style.
 */
export function toYaml(f, dump) {
  const text = dump(toPlain(f), { lineWidth: -1, noRefs: true, quotingType: '"' });
  return text
    .replace(/\n(relationships:|config:|configs:)/g, "\n\n$1")
    .replace(/\n {2}- partners:/g, "\n\n  - partners:")
    .replace(/relationships:\n\n/, "relationships:\n")
    .replace(/(\nconfigs:\n)([\s\S]*?)(?=\n\S|$)/, (_, head, body) => head + body.replace(/\n(?= {2}\S)/g, "\n\n"));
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
    /**
     * Relationships with no recorded partners that list `id` as a child: its
     * siblings there are linked only through these, not through a parent.
     */
    parentlessRels(id) {
      return this.rels(id).filter((ri) => f.relationships[ri].partners.length === 0 && f.relationships[ri].children.includes(id));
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

/** Has letters, but none from the Latin alphabet: "王小華", but not "Naomi Wang" or "+3". */
const inOtherScript = (s) => /\p{L}/u.test(s) && !/\p{Script=Latin}/u.test(s);
/** Could be a name in English (or anything else in the Latin alphabet, such as pinyin), not a note like "b. 1926" or "1926–2022". */
const looksEnglish = (s) => /\p{Script=Latin}{2}/u.test(s) && !/\d/.test(s);

/** Whether someone's name is in another script and their secondary name is in English. */
const hasEnglishSecondary = (p) => !!p?.name && !!p.secondaryName && inOtherScript(String(p.name)) && looksEnglish(String(p.secondaryName));

/** Whether a config's `englishFirst` setting would make a difference to anyone. */
export function englishFirstApplies(f) {
  return [...f.people.values()].some(hasEnglishSecondary);
}

/**
 * A person's name and secondary name in the order to show them ("" if not
 * recorded). With `englishFirst`, someone whose name is in another script and
 * whose secondary name is in English has the two swapped.
 */
export function personNames(p, englishFirst = false) {
  const name = String(p?.name ?? ""), secondary = String(p?.secondaryName ?? "");
  return englishFirst && hasEnglishSecondary(p) ? { name: secondary, secondary: name } : { name, secondary };
}

export function displayName(f, id, englishFirst = false) {
  return personNames(f.people.get(id), englishFirst).name || id;
}

/**
 * What a box says for a person, given a config's `unnamed` setting: their
 * name, or if they have none their identifier, "Name unknown" or nothing.
 */
export function boxName(f, id, unnamed = "identifier", englishFirst = false) {
  const { name } = personNames(f.people.get(id), englishFirst);
  if (name) return name;
  return { identifier: id, unknown: "Name unknown", blank: "" }[unnamed] ?? id;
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
  // At sibling cost 2 a sibling is reached up through a parent and back down.
  // Siblings with no recorded parent go through a hidden stand-in parent (one
  // per parentless relationship) instead, so they still cost 2 steps; the
  // stand-in never appears in the result.
  const HIDDEN = "\u0001parentless:";
  const steps = siblingCost === 1
    ? (id) => [...idx.neighbors(id), ...[...idx.siblings(id).keys()].map((s) => ({ id: s, kind: "sibling" }))]
    : (id) => id.startsWith(HIDDEN)
      ? idx.family.relationships[+id.slice(HIDDEN.length)].children.map((c) => ({ id: c, kind: "child" }))
      : [...idx.neighbors(id), ...idx.parentlessRels(id).map((ri) => ({ id: HIDDEN + ri, kind: "parent" }))];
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
      if (!n.id.startsWith(HIDDEN) && (!dist.has(n.id) || dist.get(n.id) > nd)) dist.set(n.id, nd);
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
    // Siblings with no recorded parent are linked to each other directly.
    const parentless = idx.parentlessRels(id).flatMap((ri) => idx.family.relationships[ri].children)
      .filter((s) => s !== id).map((s) => ({ id: s, kind: "sibling" }));
    for (const n of [...idx.neighbors(id), ...parentless]) {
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
  updateConfigRefs(f, (x) => (x === oldId ? newId : x));
  return null;
}

/** Map every person a config field names through `fn` (null = drop them). */
function updateConfigRefs(f, fn) {
  for (const c of allConfigs(f)) {
    for (const [k, field] of Object.entries(CONFIG_FIELDS)) {
      if (c[k] === undefined) continue;
      if (field.ref === "list") c[k] = c[k].map(fn).filter((x) => x != null);
      else if (field.ref === "one") {
        c[k] = fn(c[k]);
        if (c[k] == null) delete c[k];
      }
    }
  }
}

export function removePerson(f, id) {
  f.people.delete(id);
  for (const r of f.relationships) {
    r.partners = r.partners.filter((x) => x !== id);
    r.children = r.children.filter((x) => x !== id);
  }
  pruneRelationships(f);
  updateConfigRefs(f, (x) => (x === id ? null : x));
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
