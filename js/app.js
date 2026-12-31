// UI: state, d3 rendering, search, panels, outline, editing, YAML I/O.
/* global d3, jsyaml */

import * as M from "./model.js";
import { describe, sentence, bloodRelations } from "./kinship.js";
import { computeLayout, DIM } from "./layout.js";
import { DATE_FORMATS, DATE_HINT, MONTH_NAMES, calendarDay, formatDate, parseDate, upcomingDates } from "./dates.js";
import { timeline, overlap, ticks } from "./timeline.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const DEGREES = [1, 2, 3, 4, 5, 6, Infinity];
const DRAFT_KEY = "family-tree:draft";

// ---------------------------------------------------------------------------
// State

const S = {
  fileName: "untitled.yaml",
  fileParam: null, // examples/ file (or URL) the tree came from; null for uploads and new files
  booting: true,
  family: M.emptyFamily(),
  idx: null,
  warnings: [],
  history: [],
  future: [],
  focus: null,
  selected: null,
  degree: Infinity,
  mode: "family", // "family" (N degrees) | "anc" (N generations up) | "desc" (N generations down)
  lineage: true, // highlight the selected person's ancestors and descendants
  showDates: true, // years line on boxes
  unnamed: "identifier", // boxes of people with no name: "identifier" | "unknown" | "blank" (see M.boxName)
  englishFirst: false, // show an English secondary name before a name in another script (see M.personNames)
  partnerCost: 0, // steps to a partner (0 or 1) when counting degrees
  siblingCost: 2, // steps to a sibling (1, or 2 through a parent)
  configName: null, // the config the view started from (null = the file's own default config); see M.configNames
  badges: true,
  hidden: new Set(),
  hiddenAnc: new Set(), // view-only: people whose ancestors are tucked away ("Hide ancestors")
  stopAt: new Set(), // view-only: people the view doesn't expand beyond ("Collapse here")
  extra: new Set(), // people revealed beyond the degree limit (badge clicks, paths, new people)
  blocked: new Set(), // derived: people the view can't show (hidden, tucked-away ancestors, config skipVisit)
  expanded: new Map(), // person -> Set of people their badge revealed, so it can be collapsed again
  path: null, // [{id, kind}] highlighted relationship path
  ancestry: null, // { a, b, ids:Set } lines from two people up to their common ancestors
  relHighlight: "ancestors", // Relationship tab: "ancestors" or "path"
  selRel: null, // selected partnership (the relationship object itself; survives index shifts)
  tab: "person",
  picture: "tree", // what the stage draws the people shown as: "tree" or "timeline"
  datesOf: "shown", // Dates tab: "shown" (people in the current view) or "all"
  visible: new Set(),
  layout: null,
  prevPos: new Map(),
  dirty: false,
  editable: true, // editing now; false = view-only
  fullEdit: true, // the page opened with editing on, for working on a file: unnamed people show identifiers
  canEdit: false, // the panel has an Edit / Done button
  yamlTab: true, // not on phones, unless ?edit=1
  baseline: null, // YAML as loaded or last exported, for "unexported changes"
  addMode: null,
  collapsed: new Set(),
  yamlDirty: false,
  unexportedDismissed: false, // the "only saved on this device" bar was closed
};
S.idx = M.buildIndex(S.family);

/** The config the view is based on, and the same with every field filled in (see M.resolveConfig). */
const activeConfig = () => M.getConfig(S.family, S.configName);
const resolvedConfig = () => M.resolveConfig(S.family, activeConfig(), { editable: S.fullEdit });
const configLabel = (n = S.configName) => n ?? "default";

// People with no name recorded: their identifier if the view shows identifiers
// on boxes, otherwise "Name unknown" (text elsewhere can't be left blank).
const name = (id) => (S.unnamed === "identifier" || S.family?.people.get(id)?.name ? M.displayName(S.family, id, S.englishFirst) : "Name unknown");
/** Someone's name and secondary name, in the order the view shows them. */
const namesOf = (p) => M.personNames(p, S.englishFirst);
const UNNAMED_LABELS = { identifier: "Identifier", unknown: "“Name unknown”", blank: "Empty box" };

// ---------------------------------------------------------------------------
// Optional person fields (see README.md). Dates are free text that keep
// their precision; DATE_FORMATS in dates.js lists the ones that are understood.

// Shown right under Name in the editor rather than with the other optional fields.
const FULL_NAME_UI = ["fullName", "Full name", "text", "formal or legal name, if different"];
const PERSON_FIELD_UI = [
  ["previousName", "Previous name", "text", "an earlier name"],
  ["maidenName", "Maiden name", "text", "birth surname"],
  ["gender", "Gender", "gender"],
  ["born", "Born", "date"],
  ["birthPlace", "Birth place", "text", ""],
  ["died", "Died", "date"],
  ["deathPlace", "Death place", "text", ""],
  ["burialPlace", "Buried at", "text", "cemetery, town"],
  ["burialPlot", "Plot", "text", "section, lot, grave"],
  ["notes", "Notes", "textarea", ""],
];

/** Short year for boxes: "1883/1884" → "1883/84", "c. 1831" → "c. 1831", "before 1935" → "bef. 1935". */
function shortYear(v) {
  if (v == null || v === "") return "";
  const s = String(v);
  const m = /(\d{4})(?:\/(\d{2,4}))?/.exec(s);
  if (!m) return s.length <= 8 && !parseDate(s) ? s : ""; // "unknown", but not "????-12"
  let y = m[1] + (m[2] ? "/" + m[2].slice(-2) : "");
  if (/^(c\.|ca\.?|abt|about)/i.test(s)) y = "c. " + y;
  else if (/^bef/i.test(s)) y = "bef. " + y;
  else if (/^aft/i.test(s)) y = "aft. " + y;
  if (s.includes("?")) y += "?";
  return y;
}

/** Years line for a box: "1883/84 – 1932", "b. 1939", "d. 1965". */
function lifespan(p) {
  const b = shortYear(p.born), d = shortYear(p.died);
  if (b && d) return `${b} – ${d}`;
  if (b) return `b. ${b}`;
  if (d) return `d. ${d}`;
  return "";
}

/** "Buried St George's Chapel, Windsor Castle · King George VI Memorial Chapel · Map" for the details panel. */
function burialHtml(p) {
  if (!p.burialPlace && !p.burialPlot) return "";
  const map = p.burialPlace
    ? ` · <a class="map-link" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.burialPlace)}" target="_blank" rel="noopener">Map</a>`
    : "";
  return `<div class="life">Buried ${esc([p.burialPlace, p.burialPlot].filter(Boolean).join(" · "))}${map}</div>`;
}

/** "15 Jun 1910, Springfield – 10 Mar 1985" for the details panel. */
function lifeLine(p) {
  const part = (date, place) => [formatDate(date), place].filter(Boolean).join(", ");
  const b = part(p.born, p.birthPlace), d = part(p.died, p.deathPlace);
  if (b && d) return `${b} – ${d}`;
  if (b) return `Born ${b}`;
  if (d) return `Died ${d}`;
  return "";
}

/** Relationship keys with their own control in the partnership panel. */
const REL_UI_FIELDS = [...M.RELATIONSHIP_FIELDS, "speculative"];
const SPEC_TAG = `<span class="spec-tag" title="Speculative: a guess, not confirmed">guess</span>`;

/** Speculative relationships linking people in `ids` (a highlighted connection). */
function speculativeAmong(ids) {
  const set = new Set(ids);
  return S.family.relationships.filter((r) => r.extra.speculative
    && [...r.partners, ...r.children].filter((x) => set.has(x)).length >= 2);
}

/**
 * Editable name/value rows for every field the tool has no dedicated control
 * for, plus an "add field" row. `scope` distinguishes person vs partnership.
 */
function customFieldsHtml(obj, builtin, scope) {
  const rows = Object.entries(obj).filter(([k]) => !builtin.includes(k)).map(([k, v]) => {
    const nested = v !== null && typeof v === "object";
    return `<div class="cf-row">
      <input class="cf-key" data-scope="${scope}" data-cf-old="${esc(k)}" value="${esc(k)}" aria-label="Field name" spellcheck="false" />
      ${nested
        ? `<code class="cf-nested" title="Edit nested values in the YAML tab">${esc(JSON.stringify(v))}</code>`
        : `<input class="cf-val" data-scope="${scope}" data-cf-key="${esc(k)}" value="${esc(v ?? "")}" aria-label="${esc(k)}" />`}
      <button class="xbtn" data-act="cf-del" data-scope="${scope}" data-cf-key="${esc(k)}" title="Remove field ${esc(k)}">✕</button>
    </div>`;
  }).join("");
  return `<div class="cf">${rows}
    <div class="cf-row cf-new">
      <input class="cf-new-key" placeholder="new field" aria-label="New field name" spellcheck="false" />
      <input class="cf-new-val" placeholder="value" aria-label="New field value" />
      <button data-act="cf-add" data-scope="${scope}" title="Add this field">Add</button>
    </div>
    <div class="err cf-err" hidden></div>
  </div>`;
}

/** Keep numbers and booleans as such if the user edits them back into that shape. */
function castLike(old, text) {
  if (typeof old === "number" && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (typeof old === "boolean" && /^(true|false)$/i.test(text)) return /^true$/i.test(text);
  return text;
}

/** Apply a custom-field edit to `obj` (rename keeps the field's position). */
function applyCustomField(obj, action, key, value, newKey) {
  if (action === "set") obj[key] = castLike(obj[key], value);
  else if (action === "delete") delete obj[key];
  else if (action === "rename") {
    const entries = Object.entries(obj).map(([k, v]) => [k === key ? newKey : k, v]);
    for (const k of Object.keys(obj)) delete obj[k];
    Object.assign(obj, Object.fromEntries(entries));
  }
}

/** Validates a field name; returns an error message or null. */
function badFieldName(k, obj, builtin) {
  if (!k) return "Give the field a name.";
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k)) return "Use letters, digits, - and _ (starting with a letter).";
  if (builtin.includes(k)) return `“${k}” has its own control above.`;
  if (k in obj) return `“${k}” already exists.`;
  return null;
}

// ---------------------------------------------------------------------------
// Visibility

function computeVisible() {
  const f = S.family;
  const cfg = resolvedConfig();
  // The config's skipVisit never hides the focus person: focusing on someone shows them
  const blocked = new Set([...S.hidden, ...ancestorsTuckedAway(), ...cfg.skipVisit.filter((id) => id !== S.focus)]);
  S.blocked = blocked;
  const anchor = S.focus && f.people.has(S.focus) ? S.focus : defaultFocus();
  const noExpand = new Set([...S.stopAt, ...cfg.skipExpansion]);
  let vis;
  if (S.focus && f.people.has(S.focus) && (S.mode === "anc" || S.mode === "desc")) {
    vis = new Set([S.focus]);
    const step = S.mode === "anc" ? (id) => S.idx.parents(id) : (id) => S.idx.children(id);
    let frontier = [S.focus];
    for (let g = 0; g < S.degree && frontier.length; g++) {
      const next = [];
      for (const id of frontier) for (const r of step(id)) {
        if (blocked.has(r) || vis.has(r)) continue;
        vis.add(r);
        if (!noExpand.has(r)) next.push(r);
      }
      frontier = next;
    }
    // A descendant chart shows partners too, so each couple's children have both parents
    if (S.mode === "desc") for (const id of [...vis]) for (const p of S.idx.partners(id)) if (!blocked.has(p.id)) vis.add(p.id);
  } else {
    // Family mode, or no focus (= everyone): walk out from the focus (or the config's origin)
    const all = !S.focus || S.degree === Infinity;
    const dist = M.distances(S.idx, anchor, {
      maxDepth: all ? Infinity : S.degree,
      partnerCost: S.partnerCost,
      siblingCost: S.siblingCost,
      blocked,
      noExpand,
    });
    vis = new Set(dist.keys());
    if (all) {
      // People in other, unconnected parts of the file are shown too
      const connected = M.distances(S.idx, anchor);
      for (const id of f.people.keys()) if (!connected.has(id) && !blocked.has(id)) vis.add(id);
    }
  }
  for (const id of S.extra) if (f.people.has(id) && !blocked.has(id)) vis.add(id);
  return vis;
}

/**
 * Everyone hidden by "Hide ancestors": each chosen person's ancestors, plus
 * relatives who are only connected to that person through those ancestors
 * (aunts, cousins, the ancestors' other families).
 */
function ancestorsTuckedAway() {
  const out = new Set();
  for (const p of S.hiddenAnc) {
    if (!S.family.people.has(p)) continue;
    const anc = lineageOf(p).anc;
    const before = M.distances(S.idx, p, { blocked: S.hidden });
    const after = M.distances(S.idx, p, { blocked: new Set([...S.hidden, ...anc]) });
    for (const a of anc) out.add(a);
    for (const id of before.keys()) if (!after.has(id)) out.add(id);
  }
  return out;
}

/** Toggle "Hide ancestors" for a person; refuses if it would hide the focus person. */
function toggleAncestors(id) {
  S.anchor = id;
  if (S.hiddenAnc.has(id)) {
    S.hiddenAnc.delete(id);
    refresh();
    toast(`Showing ${name(id)}’s ancestors`);
    return;
  }
  S.hiddenAnc.add(id);
  if (S.focus && S.focus !== id && ancestorsTuckedAway().has(S.focus)) {
    S.hiddenAnc.delete(id);
    S.anchor = null;
    toast(`That would hide ${name(S.focus)} (the focus). Focus on ${name(id)} first.`);
    return;
  }
  refresh();
  toast(`Hid ${name(id)}’s ancestors — click ↑ on their box to show them`);
}

function toggleStop(id) {
  S.anchor = id;
  if (S.stopAt.has(id)) S.stopAt.delete(id);
  else S.stopAt.add(id);
  refresh();
  toast(S.stopAt.has(id) ? `Collapsed beyond ${name(id)} — click their dashed badge to expand` : `Expanded beyond ${name(id)}`);
}

/** All ancestors and all descendants of `id` (not including `id`). */
function lineageOf(id) {
  const walk = (next) => {
    const out = new Set();
    const stack = [id];
    while (stack.length) for (const r of next(stack.pop())) if (!out.has(r) && r !== id) { out.add(r); stack.push(r); }
    return out;
  };
  return { anc: walk((x) => S.idx.parents(x)), desc: walk((x) => S.idx.children(x)) };
}

/**
 * Which badge a box shows: open (−), anc (↑N), stop (dashed +N), skip (dashed +N), more (+N) or none.
 * An expanded person goes back to +N if relatives became hidden since (e.g. siblings
 * now count as 1 step, or the degree dropped); clicking it adds them to the same expansion.
 */
function badgeKind(id, n) {
  if (!S.badges) return null;
  if (S.expanded.has(id) && !n) return "open";
  if (S.hiddenAnc.has(id) && n) return "anc";
  if (S.stopAt.has(id) && n) return "stop";
  if (n && activeConfig().skipExpansion?.includes(id)) return "skip";
  return n ? "more" : null;
}

/** Who this person's "+N" badge would reveal (siblings too when they count as 1 step). */
function revealable(id) {
  return M.revealable(S.idx, id, { siblings: S.siblingCost === 1, shown: S.visible, hidden: S.hidden, blocked: S.blocked });
}

function hiddenRelatives(id) {
  return revealable(id).size;
}

// ---------------------------------------------------------------------------
// Text fitting for boxes

const measureCtx = document.createElement("canvas").getContext("2d");
const FONT = getComputedStyle(document.body).getPropertyValue("--font") || "sans-serif";
function textWidth(t, size, weight = 500) {
  measureCtx.font = `${weight} ${size}px ${FONT}`;
  return measureCtx.measureText(t).width;
}
function wrap(text, size, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? cur + " " + w : w;
    if (textWidth(next, size) <= maxW || !cur) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}
function truncate(t, size, maxW, weight) {
  if (textWidth(t, size, weight) <= maxW) return t;
  while (t.length > 1 && textWidth(t + "…", size, weight) > maxW) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}
const labelCache = new Map();
function label(id) {
  const p = S.family.people.get(id) || {};
  const nm = M.boxName(S.family, id, S.unnamed, S.englishFirst);
  const sub = namesOf(p).secondary;
  const yrs = S.showDates ? lifespan(p) : "";
  const key = nm + "\u0000" + sub + "\u0000" + yrs;
  if (labelCache.has(key)) return labelCache.get(key);
  const maxW = DIM.W - 18;
  const maxLines = sub || yrs ? 2 : 3;
  let size = 14, lines;
  for (size of sub && yrs ? [12, 11] : [14, 13, 12, 11]) {
    lines = wrap(nm, size, maxW);
    if (lines.length <= (size >= 13 ? 2 : maxLines) && lines.every((l) => textWidth(l, size) <= maxW)) break;
  }
  if (lines.length > maxLines) lines = [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")];
  lines = lines.map((l) => truncate(l, size, maxW));
  const subLine = sub ? truncate(sub, 11, maxW, 400) : "";
  const yrsLine = yrs ? truncate(yrs, 10.5, maxW, 400) : "";
  const lh = size * 1.18;
  const total = lines.length * lh + (subLine ? 15 : 0) + (yrsLine ? 13 : 0);
  const y0 = -total / 2 + size * 0.86;
  const subY = y0 + lines.length * lh + 2;
  const out = {
    lines: lines.map((t, i) => ({ t, y: y0 + i * lh })), size,
    sub: subLine, subY,
    yrs: yrsLine, yrsY: subY + (subLine ? 14 : 0),
  };
  labelCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------------------
// D3 scene

const svg = d3.select("#svg");
const view = svg.append("g").attr("class", "tree");
const gLinks = view.append("g").attr("class", "links");
const gNodes = view.append("g").attr("class", "nodes");
const ZOOM_MIN = 0.08, ZOOM_MAX = 2.5;
const zoom = d3.zoom().scaleExtent([ZOOM_MIN, ZOOM_MAX]).on("zoom", (e) => {
  view.attr("transform", e.transform);
  syncZoomBar(e.transform.k);
});
svg.call(zoom).on("dblclick.zoom", null);
svg.on("click", (e) => { if (e.target === svg.node()) clearPath(); });

let layoutCache = { key: null, L: null };
// New boxes/lines fade in at their final spot once moving ones have settled;
// moving ones animate position only (opacity + movement together leaves ghost
// trails in Safari, and new boxes flying out of their relatives looked like ghosts).
// "Animate changes" (Options); off by default when the OS asks for reduced motion.
const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
let motion = !reduceMotion;
const ms = (n) => (motion ? n : 0);
const ENTER_DELAY = 300, ENTER_FADE = 220, EXIT_FADE = 120;
/** Anything still in the view must end fully visible, even if it was mid-fade (in or out) when the view changed again. */
function restoreOpacity(sel) {
  sel.filter(function () { return this.style.opacity !== ""; })
    .interrupt("fade").transition("fade").duration(ms(ENTER_FADE)).style("opacity", null);
}
function render({ frame = null, tidy = false } = {}) {
  // Keep the person whose relatives were just shown/hidden at the same spot on screen.
  const anchorId = S.anchor;
  S.anchor = null;
  const anchorOld = anchorId && !frame ? S.prevPos.get(anchorId) : null;
  S.visible = computeVisible();
  // Layout is the expensive part (~200 ms for a 125-person tree); selection and
  // highlighting don't change it, so reuse it until data, focus or visibility change.
  // Revealing, hiding or editing keeps the current order so the tree doesn't
  // reshuffle; a new focus, a new file or start-up (or "Tidy layout") lays it out afresh.
  const key = `${S.famVersion}|${S.focus}|${[...S.visible].sort().join("\u0000")}`;
  if (layoutCache.key !== key || (tidy && !layoutCache.L.tidy)) {
    const prev = S.booting ? null : S.layout;
    layoutCache = { key, L: computeLayout(S.family, S.visible, S.focus, { prev, tidy: tidy || prev?.focus !== S.focus }) };
  }
  const L = layoutCache.L;
  S.layout = L;
  const T = d3.transition().duration(ms(450)).ease(d3.easeCubicOut);
  const pos = new Map(L.nodes.map((n) => [n.id, n]));

  $("#empty").hidden = L.nodes.length > 0;

  // Relationship highlighting: either the shortest path, or both people's
  // lines up to their common ancestors.
  const anc_ = S.ancestry;
  const pathIds = anc_ ? anc_.ids : new Set(S.path?.map((p) => p.id) ?? []);
  const pairs = [];
  if (!anc_ && S.path) for (let i = 1; i < S.path.length; i++) pairs.push([S.path[i - 1].id, S.path[i].id]);
  const onPath = (l) => {
    if (anc_) {
      const ps = l.type === "partner" ? l.ids : l.ids.slice(0, -1);
      if (l.type === "partner") return ps.every((x) => anc_.ids.has(x));
      return anc_.ids.has(l.ids.at(-1)) && ps.some((x) => anc_.ids.has(x));
    }
    return pairs.some(([a, b]) => {
      if (l.type === "partner") return l.ids.includes(a) && l.ids.includes(b);
      const c = l.ids.at(-1);
      return (c === a && l.ids.slice(0, -1).includes(b)) || (c === b && l.ids.slice(0, -1).includes(a));
    });
  };
  const hasPath = !!anc_ || (!!S.path && S.path.length > 1);
  view.classed("has-path", hasPath);

  // Lineage of the selected person (hidden while a relationship path is shown)
  const showLineage = S.lineage && S.selected && S.visible.has(S.selected) && !hasPath;
  const { anc, desc } = showLineage ? lineageOf(S.selected) : { anc: new Set(), desc: new Set() };
  const sel = S.selected;
  // A selected partnership highlights its own lines and people instead
  const relIdx = S.selRel ? S.family.relationships.indexOf(S.selRel) : -1;
  if (relIdx >= 0 && !hasPath) for (const id of [...S.selRel.partners, ...S.selRel.children]) anc.add(id);
  const onLineage = (l) => {
    if (relIdx >= 0) return !hasPath && l.ri === relIdx;
    if (!showLineage) return false;
    const kids = S.family.relationships[l.ri]?.children ?? [];
    if (l.type === "partner") {
      const [a, b] = l.ids;
      const up = anc.has(a) && anc.has(b) && kids.some((c) => c === sel || anc.has(c));
      const down = (a === sel || desc.has(a) || b === sel || desc.has(b)) && kids.some((c) => desc.has(c));
      return up || down;
    }
    const c = l.ids.at(-1), ps = l.ids.slice(0, -1);
    return ((c === sel || anc.has(c)) && ps.some((p) => anc.has(p))) || (desc.has(c) && ps.some((p) => p === sel || desc.has(p)));
  };
  view.classed("has-lineage", showLineage);

  // Links, grouped by family (relationship). Each family's halos are drawn
  // just before its own lines: crossings with other families get a small gap,
  // while joins within a family stay solid.
  const linkKey = (d) => d.key + "|" + d.d.replace(/[\d.-]+/g, ""); // re-enter when the shape changes
  const fams = d3.groups(L.links, (d) => d.ri);
  const famSel = gLinks.selectAll("g.fam").data(fams, (d) => d[0]).join(
    (enter) => {
      const g = enter.append("g").attr("class", "fam");
      g.append("g").attr("class", "halos");
      g.append("g").attr("class", "lines");
      g.append("g").attr("class", "hits"); // wide invisible strokes so lines are easy to tap
      return g;
    },
    (update) => update,
    (exit) => exit.remove()
  );
  famSel.each(function ([, links]) {
    const g = d3.select(this);
    for (const [cls, layer] of [["halo", "g.halos"], ["link", "g.lines"], ["hit", "g.hits"]]) {
      // New lines fade in where they end up, after boxes have moved; moving
      // lines animate shape only (animating opacity and position together
      // leaves ghost trails in Safari); removed lines go at once.
      g.select(layer).selectAll("path." + cls).data(links, linkKey).join(
        (enter) => enter.append("path").attr("class", cls).attr("d", (d) => d.d)
          .call((p) => cls !== "hit" && (motion ? p.style("opacity", 0).transition("fade").delay(ENTER_DELAY).duration(ENTER_FADE).style("opacity", null) : p)),
        (update) => update.call((p) => { p.transition(T).attr("d", (d) => d.d); restoreOpacity(p); }),
        (exit) => exit.remove()
      );
    }
    g.select("g.hits").selectAll("path.hit")
      .on("click", (e, d) => { e.stopPropagation(); selectRel(d.ri); })
      .on("dblclick", (e) => e.stopPropagation())
      .selectAll("title").data((d) => [d]).join("title").text((d) => relTitle(d.ri));
    g.select("g.lines").selectAll("path.link")
      .classed("dashed", (d) => d.dashed)
      .classed("speculative", (d) => d.speculative)
      .classed("on-path", onPath)
      .classed("lineage", onLineage);
  });
  // Highlighted families draw on top of the rest
  famSel.filter(function () { return !!this.querySelector(".link.on-path, .link.lineage"); }).raise();

  // Nodes
  const nodes = gNodes.selectAll("g.node").data(L.nodes, (d) => d.id).join(
    (enter) => {
      const g = enter.append("g").attr("class", "node entering")
        .attr("transform", (d) => `translate(${d.x},${d.y})`)
        .style("opacity", 0);
      g.append("rect").attr("class", "ring").attr("x", -DIM.W / 2 - 5).attr("y", -DIM.H / 2 - 5).attr("width", DIM.W + 10).attr("height", DIM.H + 10).attr("rx", 6);
      g.append("rect").attr("class", "box").attr("x", -DIM.W / 2).attr("y", -DIM.H / 2).attr("width", DIM.W).attr("height", DIM.H).attr("rx", 2);
      g.append("g").attr("class", "label");
      const b = g.append("g").attr("class", "badge").attr("transform", `translate(${DIM.W / 2 - 2},${-DIM.H / 2 + 2})`);
      b.append("circle").attr("r", 10);
      b.append("text");
      b.append("title");
      g.on("click", (e, d) => onNodeClick(e, d.id))
        .on("dblclick", (e, d) => { e.preventDefault(); setFocus(d.id); });
      b.on("click", (e, d) => {
        e.stopPropagation();
        const kind = badgeKind(d.id, hiddenRelatives(d.id));
        if (kind === "anc") toggleAncestors(d.id);
        else if (kind === "stop") toggleStop(d.id);
        else if (kind === "open") collapse(d.id);
        else expand(d.id);
      })
        .on("dblclick", (e) => e.stopPropagation());
      return g;
    },
    (update) => update,
    (exit) => (motion ? exit.interrupt().interrupt("fade").transition("fade").duration(EXIT_FADE).style("opacity", 0).remove() : exit.remove())
  );
  const entering = nodes.filter(function () { return this.classList.contains("entering"); });
  const staying = nodes.filter(function () { return !this.classList.contains("entering"); });
  staying.transition(T).attr("transform", (d) => `translate(${d.x},${d.y})`);
  restoreOpacity(staying);
  // Fades run as a separately named transition so a quick second click (which
  // starts a new move) can't cancel a fade-in halfway and leave a box invisible.
  entering.classed("entering", false)
    .transition("fade").delay(ms(ENTER_DELAY)).duration(ms(ENTER_FADE)).style("opacity", null);
  nodes
    .classed("focus", (d) => d.id === S.focus)
    .classed("selected", (d) => d.id === S.selected)
    .classed("on-path", (d) => pathIds.has(d.id))
    .classed("lineage", (d) => anc.has(d.id) || desc.has(d.id));
  nodes.select("g.label").each(function (d) {
    const lb = label(d.id);
    const g = d3.select(this);
    g.selectAll("text.name").data(lb.lines).join("text").attr("class", "name")
      .attr("y", (l) => l.y).style("font-size", lb.size + "px").text((l) => l.t);
    g.selectAll("text.sub").data(lb.sub ? [lb] : []).join("text").attr("class", "sub")
      .attr("y", (l) => l.subY).style("font-size", "11px").text((l) => l.sub);
    g.selectAll("text.yrs").data(lb.yrs ? [lb] : []).join("text").attr("class", "yrs")
      .attr("y", (l) => l.yrsY).text((l) => l.yrs);
  });
  nodes.each(function (d) {
    const n = hiddenRelatives(d.id);
    const kind = badgeKind(d.id, n);
    const b = d3.select(this).select(".badge").attr("display", kind ? null : "none")
      .classed("open", kind === "open").classed("anc", kind === "anc").classed("stop", kind === "stop" || kind === "skip");
    b.select("text").text({ open: "−", anc: "↑" + n, stop: "+" + n, skip: "+" + n, more: "+" + n }[kind] ?? "");
    b.select("title").text({
      open: "Hide the relatives revealed here",
      anc: `Ancestors hidden (${n} relative${n === 1 ? "" : "s"} not shown) — click to show them`,
      stop: `Collapsed here (${n} relative${n === 1 ? "" : "s"} not shown) — click to expand`,
      skip: `The ${configLabel()} view doesn’t include relatives beyond this person. Click to show ${n} for now`,
      more: `${n} relative${n === 1 ? "" : "s"} not shown — click to reveal`,
    }[kind] ?? "");
  });
  nodes.select(".box").attr("aria-label", (d) => name(d.id));
  nodes.selectAll("title.nm").data((d) => [d]).join("title").attr("class", "nm").text((d) => name(d.id) + "\n(double-click to focus)");

  if (anchorOld) {
    const p = pos.get(anchorId);
    if (p && (p.x !== anchorOld.x || p.y !== anchorOld.y)) {
      // Screen position = k·(layout position) + t, so shift t by k·(old − new).
      const t = d3.zoomTransform(svg.node()).translate(anchorOld.x - p.x, anchorOld.y - p.y);
      if (motion) svg.transition().duration(ms(450)).ease(d3.easeCubicOut).call(zoom.transform, t);
      else svg.call(zoom.transform, t);
    }
  }
  S.prevPos = new Map(L.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  if (frame) frameView(frame, pos);
  drawTimeline = () => renderTimeline({ anc, desc, pathIds, hasPath });
  drawTimeline();
}

function frameView(mode, pos) {
  const { width, height } = svg.node().getBoundingClientRect();
  const b = S.layout.bounds;
  if (!b.w) return;
  const pad = 40;
  const fitK = Math.min((width - pad * 2) / b.w, (height - pad * 2) / (b.h + 20), 1.2);
  const cur = d3.zoomTransform(svg.node());
  let t;
  if (mode === "fit" || (mode === "auto" && (fitK >= 0.55 || !S.focus))) {
    t = d3.zoomIdentity.translate(width / 2, height / 2).scale(fitK).translate(-(b.x + b.w / 2), -(b.y + b.h / 2));
  } else {
    const id = mode === "auto" ? S.focus : mode;
    const p = pos.get(id);
    if (!p) return;
    const k = Math.max(cur.k, 0.7);
    t = d3.zoomIdentity.translate(width / 2, height / 2).scale(k).translate(-p.x, -p.y);
  }
  svg.transition().duration(ms(550)).ease(d3.easeCubicInOut).call(zoom.transform, t);
}

function centerOn(id) {
  const p = S.layout?.nodes.find((n) => n.id === id);
  if (p) frameView(id, new Map([[id, p]]));
  if (S.picture === "timeline") scrollToRow(id);
}

// Zoom bar: the slider is logarithmic so each step feels the same at any zoom.
const zoomRange = $("#zoom-range");
const kToRange = (k) => Math.round((1000 * Math.log(k / ZOOM_MIN)) / Math.log(ZOOM_MAX / ZOOM_MIN));
const rangeToK = (v) => ZOOM_MIN * (ZOOM_MAX / ZOOM_MIN) ** (v / 1000);
function syncZoomBar(k) {
  if (document.activeElement !== zoomRange) zoomRange.value = kToRange(k);
  $("#zoom-pct").textContent = Math.round(k * 100) + "%";
}
zoomRange.addEventListener("input", () => svg.call(zoom.scaleTo, rangeToK(Number(zoomRange.value))));
$("#zoom-in").onclick = () => svg.transition().duration(ms(250)).call(zoom.scaleBy, 1.3);
$("#zoom-out").onclick = () => svg.transition().duration(ms(250)).call(zoom.scaleBy, 1 / 1.3);
$("#zoom-fit").onclick = () => frameView("fit");

function flash(id) {
  const n = gNodes.selectAll("g.node").filter((d) => d.id === id);
  n.classed("flash", false);
  requestAnimationFrame(() => n.classed("flash", true));
  setTimeout(() => n.classed("flash", false), 2600);
}

// ---------------------------------------------------------------------------
// Timeline: the same people as the tree, one bar per life (the rules for what's
// known and what's guessed are in timeline.js)

const tlScroll = $("#timeline");
const tlSvg = d3.select("#tl-svg"), tlHead = d3.select("#tl-head");
const tlView = tlSvg.append("g"); // everything, so the PNG export can copy it
// Below `stack` px wide, names go above their bars; below `wide`, the key goes on its own line
const TL = { row: 24, axis: 28, bar: 8, pad: 14, stack: 560, wide: 900 };
let drawTimeline = () => {}; // set by render(): redraws with its highlights
let tlRows = [];

function renderTimeline({ anc, desc, pathIds, hasPath }) {
  if (S.picture !== "timeline") return;
  const today = calendarDay(new Date());
  const { lives, undated } = timeline(S.family, S.visible, today);
  tlRows = lives;
  const width = tlScroll.clientWidth;
  if (!width) return;
  const stacked = width < TL.stack;
  TL.row = stacked ? 38 : 24;
  $("#stage").classList.toggle("tl-narrow", width < TL.wide);
  const height = TL.axis + lives.length * TL.row;
  const labelW = stacked ? 8 : Math.round(Math.min(230, width * 0.24));
  const now = today.year + today.month / 12;
  const first = Math.floor((d3.min(lives, (l) => l.born) ?? today.year - 100) / 10) * 10;
  const last = Math.max(first + 10, Math.min(now, d3.max(lives, (l) => l.end) ?? now));
  const x = d3.scaleLinear([first, last], [labelW + 8, width - TL.pad]);
  const years = ticks(first, last, (width - labelW) / 60);

  tlSvg.attr("width", width).attr("height", height);
  tlHead.attr("width", width).attr("height", TL.axis);
  const axis = (g) => g.selectAll("text.tl-year").data(years).join("text").attr("class", "tl-year")
    .attr("x", (y) => Math.min(x(y), width - 16)).attr("y", 18).text(String);
  axis(tlHead);
  axis(tlView);

  const sel = lives.find((l) => l.id === S.selected);
  // Highlighting everyone would say nothing (all of someone's ancestors, say)
  const related = (l) => anc.has(l.id) || desc.has(l.id);
  const marked = hasPath ? (l) => pathIds.has(l.id) : lives.every((l) => l === sel || related(l)) ? () => false : related;
  $("#tl-key-lineage").hidden = hasPath || !lives.some(marked);
  $("#tl-key-band").hidden = !sel;
  tlView.selectAll("rect.tl-band").data(sel ? [sel] : []).join((enter) => enter.insert("rect", ":first-child")).attr("class", "tl-band")
    .attr("x", (l) => x(l.born)).attr("width", (l) => Math.max(2, x(l.end) - x(l.born))).attr("y", TL.axis).attr("height", height - TL.axis);
  tlView.selectAll("line.tl-grid").data(years).join((enter) => enter.insert("line", "g.tl-row")).attr("class", "tl-grid")
    .attr("x1", x).attr("x2", x).attr("y1", TL.axis).attr("y2", height);

  const rows = tlView.selectAll("g.tl-row").data(lives, (l) => l.id).join((enter) => {
    const g = enter.append("g").attr("class", "tl-row").attr("tabindex", 0).attr("role", "button");
    g.append("rect").attr("class", "hit");
    g.append("text").attr("class", "tl-name").attr("x", 12).attr("dy", "0.35em");
    g.append("line").attr("class", "tl-guess");
    g.append("rect").attr("class", "tl-bar").attr("rx", 3);
    g.append("circle").attr("class", "tl-born").attr("r", 4.5);
    g.append("g").attr("class", "tl-marriages");
    g.append("circle").attr("class", "tl-died").attr("r", 4.5);
    g.append("title");
    g.on("click", (e, l) => onNodeClick(e, l.id))
      .on("dblclick", (e, l) => { e.preventDefault(); setFocus(l.id); })
      .on("keydown", (e, l) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onNodeClick(e, l.id); } });
    return g;
  }).order();
  rows.attr("transform", (l, i) => `translate(0,${TL.axis + i * TL.row})`)
    .classed("focus", (l) => l.id === S.focus)
    .classed("selected", (l) => l.id === S.selected)
    .classed("lineage", marked)
    .classed("dim", (l) => (hasPath ? !pathIds.has(l.id) : !!sel && !overlap(sel, l) && !related(l)));
  const mid = stacked ? 27 : TL.row / 2; // of the bar
  rows.select("rect.hit").attr("width", width).attr("height", TL.row);
  rows.select(".tl-name").attr("y", stacked ? 12 : mid).text((l) => truncate(name(l.id), 13, stacked ? width - 24 : labelW - 16, l.id === S.selected ? 650 : 400));
  rows.select(".tl-bar").attr("x", (l) => x(l.born)).attr("width", (l) => Math.max(1, x(l.known) - x(l.born))).attr("y", mid - TL.bar / 2).attr("height", TL.bar);
  rows.select(".tl-guess").attr("x1", (l) => x(l.known)).attr("x2", (l) => x(l.end)).attr("y1", mid).attr("y2", mid)
    .attr("display", (l) => (l.end > l.known ? null : "none"));
  rows.select(".tl-born").attr("cx", (l) => x(l.born)).attr("cy", mid).classed("approx", (l) => l.bornApprox);
  rows.select(".tl-died").attr("cx", (l) => x(l.end)).attr("cy", mid).classed("approx", (l) => l.diedApprox)
    .attr("display", (l) => (l.status === "died" ? null : "none"));
  rows.select(".tl-marriages").selectAll("path").data((l) => l.marriages).join("path").attr("class", "tl-married")
    .attr("d", "M0,-5.5L5.5,0L0,5.5L-5.5,0Z").attr("transform", (m) => `translate(${x(m.at)},${mid})`);
  rows.attr("aria-label", lifeText).select("title").text((l) => lifeText(l) + "\n(double-click to focus)");

  const n = undated.length;
  $("#tl-missing").hidden = !n;
  $("#tl-missing").textContent = `${n} without a birth year`;
  const note = $("#tl-undated"), open = $("details", note)?.open;
  note.innerHTML = n ? `<details${open ? " open" : ""}><summary>${n} ${n === 1 ? "person" : "people"} shown on the tree ${n === 1 ? "has" : "have"} no birth year</summary><p>${undated.map(nameLink).join(", ")}</p></details>` : "";
}

/** "Queen Elizabeth II · born 21 Apr 1926 · married Prince Philip, 20 Nov 1947 · died 8 Sep 2022" */
function lifeText(l) {
  const p = S.family.people.get(l.id);
  const weddings = l.marriages.map(({ rel }) => {
    const r = S.family.relationships[rel];
    const to = r.partners.filter((id) => id !== l.id).map(name).join(" & ");
    return `married ${to ? to + ", " : ""}${formatDate(r.extra.married)}`;
  });
  const end = p.died ? `died ${formatDate(p.died)}` : l.status === "living" ? "" : "death date unknown";
  return [name(l.id), `born ${formatDate(p.born)}`, ...weddings, end].filter(Boolean).join(" · ");
}

function scrollToRow(id) {
  const i = tlRows.findIndex((l) => l.id === id);
  if (i < 0) return;
  const top = TL.axis + i * TL.row;
  if (top > tlScroll.scrollTop + TL.axis && top + TL.row < tlScroll.scrollTop + tlScroll.clientHeight - 100) return; // in sight, clear of the summary line
  tlScroll.scrollTo({ top: top - tlScroll.clientHeight / 2, behavior: motion ? "smooth" : "auto" });
}

function setPicture(picture) {
  S.picture = picture;
  document.body.classList.toggle("show-timeline", picture === "timeline");
  for (const b of $$("#picture button")) b.setAttribute("aria-checked", String(b.dataset.picture === picture));
  drawTimeline();
  renderToolbar();
  if (S.selected) centerOn(S.selected);
}
$("#picture").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-picture]");
  if (b) setPicture(b.dataset.picture);
});
$("#tl-missing").onclick = () => {
  $("#tl-undated details").open = true;
  tlScroll.scrollTo({ top: tlSvg.node().getBoundingClientRect().height - TL.axis, behavior: motion ? "smooth" : "auto" });
};
$("#tl-undated").addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]");
  if (go) { e.preventDefault(); select(go.dataset.go); }
});
new ResizeObserver(() => drawTimeline()).observe(tlScroll);

// ---------------------------------------------------------------------------
// Actions

function refresh(opts = {}) {
  render(opts);
  renderToolbar();
  renderSide();
}

/** Lay the current view out afresh, as if it had been shown from scratch. */
function tidyLayout() {
  if (S.layout?.tidy) return;
  refresh({ tidy: true });
  toast("Layout tidied");
}

function setFocus(id, { frame = "auto" } = {}) {
  if (!S.family.people.has(id)) return;
  S.focus = id;
  S.selected = id;
  resetRevealed();
  S.hidden.delete(id);
  refresh({ frame });
}

/** Clear the focus: everyone is shown and nobody's family gets layout priority. */
function clearFocus() {
  S.focus = null;
  resetRevealed();
  refresh({ frame: "fit" });
  toast("Focus cleared — showing everyone");
}

/**
 * The person to fall back on when there's no focus: the focus the page was opened
 * with (from the URL), if it's this file and config; otherwise the config's origin.
 */
function defaultFocus() {
  const v = S.initialView;
  if (v && v.fileName === S.fileName && v.configName === S.configName && v.focus && S.family.people.has(v.focus)) return v.focus;
  return resolvedConfig().focus;
}

/**
 * Start the view afresh from config `name` (null = the default config): its
 * origin as the focus, its view and degrees, and how far partners and siblings
 * count as. Clears whatever was hidden, collapsed or revealed. Doesn't redraw.
 */
function applyConfigView(name) {
  S.configName = name;
  const c = resolvedConfig();
  Object.assign(S, { focus: c.focus, selected: c.focus, mode: c.mode, degree: c.degree, partnerCost: c.partnerCost, siblingCost: c.siblingCost,
    showDates: c.showDates, badges: c.badges, lineage: c.lineage, unnamed: c.unnamed, englishFirst: c.englishFirst });
  relabel(); // the names and years on boxes may have changed
  Object.assign(S, { hidden: new Set(), hiddenAnc: new Set(), stopAt: new Set(), path: null, ancestry: null, selRel: null, addMode: null });
  resetRevealed();
  expandAll(c.expand);
  syncViewControls();
}

/** After a setting changes what people are called: forget cached box labels and rename the Relationship tab's picks. */
function relabel() {
  labelCache.clear();
  for (const picker of [relPickA, relPickB]) if (picker.id) picker.set(S.family.people.has(picker.id) ? picker.id : null);
}

/**
 * Open the badges of `ids`, in order, as if each were clicked. Someone revealed
 * by a later badge is opened once they're in view; anyone never in view is skipped.
 */
function expandAll(ids) {
  let pending = ids.filter((id) => S.family.people.has(id));
  while (pending.length) {
    S.visible = computeVisible();
    const now = pending.filter((id) => S.visible.has(id));
    if (!now.length) break;
    for (const id of now) {
      S.visible = computeVisible();
      revealFrom(id);
    }
    pending = pending.filter((id) => !now.includes(id));
  }
}

function switchConfig(name) {
  applyConfigView(name);
  refresh({ frame: "fit", tidy: true });
  toast(`Showing the ${configLabel()} view`);
}

/**
 * People the config expands whose badge applies to the view: open, or at least
 * shown. (Someone not in view has nothing to reveal, so isn't missing.)
 */
function configExpandInView(c = resolvedConfig()) {
  return c.expand.filter((id) => S.expanded.has(id) || S.visible.has(id));
}

/** Whether the view has moved away from what the active config describes (see saveViewToConfig). */
function viewDiffersFromConfig() {
  const c = resolvedConfig();
  const saved = M.viewToConfig(c);
  const now = M.viewToConfig(S);
  const expand = configExpandInView(c);
  return !S.focus || ["origin", ...Object.keys(saved)].some((k) => now[k] !== saved[k]) || S.hidden.size > 0 || S.stopAt.size > 0
    || expand.length !== S.expanded.size || expand.some((id) => !S.expanded.has(id));
}

/**
 * The view as config fields, on top of config `base`: focus, view, degrees and
 * steps, open badges as `expand`, and people hidden or collapsed here added to
 * skipVisit / skipExpansion.
 */
function viewConfigFields(base) {
  const had = base.expand ?? [];
  // Keep, in their order, people the config expands who aren't in view now
  const expand = [...had.filter((id) => S.expanded.has(id) || !S.visible.has(id)), ...[...S.expanded.keys()].filter((id) => !had.includes(id))];
  const union = (list, more) => (more.size ? [...new Set([...(list ?? []), ...more])] : list);
  const fields = M.viewToConfig(S);
  // Left unset, editors and viewers each get their own default
  if (base.unnamed === undefined && S.unnamed === M.CONFIG_FIELDS.unnamed.fallback(S.family, { editable: S.fullEdit })) fields.unnamed = null;
  if (base.englishFirst === undefined && !S.englishFirst) fields.englishFirst = null;
  return {
    ...fields,
    expand: expand.length ? expand : null,
    skipExpansion: union(base.skipExpansion, S.stopAt),
    skipVisit: union(base.skipVisit, S.hidden),
  };
}

/** Save the view to the active config (see viewConfigFields). */
function saveViewToConfig() {
  mutate((f) => {
    const c = M.getConfig(f, S.configName);
    M.setConfigFields(c, viewConfigFields(c));
    S.hidden.clear();
    S.stopAt.clear();
  });
  toast(`Saved to the ${configLabel()} view`);
}

/** Save the view as a new config, and switch to it. */
function newConfigFromView() {
  const name = M.uniqueConfigName(S.family, "view");
  mutate((f) => {
    M.addConfig(f, name, viewConfigFields(M.getConfig(f, S.configName)));
    S.configName = name;
    S.hidden.clear();
    S.stopAt.clear();
  });
  toast(`Saved as a new view — give it a name`);
  setTimeout(() => $("#cfg-name")?.select(), 50);
}

/** Degree / mode controls need a focus; borrow the selection or the default focus. */
function ensureFocus() {
  if (S.focus) return;
  S.focus = (S.selected && S.family.people.has(S.selected) ? S.selected : null) ?? defaultFocus();
}

function select(id, { center = false } = {}) {
  commitField();
  S.selected = id;
  S.selRel = null;
  S.addMode = null;
  if (S.tab !== "person" && S.tab !== "relate" && S.tab !== "outline") setTab("person");
  refresh();
  if (center) centerOn(id);
}

function goTo(id) {
  commitField();
  if (!S.visible.has(id)) {
    if (S.hidden.has(id)) S.hidden.delete(id);
    S.extra.add(id);
    // If they're far away, re-focus on them instead of dragging the whole path in.
    if (!computeVisible().has(id) || S.degree !== Infinity) { setFocus(id); flash(id); return; }
  }
  S.selected = id;
  setTab("person");
  refresh();
  centerOn(id);
  flash(id);
}

function resetRevealed() {
  S.extra.clear();
  S.expanded.clear();
}

/** Badge "+N": reveal this person's hidden parents, partners and children (and siblings, if 1 step). */
function expand(id) {
  S.anchor = id;
  revealFrom(id);
  refresh();
}
function revealFrom(id) {
  const revealed = new Set(S.expanded.get(id));
  for (const r of revealable(id)) {
    S.extra.add(r);
    revealed.add(r);
  }
  S.extra.add(id);
  S.expanded.set(id, revealed);
}

/** Badge "−": hide again whoever this person's badge revealed (and what they revealed in turn). */
function collapse(id) {
  S.anchor ??= id; // collapse() recurses; keep the person that was clicked
  const revealed = S.expanded.get(id) ?? new Set();
  S.expanded.delete(id);
  const stillWanted = (r) => [...S.expanded.values()].some((set) => set.has(r));
  for (const r of revealed) {
    if (stillWanted(r) || r === S.focus) continue;
    if (S.expanded.has(r)) collapse(r);
    S.extra.delete(r);
    if (S.selected === r) S.selected = id;
  }
  refresh();
}

function onNodeClick(e, id) {
  if (S.tab === "relate") {
    if (e.shiftKey) relPickA.set(id);
    else relPickB.set(id);
    S.selected = id;
    updateRelate();
    return;
  }
  select(id);
  // On larger screens, picking someone opens a closed side panel so their details are
  // discoverable. Phones keep the panel closed (it would take half the tree's space); ☰ opens it.
  if (document.body.classList.contains("side-closed") && !window.matchMedia?.("(max-width: 820px)").matches) openSide();
}

/** Back to the view the page opened with (or the config's view if another file or config is open). */
function resetView() {
  const v = S.initialView;
  const same = v && v.fileName === S.fileName && v.configName === S.configName && S.family.people.has(v.focus);
  applyConfigView(S.configName);
  if (same) {
    Object.assign(S, { focus: v.focus, mode: v.mode, degree: v.degree, selected: v.selected, partnerCost: v.partnerCost, siblingCost: v.siblingCost,
      showDates: v.showDates, badges: v.badges, lineage: v.lineage, unnamed: v.unnamed, englishFirst: v.englishFirst });
    relabel();
    S.hiddenAnc = new Set(v.hiddenAnc);
    S.stopAt = new Set(v.stopAt);
    syncViewControls();
  }
  $("#search").value = "";
  searchPicker.id = null;
  pop.hidden = true;
  refresh({ frame: "fit", tidy: true });
  toast("View reset");
}

function clearPath() {
  if (!S.path && !S.ancestry && !S.selRel) return;
  S.path = null;
  S.ancestry = null;
  if (S.selRel) { S.selRel = null; refresh(); return; }
  render();
  if (S.tab === "relate") updateRelate();
}

/** Tap a line: select that partnership (or single-parent family). */
function selectRel(ri) {
  commitField();
  const r = S.family.relationships[ri];
  if (!r) return;
  S.selRel = r;
  S.selected = null;
  S.path = null;
  S.ancestry = null;
  S.addMode = null;
  setTab("person");
  refresh();
}

function relLabel(r) {
  return r.partners.length ? r.partners.map(name).join(" & ") : "Siblings with no parents listed";
}
function relTitle(ri) {
  const r = S.family.relationships[ri];
  return r ? `${relLabel(r)}${r.partners.length > 1 && r.current === false ? " (former)" : ""}${r.extra.speculative ? " (speculative)" : ""} — click to select` : "";
}

/** A message about an edit made just now gets an Undo button. */
function toast(msg) {
  const t = $("#toast");
  const undoable = S.canEdit && justEdited;
  t.textContent = msg;
  if (undoable) {
    const b = document.createElement("button");
    b.textContent = "Undo";
    b.onclick = () => { hideToast(); undo(); };
    t.append(b);
  }
  t.classList.toggle("has-undo", undoable);
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(hideToast, undoable ? 6000 : 2200);
}
function hideToast() {
  clearTimeout(toast.t);
  $("#toast").classList.remove("show", "has-undo");
}
let justEdited = false; // true until the current event is done, for toast()
function noteEdit() {
  if (!S.canEdit) return;
  justEdited = true;
  setTimeout(() => { justEdited = false; });
  toast("Changed"); // callers with something better to say replace it straight away
}

/** Markup only shown when editing is allowed. */
const ED = (html) => (S.editable ? html : "");

/** Apply an edit with undo support. */
/** With `reapply`, the view starts afresh from the active config afterwards (an edit to it). */
function mutate(fn, { reveal = [], reapply = false } = {}) {
  if (!S.editable) return;
  S.history.push(snap());
  if (S.history.length > 200) S.history.shift();
  S.future = [];
  const result = fn(S.family);
  afterFamilyChange();
  for (const id of reveal) if (id && S.family.people.has(id)) S.extra.add(id);
  S.dirty = true;
  saveDraft();
  if (reapply) {
    applyConfigView(S.configName);
    refresh({ frame: "fit", tidy: true });
  } else refresh();
  noteEdit();
  return result;
}

function afterFamilyChange() {
  S.famVersion = (S.famVersion ?? 0) + 1;
  S.idx = M.buildIndex(S.family);
  labelCache.clear();
  const has = (id) => id && S.family.people.has(id);
  if (S.focus && !has(S.focus)) S.focus = defaultFocus();
  if (!has(S.selected)) S.selected = null;
  for (const set of [S.hidden, S.extra]) for (const id of set) if (!has(id)) set.delete(id);
  if (S.path && !S.path.every((p) => has(p.id))) S.path = null;
  if (S.ancestry && ![...S.ancestry.ids].every(has)) S.ancestry = null;
  if (S.selRel && !S.family.relationships.includes(S.selRel)) S.selRel = null;
  if (S.configName != null && !S.family.configs.has(S.configName)) S.configName = S.family.defaultConfig;
  if (!S.yamlDirty) S.yamlStale = true;
}

/** Undo entries capture the view too, so undoing a delete brings the person back into view. */
function snap() {
  return { family: M.cloneFamily(S.family), configName: S.configName, focus: S.focus, selected: S.selected, extra: new Set(S.extra) };
}
function restoreSnap(s) {
  S.family = s.family;
  S.configName = s.configName;
  S.focus = s.focus;
  S.selected = s.selected;
  S.extra = new Set(s.extra);
  S.expanded = new Map();
}

function undo() {
  commitField();
  if (!S.canEdit || !S.history.length) return;
  S.future.push(snap());
  restoreSnap(S.history.pop());
  afterFamilyChange();
  S.dirty = hasUnexported();
  saveDraft();
  refresh();
  toast("Undone");
}
function redo() {
  commitField();
  if (!S.canEdit || !S.future.length) return;
  S.history.push(snap());
  restoreSnap(S.future.pop());
  afterFamilyChange();
  S.dirty = hasUnexported();
  saveDraft();
  refresh();
  toast("Redone");
}

// ---------------------------------------------------------------------------
// Loading / saving

function loadText(text, fileName, { fromDraft = false } = {}) {
  let raw;
  try {
    raw = jsyaml.load(text);
  } catch (err) {
    toast("Couldn’t parse YAML");
    showBanner(`<span>Couldn’t parse <b>${esc(fileName)}</b>: ${esc(err.message.split("\n")[0])}</span>`, [["Dismiss", hideBanner]]);
    return false;
  }
  const { family, warnings } = M.normalize(raw);
  S.family = family;
  S.warnings = warnings;
  S.fileName = fileName;
  S.fileParam = null;
  saveTo = null; // set again by setupSave for a file the host can save
  updateSubmitUi();
  S.history = [];
  S.future = [];
  S.collapsed.clear();
  S.dirty = fromDraft;
  S.unexportedDismissed = false;
  S.yamlDirty = false;
  afterFamilyChange();
  applyConfigView(family.defaultConfig);
  S.prevPos = new Map();
  S.layout = null; // a new file starts from a tidy layout
  // While booting, a stored draft stays until its Restore/Discard question is answered.
  if (!fromDraft && !S.booting) { localStorageSafe.remove(DRAFT_KEY); settleDraft(); }
  if (!fromDraft || S.baseline == null) { S.baseline = currentYaml(); baselineFile = fileName; baselineBase = null; }
  updateUnexported();
  refresh();
  requestAnimationFrame(() => frameView("fit"));
  relPickA.set(S.focus);
  relPickB.set(null);
  return true;
}

async function loadUrl(url, label) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    if (loadText(await res.text(), label ?? url.split("/").pop())) {
      S.fileParam = url.startsWith("examples/") ? url.slice("examples/".length) : url;
      syncUrl();
      if (url.startsWith("examples/")) saveReady = setupSave(S.fileName);
    }
  } catch (err) {
    toast("Couldn’t load " + url);
    showBanner(`<span>Couldn’t load <code>${esc(url)}</code> (${esc(err.message)}). Serve the repo root over HTTP, or use <b>Open…</b>.</span>`, [["Dismiss", hideBanner]]);
  }
}

async function discoverExamples() {
  const sel = $("#file-select");
  let files = [];
  // A list file, examples/index.json, works on any static host. Entries are file
  // names, or {"file": "a.yaml", "title": "Shown instead of the file name"}.
  try {
    const res = await fetch("examples/index.json");
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) {
        for (const e of list) {
          const f = typeof e === "string" ? e : e && typeof e.file === "string" ? e.file : null;
          if (!f || !/\.ya?ml$/i.test(f)) continue;
          files.push(f);
          if (e && typeof e.title === "string" && e.title.trim()) fileTitles.set(f, e.title.trim());
          // {"save": {"url": "/api/save", "base": "<commit>"}}: the host can save edits (see README, Saving to the host)
          if (e && e.save && typeof e.save.url === "string") {
            fileSaves.set(f, { url: new URL(e.save.url, res.url).href, base: typeof e.save.base === "string" ? e.save.base : null });
          }
        }
      }
    }
  } catch { /* no list file */ }
  // Otherwise read the server's directory listing (python serve.py provides one).
  if (!files.length) {
    try {
      const res = await fetch("examples/");
      if (res.ok) {
        const html = await res.text();
        files = [...html.matchAll(/href="([^"?#]+\.ya?ml)"/gi)].map((m) => decodeURIComponent(m[1].split("/").pop()));
      }
    } catch { /* directory listing unavailable */ }
  }
  if (!files.length) files = ["example.yaml"];
  files = [...new Set(files)].sort();
  sel.innerHTML = `<option value="" disabled>Examples</option>` + files.map((f) => `<option value="${esc(f)}">${esc(fileTitles.get(f) ?? f)}</option>`).join("");
  // Nothing to choose between with a single file (e.g. a hosted family site): hide the menu.
  sel.hidden = files.length < 2;
  onlyFile = files.length === 1 ? files[0] : null;
  return files;
}

/** The file, when the host has just one: links needn't name it (see syncUrl). */
let onlyFile = null;

/** Display titles from examples/index.json, by file name. */
const fileTitles = new Map();
const fileTitle = () => fileTitles.get(S.fileName) ?? S.fileName;

// ---------------------------------------------------------------------------
// Saving to the host
//
// When examples/index.json gives a file a `save` address, the host can take edits
// back. The viewer asks it (GET <url>?file=…) whether this person may submit, and
// if so offers Submit changes beside Export. Submitting POSTs
// {file, base, yaml, note}; `base` is the version the edits started from, so the
// host can refuse them if someone else saved first. Answers, by status:
//   200 {commit, message?}         saved; `commit` becomes the new base
//   403                            this person may not submit
//   409                            the file changed since it was opened
//   other {message?}               any other error
const fileSaves = new Map();
/** The open file's save address, once the host has said this person may submit. */
let saveTo = null; // { file, url, base, busy }
let saveReady = null; // settles once the host has answered for the opened file
let askEdit = false; // opened for viewing: offer editing if the host takes this person's edits
let onPhone = false; // a small screen when the page opened
let baselineFile = null, baselineBase = null; // the file S.baseline is, and the host's version of it
/** A file of the person's own (opened, dropped or not saved by the host): on a computer they can edit and export it. */
function offerLocalEdit() {
  if (askEdit && !onPhone) { S.canEdit = true; renderEditBar(); }
}

async function setupSave(file, base) {
  saveTo = null;
  updateSubmitUi();
  const s = fileSaves.get(file);
  if (!s) { offerLocalEdit(); return; }
  if (!base) baselineBase = s.base;
  if (!(S.canEdit || askEdit)) return;
  try {
    const u = new URL(s.url);
    u.searchParams.set("file", file);
    const res = await fetch(u, { credentials: "same-origin", headers: { Accept: "application/json" } });
    const ok = res.ok && (await res.json())?.submit === true;
    if (ok && S.fileName === file) saveTo = { file, url: s.url, base: base ?? s.base, busy: false };
    if (saveTo && askEdit) { S.canEdit = true; renderEditBar(); }
    if (saveTo && S.dirty) saveDraft(); // edited before the answer came: record the base too
  } catch { /* the host can't take edits now: Export still works */ }
  updateSubmitUi();
}

function updateSubmitUi() {
  const can = !!saveTo && S.fileName === saveTo.file;
  $("#submit-btn").hidden = !can;
  $("#unexported-submit").hidden = !can;
  $("#unexported-btn").hidden = can; // still in Options
  $("#unexported-text").textContent = can
    ? "Your changes are only on this device until you submit them."
    : "Your changes are only saved on this device. Export them to keep them.";
}

function openSubmit() {
  commitField();
  closeMenu();
  if (!saveTo || saveTo.busy) return;
  if (!hasUnexported() && !S.dirty) { toast("No changes to submit"); return; }
  showBanner(`<label class="submit-note">Submit your changes? <input id="submit-note-input" type="text" maxlength="300" placeholder="Note (optional), e.g. where it’s from" /></label>`, [
    ["Submit", () => submitChanges($("#submit-note-input").value), "primary"],
    ["Cancel", hideBanner],
  ]);
  const input = $("#submit-note-input");
  input.focus();
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); submitChanges(input.value); }
    if (e.key === "Escape") { e.stopPropagation(); hideBanner(); }
  });
}

async function submitChanges(note) {
  if (!saveTo || saveTo.busy) return;
  const to = saveTo, yaml = currentYaml();
  to.busy = true;
  showBanner(`<span>Submitting…</span>`);
  let res, body = {};
  try {
    res = await fetch(to.url, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ file: to.file, base: to.base, yaml, note: String(note ?? "").trim() }),
    });
    body = await res.json().catch(() => ({}));
  } catch (err) {
    res = null;
    body = { message: "Couldn’t reach the site. Check the connection and try again." };
  } finally {
    to.busy = false;
  }
  const msg = typeof body.message === "string" ? body.message : "";
  if (res?.ok && typeof body.commit === "string") {
    to.base = body.commit;
    S.baseline = yaml; // what the host has now, and what Discard goes back to
    baselineFile = to.file;
    baselineBase = body.commit;
    if (currentYaml() === yaml) {
      S.dirty = false;
      localStorageSafe.remove(DRAFT_KEY);
    } else saveDraft(); // edited while it was sending: keep the newer edits as a draft
    updateUnexported();
    refresh();
    showBanner(`<span>Saved.${msg ? " " + esc(msg) : ""}</span>`, [["OK", hideBanner]]);
    toast("Changes submitted");
  } else if (res?.status === 409) {
    showBanner(`<span>${esc(msg || "Someone else saved changes since you opened this tree, so yours weren’t saved.")} Export your edits to keep a copy, then load the latest version and make them again.</span>`, [
      ["Export YAML", () => exportYaml(), "primary"],
      ["Load latest (drops your edits)", () => { localStorageSafe.remove(DRAFT_KEY); leaving = true; location.reload(); }],
      ["Dismiss", hideBanner],
    ]);
  } else if (res?.status === 403) {
    saveTo = null;
    updateSubmitUi();
    showBanner(`<span>${esc(msg || "You can’t submit changes to this tree.")} Export them instead to keep them.</span>`, [["Export YAML", () => { hideBanner(); exportYaml(); }, "primary"], ["Dismiss", hideBanner]]);
  } else {
    showBanner(`<span>Your changes weren’t saved: ${esc(msg || (res ? `the site answered ${res.status}` : "unknown error"))}. They’re still here; try again or export them.</span>`, [
      ["Try again", () => openSubmit(), "primary"], ["Dismiss", hideBanner],
    ]);
  }
}

function currentYaml() {
  return M.toYaml(S.family, jsyaml.dump);
}

function exportBaseName() {
  return S.fileName.replace(/(\.edited)?\.ya?ml$/i, "") + (S.dirty ? ".edited" : "");
}

function download(blob, fileName) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Downloaded ${fileName}`);
}

function exportYaml() {
  download(new Blob([currentYaml()], { type: "text/yaml" }), exportBaseName() + ".yaml");
  // Where the host can take edits, they stay "unsaved" until submitted, even once exported.
  if (!saveTo) S.baseline = currentYaml();
  updateUnexported();
}

// Presentation properties copied from the live tree onto the exported copy, so
// the PNG matches what's on screen (CSS variables, theme, highlights) without
// the stylesheet.
const PNG_STYLE_PROPS = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray",
  "stroke-linecap", "stroke-linejoin", "opacity", "visibility", "display",
  "font-family", "font-size", "font-weight", "font-style", "font-variant-numeric",
  "letter-spacing", "text-anchor", "dominant-baseline",
];
// Classes that show the focus and current selection (path, lineage, ring), left out of the PNG.
const PNG_SELECTION_CLASSES = ["focus", "has-path", "on-path", "lineage", "selected", "flash", "dim"];
const PNG_MAX_PIXELS = 16e6, PNG_MAX_SIDE = 16000, PNG_SCALE = 2, PNG_PAD = 24;

// Render the whole tree as currently shown (every visible person, not just the
// part in view) to a PNG.
async function exportPng() {
  const src = (S.picture === "timeline" ? tlView : view).node();
  if (!S.layout?.nodes.length || (S.picture === "timeline" && !tlRows.length)) { toast("Nothing to export"); return; }
  const clone = src.cloneNode(true);
  clone.removeAttribute("transform");
  const srcEls = [src, ...src.querySelectorAll("*")];
  const cloneEls = [clone, ...clone.querySelectorAll("*")];
  // Export as if nothing were focused or selected and without the web-only badges: drop
  // selection highlights and hide badges while measuring and reading styles,
  // then put everything back (synchronously, so nothing repaints).
  const stripped = srcEls.map((el) => {
    const had = PNG_SELECTION_CLASSES.filter((c) => el.classList?.contains(c));
    if (had.length) el.classList.remove(...had);
    return had;
  });
  const badges = [...src.querySelectorAll(".badge")];
  badges.forEach((b) => { b.style.display = "none"; });
  let bb;
  try {
    bb = src.getBBox();
    srcEls.forEach((el, i) => {
      const cs = getComputedStyle(el);
      const out = cloneEls[i];
      out.removeAttribute("class");
      out.setAttribute("style", PNG_STYLE_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";"));
    });
  } finally {
    badges.forEach((b) => { b.style.display = ""; });
    srcEls.forEach((el, i) => { if (stripped[i].length) el.classList.add(...stripped[i]); });
  }
  const x = bb.x - PNG_PAD, y = bb.y - PNG_PAD, w = bb.width + PNG_PAD * 2, h = bb.height + PNG_PAD * 2;
  // Drop click targets, tooltips and badges: they're only useful on the web.
  srcEls.forEach((el, i) => {
    if (el.classList?.contains("hit") || el.classList?.contains("badge") || el.classList?.contains("tl-band") || el.tagName === "title") cloneEls[i].remove();
  });

  const bg = getComputedStyle($("#stage")).backgroundColor;
  const NS = "http://www.w3.org/2000/svg";
  const out = document.createElementNS(NS, "svg");
  out.setAttribute("xmlns", NS);
  out.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
  out.setAttribute("width", w);
  out.setAttribute("height", h);
  const rect = document.createElementNS(NS, "rect");
  Object.entries({ x, y, width: w, height: h, fill: bg }).forEach(([k, v]) => rect.setAttribute(k, v));
  out.append(rect, clone);

  const scale = Math.min(PNG_SCALE, Math.sqrt(PNG_MAX_PIXELS / (w * h)), PNG_MAX_SIDE / w, PNG_MAX_SIDE / h);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);

  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(out)], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  } catch {
    toast("Couldn't render the PNG");
    return;
  } finally {
    URL.revokeObjectURL(url);
  }
  canvas.toBlob((blob) => {
    if (blob) download(blob, exportBaseName() + ".png");
    else toast("Couldn't render the PNG");
  }, "image/png");
}

/** True if exporting now would produce something different from what was loaded or last exported. */
function hasUnexported() {
  return S.canEdit && S.family && S.baseline != null && currentYaml() !== S.baseline;
}
function updateUnexported() {
  const on = hasUnexported();
  document.body.classList.toggle("unexported", on);
  $("#unexported").hidden = !on || S.unexportedDismissed;
}
// Leaving with changes that were never exported: the browser shows its own "Leave site?" prompt.
// (Mobile Safari mostly ignores this; the reminder bar covers phones.)
let leaving = false; // set when the page reloads on purpose (Load latest)
window.addEventListener("beforeunload", (e) => {
  if (!leaving && hasUnexported()) { e.preventDefault(); e.returnValue = ""; }
});

const localStorageSafe = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
/** Edits from an earlier visit, waiting for Restore or Discard. Editing is off meanwhile, so new edits can't replace them. */
let pendingDraft = null;
function settleDraft() {
  if (!pendingDraft) return;
  pendingDraft = null;
  hideBanner();
  if (S.fullEdit) setEditing(true);
}
function askDraft(draft) {
  pendingDraft = draft;
  setEditing(false);
  const ago = Math.round((Date.now() - draft.savedAt) / 60000);
  showBanner(`<span>Unsaved edits to <b>${esc(fileTitles.get(draft.fileName) ?? draft.fileName)}</b> from ${ago < 1 ? "just now" : ago < 120 ? ago + " min ago" : Math.round(ago / 60) + " h ago"}.</span>`, [
    ["Restore", () => {
      settleDraft();
      if (!loadText(draft.yaml, draft.fileName, { fromDraft: true })) return;
      if (draft.base) setupSave(draft.fileName, draft.base);
      resetView(); // the view the page opened with, not the file's default
      toast("Edits restored");
    }, "primary"],
    ["Discard", () => { settleDraft(); localStorageSafe.remove(DRAFT_KEY); }],
  ]);
}
// Phones drop background tabs: keep what's typed in a field that hasn't been left yet.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") commitField(); });
window.addEventListener("pagehide", () => commitField());

/** Go back to the tree as it was opened, or as last submitted or exported. */
function discardChanges() {
  commitField();
  if (baselineFile !== S.fileName) { // a restored draft of another file: nothing here to go back to
    localStorageSafe.remove(DRAFT_KEY);
    leaving = true;
    location.reload();
    return;
  }
  S.history.push(snap());
  S.future = [];
  S.family = M.normalize(jsyaml.load(S.baseline)).family;
  S.addMode = null;
  // Restored edits may have started from an older version than the one now shown.
  // Undoing back to them would let them replace the newer one, so that ends here.
  const older = saveTo && baselineBase && saveTo.base !== baselineBase;
  if (older) { saveTo.base = baselineBase; S.history = []; }
  afterFamilyChange();
  S.dirty = false;
  saveDraft();
  refresh();
  if (!older) noteEdit();
  toast("Changes discarded");
}

function saveDraft() {
  if (!hasUnexported()) { localStorageSafe.remove(DRAFT_KEY); updateUnexported(); return; }
  // `base`: the host's version the edits started from, so a restored draft can't overwrite newer changes
  localStorageSafe.set(DRAFT_KEY, { fileName: S.fileName, yaml: currentYaml(), savedAt: Date.now(), base: saveTo?.file === S.fileName ? saveTo.base : undefined });
  updateUnexported();
}

function showBanner(html, buttons = []) {
  const b = $("#banner");
  b.innerHTML = html;
  for (const [text, fn, cls] of buttons) {
    const btn = document.createElement("button");
    btn.textContent = text;
    if (cls) btn.className = cls;
    btn.onclick = fn;
    b.append(btn);
  }
  b.hidden = false;
  document.body.classList.add("has-banner"); // the banner takes the unexported bar's place
}
function hideBanner() { $("#banner").hidden = true; document.body.classList.remove("has-banner"); }

// ---------------------------------------------------------------------------
// Search + pickers (shared dropdown)

const fold = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
function searchPeople(q, limit = 12) {
  q = fold(q).trim();
  if (!q) return [];
  const toks = q.split(/\s+/);
  const out = [];
  for (const [id, p] of S.family.people) {
    const hay = fold(`${p.name ?? ""} ${p.fullName ?? ""} ${p.secondaryName ?? ""} ${p.maidenName ?? ""} ${p.previousName ?? ""} ${id}`);
    if (!toks.every((t) => hay.includes(t))) continue;
    const nm = fold(namesOf(p).name || id);
    const score = nm.startsWith(q) ? 0 : nm.split(/\s+/).some((w) => w.startsWith(toks[0])) ? 1 : fold(id).includes(q) ? 3 : 2;
    out.push({ id, score });
  }
  out.sort((a, b) => a.score - b.score || name(a.id).localeCompare(name(b.id)));
  return out.slice(0, limit).map((o) => o.id);
}

const pop = $("#picker-pop");
let popOwner = null;
function makePicker(input, { onPick, placeholderEmpty = "No matches" } = {}) {
  let results = [], active = 0;
  const api = {
    id: null,
    set(id) {
      api.id = id;
      input.value = id ? name(id) : "";
    },
  };
  const draw = () => {
    const r = input.getBoundingClientRect();
    pop.style.left = r.left + "px";
    pop.style.top = r.bottom + 4 + "px";
    pop.style.width = Math.max(r.width, 260) + "px";
    pop.innerHTML = results.length
      ? results.map((id, i) => {
          const { secondary } = namesOf(S.family.people.get(id));
          const where = !S.visible.has(id) ? " · not in view" : "";
          return `<li data-id="${esc(id)}" class="${i === active ? "active" : ""}"><span>${esc(name(id))}</span><span class="meta">${esc(secondary ? secondary + " · " : "")}${esc(id)}${where}</span></li>`;
        }).join("")
      : `<li class="none">${placeholderEmpty}</li>`;
    pop.hidden = false;
    popOwner = api;
  };
  const close = () => { if (popOwner === api) { pop.hidden = true; popOwner = null; } };
  const pick = (id) => {
    api.set(id);
    close();
    onPick?.(id);
  };
  api.pick = pick;
  input.addEventListener("input", () => {
    results = searchPeople(input.value);
    active = 0;
    if (input.value.trim()) draw(); else close();
  });
  input.addEventListener("focus", () => { if (api.id) input.select(); });
  input.addEventListener("keydown", (e) => {
    if (pop.hidden || popOwner !== api) {
      if (e.key === "Escape") input.blur();
      return;
    }
    if (e.key === "ArrowDown") { active = Math.min(active + 1, results.length - 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { active = Math.max(active - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === "Enter") { if (results[active]) pick(results[active]); e.preventDefault(); }
    else if (e.key === "Escape") { close(); input.blur(); }
  });
  input.addEventListener("blur", () => setTimeout(() => {
    close();
    if (api.id) input.value = name(api.id);
  }, 150));
  return api;
}
pop.addEventListener("mousedown", (e) => {
  const li = e.target.closest("li[data-id]");
  if (li && popOwner) { e.preventDefault(); popOwner.pick(li.dataset.id); }
});

const searchPicker = makePicker($("#search"), {
  onPick: (id) => {
    goTo(id);
    $("#search").value = "";
    searchPicker.id = null;
    $("#search").blur();
  },
});

// ---------------------------------------------------------------------------
// Toolbar

/**
 * Mirror the current view in the address bar. replaceState (never pushState),
 * so clicking around adds no history entries and Back leaves the page as usual.
 */
let urlTimer;
function syncUrl() {
  if (S.booting) return;
  clearTimeout(urlTimer);
  urlTimer = setTimeout(() => {
    const p = new URLSearchParams();
    if (S.fileParam && S.fileParam !== onlyFile) p.set("file", S.fileParam);
    if (S.configName != null && S.configName !== S.family.defaultConfig) p.set("config", S.configName);
    p.set("focus", S.focus ?? ""); // empty = focus cleared
    // "family" only needs saying when the config opens on something else
    if (S.mode !== "family" || resolvedConfig().mode !== "family") p.set("mode", S.mode);
    if (S.focus) p.set("deg", S.degree === Infinity ? "all" : String(S.degree));
    if (S.selected && S.selected !== S.focus) p.set("sel", S.selected);
    else if (S.focus && !S.selected && !S.selRel) p.set("sel", ""); // empty = nobody selected
    if (S.selRel && S.family.relationships.includes(S.selRel)) p.set("rel", String(S.family.relationships.indexOf(S.selRel)));
    if (S.picture !== "tree") p.set("show", S.picture);
    if (S.tab !== "person") p.set("tab", S.tab);
    if (S.tab === "dates" && S.datesOf !== "shown") p.set("dates", S.datesOf);
    const editParam = new URLSearchParams(location.search).get("edit");
    if (editParam === "0" || editParam === "1") p.set("edit", editParam);
    if (document.body.classList.contains("side-closed") && !window.matchMedia?.("(max-width: 820px)").matches) p.set("panel", "closed");
    const cfg = resolvedConfig();
    if (S.partnerCost !== cfg.partnerCost) p.set("partner", String(S.partnerCost));
    if (S.siblingCost !== cfg.siblingCost) p.set("sibling", String(S.siblingCost));
    if (S.hiddenAnc.size) p.set("hideanc", [...S.hiddenAnc].join(","));
    if (S.stopAt.size) p.set("stop", [...S.stopAt].join(","));
    if (S.tab === "relate" && relPickA.id && relPickB.id) { p.set("a", relPickA.id); p.set("b", relPickB.id); }
    const qs = p.toString();
    if (qs !== location.search.slice(1)) {
      try { history.replaceState(history.state, "", `${location.pathname}?${qs}${location.hash}`); } catch { /* sandboxed */ }
    }
  }, 120);
}

function renderToolbar() {
  syncUrl();
  const gens = S.mode !== "family";
  const what = { family: "step", anc: "generation up", desc: "generation down" }[S.mode];
  $("#deg-seg").innerHTML = DEGREES.map((d) => {
    const lbl = d === Infinity ? "All" : d;
    const on = S.focus ? S.degree === d : d === Infinity;
    const title = d === Infinity ? (gens ? "Every generation" : "Everyone") : `${d} ${what.replace(/^(\w+)/, d > 1 ? "$1s" : "$1")} from the focus person`;
    return `<button role="radio" aria-checked="${on}" data-deg="${d}" title="${title}">${lbl}</button>`;
  }).join("");
  $("#mode-select").value = S.mode;
  $("#deg-unit").textContent = !S.focus ? "— no focus:" : gens ? (S.degree === 1 ? "generation of" : "generations of") : (S.degree === 1 ? "degree from" : "degrees from");
  $("#focus-chip").textContent = S.focus ? name(S.focus) : "everyone shown";
  $(".focus-wrap").classList.toggle("none", !S.focus);
  $("#opt-english").closest("label").hidden = !M.englishFirstApplies(S.family);
  $("#tidy-btn").disabled = !!S.layout?.tidy || S.picture !== "tree";
  $("#export-note").textContent = S.dirty ? "unsaved edits" : "";
  $("#menu").classList.toggle("dirty", S.dirty);
  document.title = `${S.dirty ? "• " : ""}${fileTitles.has(S.fileName) ? fileTitle() : `${S.fileName} — Family Tree`}`;
  const sel = $("#file-select");
  sel.value = [...sel.options].some((o) => o.value === S.fileName) ? S.fileName : "";
}

$("#deg-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-deg]");
  if (!b) return;
  S.degree = Number(b.dataset.deg);
  ensureFocus();
  refresh({ frame: "auto" });
});
$("#mode-select").onchange = (e) => {
  S.mode = e.target.value;
  ensureFocus();
  refresh({ frame: "auto" });
};
$("#focus-clear").onclick = clearFocus;
$("#focus-chip").onclick = () => { if (S.focus) { select(S.focus); centerOn(S.focus); } else if (S.selected) setFocus(S.selected); };
// Steps to a partner / sibling: a two-way choice each (the config sets where they start)
const STEP_SEGS = [["#opt-partner", "partnerCost"], ["#opt-sibling", "siblingCost"]];
const VIEW_CHECKS = [["#opt-dates", "showDates"], ["#opt-badges", "badges"], ["#opt-lineage", "lineage"], ["#opt-english", "englishFirst"]];
/** Show the view's settings in the Options menu (the view or the switch to another one sets them). */
function syncViewControls() {
  for (const [sel, key] of STEP_SEGS) $$("button", $(sel)).forEach((b) => b.setAttribute("aria-checked", String(Number(b.dataset.cost) === S[key])));
  for (const [sel, key] of VIEW_CHECKS) $(sel).checked = S[key];
  $("#opt-unnamed").value = S.unnamed;
}
for (const [sel, key] of STEP_SEGS) {
  $(sel).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-cost]");
    if (!b || Number(b.dataset.cost) === S[key]) return;
    S[key] = Number(b.dataset.cost);
    syncViewControls();
    refresh({ frame: "auto" });
  });
}
syncViewControls();
// refresh, not render: the Views tab notices the view now differs from its saved settings
$("#opt-badges").onchange = (e) => { S.badges = e.target.checked; refresh(); };
$("#opt-lineage").onchange = (e) => { S.lineage = e.target.checked; refresh(); };
$("#opt-dates").onchange = (e) => { S.showDates = e.target.checked; labelCache.clear(); refresh(); };
$("#opt-unnamed").onchange = (e) => { S.unnamed = e.target.value; relabel(); refresh(); };
$("#opt-english").onchange = (e) => { S.englishFirst = e.target.checked; relabel(); refresh(); };
$("#opt-motion").checked = motion;
$("#opt-motion").onchange = (e) => { motion = e.target.checked; };
// Menu: actions close it; settings leave it open so several can be changed.
const menu = $("#menu");
const closeMenu = () => { menu.open = false; };
$("#tidy-btn").onclick = () => { closeMenu(); tidyLayout(); };
$("#export-btn").onclick = () => { closeMenu(); exportYaml(); };
$("#export-png-btn").onclick = () => { closeMenu(); exportPng(); };
document.addEventListener("pointerdown", (e) => { if (menu.open && !menu.contains(e.target)) closeMenu(); });
menu.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); menu.querySelector("summary").focus(); } });
$("#side-btn").onclick = () => {
  if (document.body.classList.contains("side-closed")) openSide();
  else closeSide();
};
$("#side-close").onclick = closeSide;
$("#peek").onclick = openSide;
$("#reset-btn").onclick = () => { closeMenu(); resetView(); };
$("#unexported-btn").onclick = () => exportYaml();
$("#unexported-submit").onclick = () => openSubmit();
$("#submit-btn").onclick = () => openSubmit();
// Dismissed until another file is opened (or the page reloads)
$("#unexported-discard").onclick = (e) => {
  const b = e.currentTarget;
  const rest = () => { clearTimeout(b.t); b.classList.remove("armed"); b.textContent = "Discard"; };
  if (b.classList.contains("armed")) { rest(); discardChanges(); return; }
  b.classList.add("armed");
  b.textContent = "Discard all changes?";
  b.t = setTimeout(rest, 3000);
};
$("#unexported-close").onclick = () => { S.unexportedDismissed = true; updateUnexported(); };
$("#open-btn").onclick = () => $("#file-input").click();
$("#file-input").onchange = async (e) => {
  const file = e.target.files[0];
  if (file) { offerLocalEdit(); loadText(await file.text(), file.name); }
  e.target.value = "";
};
$("#new-btn").onclick = () => {
  if (S.dirty) {
    const btn = $("#new-btn");
    if (!btn.classList.contains("armed")) {
      btn.classList.add("armed");
      btn.textContent = "Discard edits?";
      setTimeout(() => { btn.classList.remove("armed"); btn.textContent = "New"; }, 3000);
      return;
    }
    btn.classList.remove("armed");
    btn.textContent = "New";
  }
  loadText("people:\n  Me:\n    name: Me\nrelationships: []\nconfig:\n  origin: Me\n", "untitled.yaml");
  setTab("person");
  setTimeout(() => $("#f-name")?.select(), 50);
};
$("#file-select").onchange = (e) => {
  if (e.target.value) loadUrl("examples/" + e.target.value, e.target.value);
};

// Drag & drop
let dragDepth = 0;
window.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files")) { dragDepth++; $("#dropzone").hidden = false; } });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("#dropzone").hidden = true; } });
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("#dropzone").hidden = true;
  const file = e.dataTransfer.files[0];
  if (file) { offerLocalEdit(); loadText(await file.text(), file.name); }
});

// Keyboard
window.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === "y" && !typing) { e.preventDefault(); redo(); return; }
  if (typing || mod || e.altKey) return;
  if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
  else if (e.key === "Escape") { S.path = null; S.ancestry = null; S.selected = null; S.selRel = null; refresh(); }
  else if (e.key === "f" && S.selected) setFocus(S.selected);
  else if (e.key === "l") setPicture(S.picture === "tree" ? "timeline" : "tree");
  else if (S.picture === "timeline" && /^[0t+=_-]$/.test(e.key)) return; // these arrange the tree
  else if (e.key === "0") frameView("fit");
  else if (e.key === "t") tidyLayout();
  else if (e.key === "c" && S.selected) centerOn(S.selected);
  else if (/^[1-6]$/.test(e.key)) { S.degree = Number(e.key); ensureFocus(); refresh({ frame: "auto" }); }
  else if (e.key === "a") { S.degree = Infinity; ensureFocus(); refresh({ frame: "auto" }); }
  else if (e.key === "+" || e.key === "=") $("#zoom-in").click();
  else if (e.key === "-" || e.key === "_") $("#zoom-out").click();
});

// ---------------------------------------------------------------------------
// Side panel

function setTab(tab) {
  if (!(S.editable && S.yamlTab) && tab === "yaml") tab = "person";
  S.tab = tab;
  for (const b of $$(".tabs button")) b.classList.toggle("active", b.dataset.tab === tab);
  for (const p of $$(".pane")) p.hidden = p.id !== "pane-" + tab;
  renderSide();
  showActiveTab();
  syncUrl();
}

// The tabs scroll sideways when they don't fit. Fade whichever edge has more
// beyond it, and keep the active tab (and a bit of its neighbour) in sight.
const tabsEl = $(".tabs");
function fadeTabs() {
  const { scrollLeft, clientWidth, scrollWidth } = tabsEl;
  tabsEl.classList.toggle("more-left", scrollLeft > 1);
  tabsEl.classList.toggle("more-right", scrollLeft + clientWidth < scrollWidth - 1);
}
function showActiveTab() {
  const b = $("button.active", tabsEl);
  const peek = 32; // px of the next tab to leave showing
  if (b) {
    const left = b.offsetLeft - peek, right = b.offsetLeft + b.offsetWidth + peek;
    if (left < tabsEl.scrollLeft) tabsEl.scrollLeft = left;
    else if (right > tabsEl.scrollLeft + tabsEl.clientWidth) tabsEl.scrollLeft = right - tabsEl.clientWidth;
  }
  fadeTabs();
}
tabsEl.addEventListener("scroll", fadeTabs, { passive: true });
new ResizeObserver(showActiveTab).observe(tabsEl); // also when the closed panel opens
$(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (b) setTab(b.dataset.tab);
});

/** With the side panel closed, a one-line summary of the selected person; tap it for details. */
function renderPeek() {
  const el = $("#peek");
  const id = S.selected;
  const p = id && S.family?.people.get(id);
  if (!p || !document.body.classList.contains("side-closed")) { el.hidden = true; return; }
  const bits = [`<b>${esc(name(id))}</b>`];
  const life = lifespan(p);
  if (life) bits.push(esc(life));
  if (S.focus && id !== S.focus) {
    const terms = [...new Set(describe(S.idx, S.focus, id).terms.map((t) => t.term))];
    if (terms.length && terms[0]) bits.push(esc(`${name(S.focus)}’s ${terms.join(", ")}`));
  }
  el.innerHTML = `<span class="peek-text">${bits.join(" · ")}</span><span class="peek-more" aria-hidden="true">›</span>`;
  el.hidden = false;
}

function openSide() {
  document.body.classList.remove("side-closed");
  syncUrl();
  renderPeek();
  if (S.selected) requestAnimationFrame(() => centerOn(S.selected)); // the tree area just shrank
}

function closeSide() {
  commitField();
  document.body.classList.add("side-closed");
  syncUrl();
  renderPeek();
}

/** Turn editing on or off: the Edit / Done button, or while a draft waits for an answer. */
function setEditing(on) {
  commitField();
  S.editable = on;
  document.body.classList.toggle("readonly", !on);
  if (!on) { S.addMode = null; S.unexportedDismissed = false; }
  setTab(S.tab);
  updateUnexported();
}
$("#edit-btn").onclick = () => {
  if (pendingDraft) { toast("Restore or discard your earlier edits first"); return; }
  setEditing(!S.editable);
  // The fields are below the summary: bring them into view
  if (S.editable && S.tab === "person") $("#edit-fields")?.scrollIntoView({ block: "start" });
};
$("#edit-undo").onclick = () => undo();
$("#edit-redo").onclick = () => redo();
function renderEditBar() {
  $("#edit-bar").hidden = !S.canEdit || !(S.editable || S.tab === "person" || S.tab === "views");
  $("#edit-btn").textContent = S.editable ? "Done" : "Edit";
  $("#edit-btn").classList.toggle("primary", S.editable);
  for (const [q, list] of [["#edit-undo", S.history], ["#edit-redo", S.future]]) {
    $(q).hidden = !S.editable;
    $(q).disabled = !list?.length;
  }
}

// Leaving a text field saves it, which redraws the panel. Doing that at once would
// remove whatever was tapped (or tabbed to) to leave the field, losing the tap. So
// after a text field changes, the redraw waits until the tap is over, and until no
// field or add form is in use.
const TEXT_FIELD = "input:not([type=checkbox], [type=radio]), textarea";
const sideEl = $("#side");
let fieldChanging = false, pressing = false, sideWaiting = false;
sideEl.addEventListener("change", (e) => { fieldChanging = e.target.matches(TEXT_FIELD); }, true);
sideEl.addEventListener("change", () => { fieldChanging = false; });
sideEl.addEventListener("mousedown", () => { pressing = true; }, true);
window.addEventListener("mouseup", () => setTimeout(() => { pressing = false; drawWaitingSide(); }, 50), true);
sideEl.addEventListener("focusout", () => setTimeout(drawWaitingSide));
function drawWaitingSide() {
  if (!sideWaiting || pressing) return;
  if (sideEl.contains(document.activeElement) && document.activeElement.matches(TEXT_FIELD)) return;
  if ($("#add-slot")?.firstElementChild) return;
  renderSide();
}
/** Save what's typed in the panel's current field, as leaving it would. */
function commitField() {
  const el = document.activeElement;
  if (el && sideEl.contains(el) && el.matches(TEXT_FIELD)) el.blur();
}

/** Stop phones "correcting" names, places and dates as they're typed. */
function plainTyping(root) {
  for (const el of $$("input:not([type=checkbox], [type=radio])", root)) {
    el.setAttribute("autocorrect", "off");
    el.spellcheck = false;
    const exact = el.matches("#f-id, .cf-key, .cf-new-key, [data-field=born], [data-field=died], [data-rfield=married]");
    el.setAttribute("autocapitalize", exact ? "none" : "words");
  }
}

function renderSide() {
  renderPeek();
  renderEditBar();
  if (fieldChanging) { sideWaiting = true; setTimeout(drawWaitingSide); return; }
  sideWaiting = false;
  drawTab();
  if (S.editable) plainTyping(sideEl);
}
function drawTab() {
  if (S.tab === "person") renderPerson();
  else if (S.tab === "relate") updateRelate();
  else if (S.tab === "outline") renderOutline();
  else if (S.tab === "dates") renderDates();
  else if (S.tab === "views") renderConfigs();
  else if (S.tab === "yaml") renderYaml();
}

function chip(id, extra = "") {
  const cls = S.visible.has(id) ? "pchip" : "pchip out";
  return `<button class="${cls}" data-go="${esc(id)}" title="${S.visible.has(id) ? "Select" : "Not in view — click to go there"}">${esc(name(id))}${extra}</button>`;
}
const chips = (ids, q = () => "") => (ids.length ? ids.map((id) => chip(id, q(id))).join("") : `<span class="none">—</span>`);

function renderPartnership(pane) {
  const f = S.family;
  const r = S.selRel;
  const ri = f.relationships.indexOf(r);
  const couple = r.partners.length > 1;
  const kids = r.children;
  pane.innerHTML = `
    <div class="p-head">
      <div class="kicker">${couple ? "Partnership" : r.partners.length ? "Single parent" : "Siblings"}</div>
      <h2>${esc(relLabel(r))}</h2>
      <div class="sub">${couple ? (r.current ? "Current" : "Former") + " · " : ""}${kids.length} child${kids.length === 1 ? "" : "ren"}${r.extra.speculative ? ` · <span class="spec-tag">guess</span>` : ""}</div>
      ${r.extra.married || r.extra.marriagePlace ? `<div class="life">Married ${esc([formatDate(r.extra.married), r.extra.marriagePlace].filter(Boolean).join(", "))}</div>` : ""}
    </div>
    <div class="btn-row">
      <button data-act="center" title="Center the view on this family">Center</button>
      ${r.partners.map((p) => `<button data-act="focus" data-who="${esc(p)}" title="Focus on ${esc(name(p))}">Focus ${esc(name(p))}</button>`).join("")}
    </div>
    <h3>Partners</h3>
    <div class="kids">${r.partners.map((p) => `<span class="kidchip"><span data-go="${esc(p)}">${esc(name(p))}</span>${ED(`<button class="xbtn" data-act="unlink" data-who="${esc(p)}" title="Remove ${esc(name(p))} from this partnership">✕</button>`)}</span>`).join("") || `<span class="none">None listed</span>`}
      ${ED(r.partners.length < 2 ? `<button class="pchip" data-act="addrel" data-mode="partner">+ partner</button>` : "")}</div>
    ${S.editable && couple ? `<label class="check" style="margin-top:8px"><input type="checkbox" data-act="current" ${r.current ? "checked" : ""}/> <span>Current partnership <span class="muted small">(unchecked = former, drawn dashed)</span></span></label>
    <label class="field"><span>Married</span><input data-rfield="married" value="${esc(r.extra.married ?? "")}" placeholder="${DATE_HINT}" spellcheck="false" /></label>
    <label class="field"><span>Place</span><input data-rfield="marriagePlace" value="${esc(r.extra.marriagePlace ?? "")}" /></label>` : ""}
    ${ED(`<label class="check" style="margin-top:8px"><input type="checkbox" data-act="speculative" ${r.extra.speculative ? "checked" : ""}/> <span>Speculative <span class="muted small">(a guess, not confirmed; drawn dotted)</span></span></label>`)}
    <h3>Children</h3>
    <div class="kids">${kids.map((c) => `<span class="kidchip"><span data-go="${esc(c)}">${esc(name(c))}</span>${ED(`<button class="xbtn" data-act="unlink" data-who="${esc(c)}" title="Remove ${esc(name(c))} from this family">✕</button>`)}</span>`).join("") || (S.editable ? "" : `<span class="none">None listed</span>`)}
      ${ED(`<button class="pchip" data-act="addrel" data-mode="child">+ child</button>`)}</div>
    ${ED(`<div id="add-slot"></div>
    <h3>Custom fields</h3>
    ${customFieldsHtml(r.extra, REL_UI_FIELDS, "rel")}
    <h3>Danger zone</h3>
    <button class="danger" data-act="delete">Delete this ${couple ? "partnership" : "family"}</button>
    <p class="small muted">People are kept; only the link between them is removed.</p>`)}`;
  pane.onchange = (e) => {
    const t = e.target;
    if (t.dataset.act === "current") mutate((fam) => { fam.relationships[ri].current = t.checked; });
    else if (t.dataset.act === "speculative") mutate((fam) => {
      if (t.checked) fam.relationships[ri].extra.speculative = true;
      else delete fam.relationships[ri].extra.speculative;
    });
    else if (t.dataset.rfield) mutate(() => {
      const v = t.value.trim();
      if (v) r.extra[t.dataset.rfield] = v;
      else delete r.extra[t.dataset.rfield];
    });
    else if (t.matches(".cf-val, .cf-key")) customFieldChange(t, () => r.extra, REL_UI_FIELDS);
  };
  pane.onclick = (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { goTo(go.dataset.go); return; }
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.tagName === "INPUT") return;
    const act = btn.dataset.act;
    if (act === "cf-add" || act === "cf-del") { customFieldClick(btn, () => r.extra, REL_UI_FIELDS); return; }
    if (act === "center") {
      const ids = [...r.partners, ...r.children].filter((id) => S.visible.has(id));
      const ns = S.layout.nodes.filter((n) => ids.includes(n.id));
      if (ns.length) centerOn(ns.reduce((best, n) => (Math.abs(n.x - avgX(ns)) < Math.abs(best.x - avgX(ns)) ? n : best)).id);
    } else if (act === "focus") setFocus(btn.dataset.who);
    else if (act === "unlink") { mutate((fam) => M.removeFromRel(fam, fam.relationships.indexOf(r), btn.dataset.who)); toast(`Removed ${name(btn.dataset.who)} from this family`); }
    else if (act === "addrel") renderRelAddForm(btn.dataset.mode);
    else if (act === "delete") {
      if (!btn.classList.contains("armed")) {
        btn.classList.add("armed");
        btn.textContent = "Click again to delete";
        setTimeout(() => { if (btn.isConnected) { btn.classList.remove("armed"); btn.textContent = `Delete this ${couple ? "partnership" : "family"}`; } }, 3000);
        return;
      }
      const label = relLabel(r);
      mutate((fam) => M.removeRel(fam, fam.relationships.indexOf(r)));
      S.selRel = null;
      refresh();
      toast(`Deleted ${label}`);
    }
  };
}
const avgX = (ns) => ns.reduce((t, n) => t + n.x, 0) / ns.length;

/** Value edits and renames in a custom-field row. `getObj` returns the live object to edit. */
function customFieldChange(t, getObj, builtin) {
  const pane = t.closest(".cf");
  const err = $(".cf-err", pane);
  if (t.classList.contains("cf-val")) {
    mutate(() => applyCustomField(getObj(), "set", t.dataset.cfKey, t.value));
    return;
  }
  const oldKey = t.dataset.cfOld, newKey = t.value.trim();
  if (newKey === oldKey) return;
  const obj = getObj();
  const problem = badFieldName(newKey, obj, builtin);
  if (problem) { err.textContent = problem; err.hidden = false; t.value = oldKey; return; }
  fieldChanging = false; // redraw now: the rows still name the old field
  mutate(() => applyCustomField(getObj(), "rename", oldKey, null, newKey));
}

/** "Add" and "✕" buttons for custom fields. */
function customFieldClick(btn, getObj, builtin) {
  const pane = btn.closest(".cf");
  const err = $(".cf-err", pane);
  if (btn.dataset.act === "cf-del") {
    const k = btn.dataset.cfKey;
    mutate(() => applyCustomField(getObj(), "delete", k));
    toast(`Removed ${k}`);
    return;
  }
  const k = $(".cf-new-key", pane).value.trim();
  const v = $(".cf-new-val", pane).value;
  const problem = badFieldName(k, getObj(), builtin);
  if (problem) { err.textContent = problem; err.hidden = false; $(".cf-new-key", pane).focus(); return; }
  mutate(() => applyCustomField(getObj(), "set", k, v));
}

/** Add a child or a second partner to the selected partnership. */
function renderRelAddForm(mode) {
  const slot = $("#add-slot");
  const r = S.selRel;
  slot.innerHTML = `<form class="addform" autocomplete="off">
    <b>Add a ${mode} to ${esc(relLabel(r))}</b>
    <div class="src">
      <label><input type="radio" name="src" value="new" checked /> New person</label>
      <label><input type="radio" name="src" value="existing" /> Someone in the file</label>
    </div>
    <div class="new-fields">
      <input name="nm" placeholder="Full name" required />
      <input name="sec" placeholder="Secondary name (optional)" />
    </div>
    <div class="existing-fields" hidden><input name="existing" placeholder="Search people…" /></div>
    <div class="btns"><button class="primary" type="submit">Add</button><button type="button" data-cancel>Cancel</button></div>
  </form>`;
  const form = $("form", slot);
  const picker = makePicker(form.existing, {});
  form.addEventListener("change", (e) => {
    if (e.target.name !== "src") return;
    const existing = form.src.value === "existing";
    $(".new-fields", form).hidden = existing;
    $(".existing-fields", form).hidden = !existing;
    form.nm.required = !existing;
    (existing ? form.existing : form.nm).focus();
  });
  $("[data-cancel]", form).onclick = () => { slot.innerHTML = ""; };
  form.onsubmit = (e) => {
    e.preventDefault();
    const existing = form.src.value === "existing";
    if (existing && !picker.id) { form.existing.focus(); toast("Pick someone from the list"); return; }
    if (existing && [...r.partners, ...r.children].includes(picker.id)) { toast(`${name(picker.id)} is already in this family`); return; }
    let target = null;
    mutate((fam) => {
      target = existing ? picker.id : M.addPerson(fam, { name: form.nm.value.trim(), secondaryName: form.sec.value.trim() });
      const rel = fam.relationships.find((x) => x === r);
      if (mode === "child") rel.children.push(target);
      else rel.partners.push(target);
    });
    S.extra.add(target);
    refresh();
    flash(target);
    toast(`Added ${name(target)}`);
  };
  plainTyping(form);
  form.nm.focus();
}

function renderPerson() {
  const pane = $("#pane-person");
  const f = S.family;
  if (S.selRel && f.relationships.includes(S.selRel)) { renderPartnership(pane); return; }
  pane.onchange = null;
  const id = S.selected;
  if (!id || !f.people.has(id)) {
    pane.innerHTML = overviewHtml();
    bindPersonPane(pane);
    return;
  }
  const p = f.people.get(id);
  const idx = S.idx;
  const cfg = activeConfig();
  const sib = idx.siblings(id);
  const partners = idx.partners(id);

  let relHtml = "";
  if (S.focus && id !== S.focus) {
    const d = describe(idx, S.focus, id, name);
    const details = [...new Set(d.terms.map((t) => t.detail).filter(Boolean))];
    relHtml = `<div class="relation">
      <div>${esc(sentence(f, S.focus, id, d, name))}</div>
      ${details.length ? `<div class="detail">${esc(details.join(" · "))}</div>` : ""}
      ${d.path ? `<div class="detail"><button class="link" data-act="showpath">Show on tree</button> · <button class="link" data-act="relate">Open in Relationship</button></div>` : ""}
    </div>`;
  }

  const relCards = idx.rels(id).map((ri) => {
    const r = f.relationships[ri];
    if (r.partners.includes(id)) {
      const others = r.partners.filter((x) => x !== id);
      return `<div class="rel-card">
        <div class="top"><span class="grow">${others.length ? "With " + others.map((o) => chip(o)).join(" ") : `<span class="muted">Single parent</span>`}${r.extra.speculative ? " " + SPEC_TAG : ""}</span>
          ${ED(`${others.length ? `<label class="check" title="Unchecked = former partner (drawn dashed)"><input type="checkbox" data-act="current" data-ri="${ri}" ${r.current ? "checked" : ""}/> current</label>` : ""}
          <button class="xbtn" data-act="delrel" data-ri="${ri}" title="Delete this relationship (people are kept)">✕</button>`)}${!S.editable && others.length && !r.current ? `<span class="q">former</span>` : ""}</div>
        <div class="kids">${r.children.map((c) => `<span class="kidchip"><span data-go="${esc(c)}">${esc(name(c))}</span>${ED(`<button class="xbtn" data-act="unlink" data-ri="${ri}" data-who="${esc(c)}" title="Remove ${esc(name(c))} from this relationship">✕</button>`)}</span>`).join("")}
          ${ED(`<button class="pchip" data-act="add" data-mode="child" data-ri="${ri}" title="Add a child to this relationship">+ child</button>`)}</div>
      </div>`;
    }
    return `<div class="rel-card"><div class="top"><span class="grow">Child of ${r.partners.length ? r.partners.map((o) => chip(o)).join(" ") : '<span class="muted">unknown parents</span>'}${r.extra.speculative ? " " + SPEC_TAG : ""}</span>
      ${ED(`<button class="xbtn" data-act="unlink" data-ri="${ri}" data-who="${esc(id)}" title="Remove ${esc(name(id))} from this relationship">✕</button>`)}</div></div>`;
  }).join("");

  const life = lifeLine(p);
  const shown = namesOf(p);
  const nee = p.maidenName && !shown.name.includes(p.maidenName) ? `née ${p.maidenName}` : "";
  const full = p.fullName && String(p.fullName).trim() !== shown.name.trim() ? String(p.fullName) : "";
  const fieldRow = ([key, label, kind, hint]) => {
    const v = p[key] ?? "";
    if (kind === "gender") {
      return `<label class="field"><span>${label}</span><select data-field="gender">
        <option value="" ${!v ? "selected" : ""}>Unspecified</option>
        <option value="female" ${v === "female" ? "selected" : ""}>Female</option>
        <option value="male" ${v === "male" ? "selected" : ""}>Male</option>
        ${v && v !== "female" && v !== "male" ? `<option value="${esc(v)}" selected>${esc(v)}</option>` : ""}
      </select></label>`;
    }
    if (kind === "textarea") {
      return `<label class="field top"><span>${label}</span><textarea data-field="${key}" rows="${String(v).length > 80 ? 4 : 2}">${esc(v)}</textarea></label>`;
    }
    return `<label class="field"><span>${label}</span><input data-field="${key}" value="${esc(v)}" placeholder="${esc(kind === "date" ? DATE_HINT : hint)}" ${kind === "date" ? 'spellcheck="false"' : ""} /></label>`;
  };

  pane.innerHTML = `
    ${warningsHtml()}
    <div class="p-head">
      <h2>${esc(name(id))}</h2>
      ${full ? `<div class="full">${esc(full)}</div>` : ""}
      ${shown.secondary || nee ? `<div class="sub">${esc([shown.secondary, nee].filter(Boolean).join(" · "))}</div>` : ""}
      ${life ? `<div class="life">${esc(life)}</div>` : ""}
      ${burialHtml(p)}
    </div>
    <div class="btn-row">
      ${id !== S.focus ? `<button data-act="focus" title="Make this person the focus (f / double-click)">Focus</button>` : `<button disabled>Focused</button>`}
      <button data-act="center" title="Center the view (c)">Center</button>
      <button data-act="hide" title="Hide from the tree (see Outline)">Hide</button>
      ${idx.parents(id).length ? `<button data-act="hideanc" title="Tuck away ${esc(name(id))}’s parents and everyone above (view only)">${S.hiddenAnc.has(id) ? "Show ancestors" : "Hide ancestors"}</button>` : ""}
      <button data-act="stop" title="Don’t show relatives beyond ${esc(name(id))}, seen from the focus (view only)">${S.stopAt.has(id) ? "Expand here" : "Collapse here"}</button>
      ${S.editable && cfg.origin !== id ? `<button data-act="origin" title="Start the ${esc(configLabel())} view from ${esc(name(id))}">Set as origin</button>` : ""}
    </div>
    ${relHtml}

    <h3>Family</h3>
    <dl class="kin">
      <dt>Parents</dt><dd>${chips(idx.parents(id))}</dd>
      <dt>Partners</dt><dd>${chips([...new Set(partners.map((x) => x.id))], (pid) => (partners.some((x) => x.id === pid && x.current) ? "" : `<span class="q">former</span>`))}</dd>
      <dt>Siblings</dt><dd>${chips([...sib.keys()], (s) => (sib.get(s) === "half" ? `<span class="q">half</span>` : ""))}</dd>
      <dt>Children</dt><dd>${chips(idx.children(id))}</dd>
    </dl>

    ${ED(`<h3 id="edit-fields">Edit</h3>
    <label class="field"><span>Name</span><input id="f-name" value="${esc(p.name ?? "")}" placeholder="${esc(id)}" /></label>
    ${fieldRow(FULL_NAME_UI)}
    <label class="field"><span>Secondary</span><input id="f-sec" value="${esc(p.secondaryName ?? "")}" placeholder="e.g. 1926–2022, 李小龍" /></label>
    <label class="field"><span>Identifier</span><input id="f-id" value="${esc(id)}" spellcheck="false" /><span class="err" id="f-id-err"></span></label>
    ${PERSON_FIELD_UI.map(fieldRow).join("")}
    <h4>Custom fields</h4>
    ${customFieldsHtml(p, M.PERSON_FIELDS, "person")}
    <h4>In the ${esc(configLabel())} view</h4>
    <label class="check"><input type="checkbox" data-act="skipexp" ${cfg.skipExpansion?.includes(id) ? "checked" : ""}/> <span>Don’t include relatives beyond this person</span></label>
    <label class="check"><input type="checkbox" data-act="skipvisit" ${cfg.skipVisit?.includes(id) ? "checked" : ""}/> <span>Don’t include this person</span></label>`)}

    <h3>Relationships</h3>
    ${relCards || `<div class="none">None yet.</div>`}
    ${ED(`<div class="add-row" style="margin-top:8px">
      <button data-act="add" data-mode="parent">+ Parent</button>
      <button data-act="add" data-mode="partner">+ Partner</button>
      <button data-act="add" data-mode="child">+ Child</button>
      <button data-act="add" data-mode="sibling">+ Sibling</button>
    </div>
    <div id="add-slot"></div>

    <h3>Danger zone</h3>
    <button class="danger" data-act="delete">Delete ${esc(name(id))}</button>`)}
  `;
  bindPersonPane(pane);
  if (S.addMode) renderAddForm();
}

function warningsHtml() {
  return S.warnings.length ? `<div class="warnings">${S.warnings.map(esc).join("<br>")}</div>` : "";
}

function overviewHtml() {
  const f = S.family;
  const comps = new Set();
  let n = 0;
  for (const id of f.people.keys()) {
    if (comps.has(id)) continue;
    n++;
    for (const k of M.distances(S.idx, id).keys()) comps.add(k);
  }
  return `${warningsHtml()}
    <div class="p-head"><h2>${esc(fileTitle())}</h2><div class="sub">Nobody selected — click a box.</div></div>
    <div class="stats">
      <div><b>${f.people.size}</b><span>people</span></div>
      <div><b>${f.relationships.length}</b><span>relationships</span></div>
      <div><b>${n}</b><span>separate tree${n === 1 ? "" : "s"}</span></div>
    </div>
    ${ED(`<button data-act="addloose">+ Add unconnected person</button>`)}
    <h3>Keys</h3>
    <ul class="keys">
      <li><kbd>/</kbd> find a person</li>
      <li><kbd>1</kbd>–<kbd>6</kbd>, <kbd>a</kbd> degrees shown</li>
      <li><kbd>f</kbd> focus selected · <kbd>c</kbd> center · <kbd>0</kbd> fit</li>
      <li><kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd> undo / redo</li>
      <li>Drop a <code>.yaml</code> file anywhere to open it</li>
    </ul>`;
}

function bindPersonPane(pane) {
  const id = S.selected;
  pane.onclick = (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { goTo(go.dataset.go); return; }
    const a = e.target.closest("[data-act]");
    if (!a || a.tagName === "INPUT") return;
    const act = a.dataset.act;
    const ri = a.dataset.ri != null ? Number(a.dataset.ri) : null;
    if (act === "cf-add" || act === "cf-del") { customFieldClick(a, () => S.family.people.get(id), M.PERSON_FIELDS); return; }
    if (act === "focus") setFocus(id);
    else if (act === "center") centerOn(id);
    else if (act === "hideanc") toggleAncestors(id);
    else if (act === "stop") toggleStop(id);
    else if (act === "hide") { S.hidden.add(id); S.selected = null; refresh(); toast(`Hid ${name(id)} — restore from Outline`); }
    else if (act === "origin") { mutate((f) => { M.getConfig(f, S.configName).origin = id; }); toast(`The ${configLabel()} view now starts from ${name(id)}`); }
    else if (act === "showpath") { showRelation(S.focus, id); }
    else if (act === "relate") { relPickA.set(S.focus); relPickB.set(id); setTab("relate"); }
    else if (act === "delrel") { mutate((f) => M.removeRel(f, ri)); toast("Deleted the relationship"); }
    else if (act === "unlink") { mutate((f) => M.removeFromRel(f, ri, a.dataset.who)); toast(`Removed ${name(a.dataset.who)} from the relationship`); }
    else if (act === "add") { S.addMode = { mode: a.dataset.mode, ri }; renderAddForm(); }
    else if (act === "addloose") {
      const nid = mutate((f) => M.addPerson(f, { name: "New person" }), { reveal: [] });
      S.extra.add(nid);
      select(nid, { center: true });
      setTimeout(() => $("#f-name")?.select(), 50);
    } else if (act === "delete") {
      if (!a.classList.contains("armed")) {
        a.classList.add("armed");
        a.textContent = "Click again to delete";
        setTimeout(() => { a.classList.remove("armed"); a.textContent = `Delete ${name(id)}`; }, 3000);
        return;
      }
      const nm = name(id);
      mutate((f) => M.removePerson(f, id));
      toast(`Deleted ${nm}`);
    }
  };
  pane.onchange = (e) => {
    const t = e.target;
    if (!id) return;
    if (t.dataset.field) mutate((f) => M.updatePerson(f, id, { [t.dataset.field]: t.value.trim() }));
    else if (t.matches(".cf-val, .cf-key")) customFieldChange(t, () => S.family.people.get(id), M.PERSON_FIELDS);
    else if (t.id === "f-name") mutate((f) => M.updatePerson(f, id, { name: t.value.trim() }));
    else if (t.id === "f-sec") mutate((f) => M.updatePerson(f, id, { secondaryName: t.value.trim() }));
    else if (t.id === "f-id") {
      const nid = t.value.trim();
      const before = snap();
      const err = M.renamePerson(S.family, id, nid);
      if (err) { $("#f-id-err").textContent = err; return; }
      fieldChanging = false; // redraw now: the panel still names the old identifier
      S.history.push(before);
      S.future = [];
      for (const set of [S.hidden, S.extra]) if (set.delete(id)) set.add(nid);
      if (S.focus === id) S.focus = nid;
      S.selected = nid;
      S.prevPos.set(nid, S.prevPos.get(id));
      if (S.path) S.path = S.path.map((p) => (p.id === id ? { ...p, id: nid } : p));
      S.dirty = true;
      afterFamilyChange();
      saveDraft();
      refresh();
      noteEdit();
    } else if (t.dataset.act === "current") {
      mutate((f) => { f.relationships[Number(t.dataset.ri)].current = t.checked; });
    } else if (t.dataset.act === "skipexp" || t.dataset.act === "skipvisit") {
      const key = t.dataset.act === "skipexp" ? "skipExpansion" : "skipVisit";
      mutate((f) => M.toggleConfigList(M.getConfig(f, S.configName), key, id, t.checked));
      toast(`Saved to the ${configLabel()} view`);
    }
  };
}

function renderAddForm() {
  const slot = $("#add-slot");
  if (!slot || !S.addMode) return;
  const { mode, ri } = S.addMode;
  const id = S.selected;
  const f = S.family;
  const myUnions = S.idx.rels(id).filter((r) => f.relationships[r].partners.includes(id));
  const title = { parent: "Add a parent", partner: "Add a partner", child: "Add a child", sibling: "Add a sibling" }[mode];
  slot.innerHTML = `<form class="addform" autocomplete="off">
    <b>${title} of ${esc(name(id))}</b>
    <div class="src">
      <label><input type="radio" name="src" value="new" checked /> New person</label>
      <label><input type="radio" name="src" value="existing" /> Someone in the file</label>
    </div>
    <div class="new-fields">
      <input name="nm" placeholder="Full name" required />
      <input name="sec" placeholder="Secondary name (optional)" />
    </div>
    <div class="existing-fields" hidden><input name="existing" placeholder="Search people…" /></div>
    ${mode === "child" ? `<select name="ri">
        ${myUnions.map((r) => {
          const others = f.relationships[r].partners.filter((x) => x !== id);
          return `<option value="${r}" ${r === ri ? "selected" : ""}>${others.length ? "with " + esc(others.map(name).join(" & ")) : "no other parent listed"}</option>`;
        }).join("")}
        ${myUnions.some((r) => f.relationships[r].partners.length === 1) ? "" : `<option value="">no other parent listed</option>`}
      </select>` : ""}
    ${mode === "partner" ? `<label class="check"><input type="checkbox" name="former" /> Former partner (dashed line)</label>` : ""}
    <div class="btns"><button class="primary" type="submit">Add</button><button type="button" data-cancel>Cancel</button></div>
  </form>`;
  const form = $("form", slot);
  const picker = makePicker(form.existing, {});
  form.addEventListener("change", (e) => {
    if (e.target.name !== "src") return;
    const existing = form.src.value === "existing";
    $(".new-fields", form).hidden = existing;
    $(".existing-fields", form).hidden = !existing;
    form.nm.required = !existing;
    (existing ? form.existing : form.nm).focus();
  });
  $("[data-cancel]", form).onclick = () => { S.addMode = null; slot.innerHTML = ""; };
  form.onsubmit = (e) => {
    e.preventDefault();
    const existing = form.src.value === "existing";
    if (existing && !picker.id) { form.existing.focus(); toast("Pick someone from the list"); return; }
    if (existing && picker.id === id) { toast("That’s the same person"); return; }
    const nm = form.nm.value.trim();
    const sec = form.sec.value.trim();
    const riSel = form.ri ? (form.ri.value === "" ? null : Number(form.ri.value)) : null;
    const former = form.former?.checked;
    let target = null;
    mutate((fam) => {
      target = existing ? picker.id : M.addPerson(fam, { name: nm, secondaryName: sec });
      if (mode === "parent") M.addParent(fam, id, target);
      else if (mode === "partner") {
        const r = M.addPartnership(fam, id, target);
        if (former) fam.relationships[r].current = false;
      } else if (mode === "child") {
        if (riSel != null) M.addChild(fam, target, { ri: riSel });
        else M.addChild(fam, target, { parent: id });
      } else if (mode === "sibling") {
        const r = fam.relationships.findIndex((x) => x.children.includes(id));
        if (r !== -1) M.addChild(fam, target, { ri: r });
        else fam.relationships.push({ partners: [], children: [id, target], current: true, extra: {} });
      }
    }, { reveal: [] });
    S.extra.add(target);
    S.extra.add(id);
    S.addMode = null;
    refresh();
    flash(target);
    toast(`Added ${name(target)}`);
  };
  plainTyping(form);
  form.nm.focus();
}

// ---------------------------------------------------------------------------
// Relationship tab

const relPickA = makePicker($("#rel-a"), { onPick: () => updateRelate() });
const relPickB = makePicker($("#rel-b"), { onPick: () => updateRelate() });
$("#rel-swap").onclick = () => {
  const a = relPickA.id;
  relPickA.set(relPickB.id);
  relPickB.set(a);
  updateRelate();
};

/**
 * Lines from A and from B up to their nearest common ancestor(s), or null if
 * they aren't blood relatives. When the same two people are related several
 * ways (intermarriage), every line is included.
 */
function ancestryFor(a, b) {
  if (a === b) return null;
  const rels = bloodRelations(S.idx, a, b);
  if (!rels.length) return null;
  const common = [...new Set(rels.flatMap((r) => r.ancestors))];
  const ids = new Set([a, b, ...common]);
  for (const x of [a, b]) {
    const up = lineageOf(x).anc;
    for (const c of common) {
      const down = lineageOf(c).desc;
      for (const y of up) if (down.has(y)) ids.add(y);
    }
  }
  return { a, b, ids, common };
}

/** Highlight how A and B are connected and make sure it's all on screen. */
function showRelation(a, b, kind = S.relHighlight) {
  const anc = kind === "ancestors" ? ancestryFor(a, b) : null;
  const d = anc ? null : describe(S.idx, a, b, name);
  if (!anc && !d.path) { toast("No connection between them"); return; }
  const ids = anc ? [...anc.ids] : d.path.map((p) => p.id);
  S.ancestry = anc;
  S.path = anc ? null : d.path;
  // If it leaves the current view, re-centre on A so the highlight stays connected.
  if (ids.some((id) => !S.visible.has(id)) && S.focus !== a) {
    S.focus = a;
    resetRevealed();
  }
  for (const id of ids) { S.extra.add(id); S.hidden.delete(id); }
  refresh({ frame: "fit" });
}

function updateRelate() {
  syncUrl();
  const out = $("#rel-out");
  const a = relPickA.id, b = relPickB.id;
  if (S.tab !== "relate") return;
  if (!a || !b || !S.family.people.has(a) || !S.family.people.has(b)) {
    out.innerHTML = `<p class="muted">Pick two people to see how they’re related.</p>`;
    if (S.path || S.ancestry) { S.path = null; S.ancestry = null; render(); }
    return;
  }
  const f = S.family;
  const ab = describe(S.idx, a, b, name);
  const ba = describe(S.idx, b, a, name);
  const anc = ancestryFor(a, b);
  const kind = anc ? S.relHighlight : "path";
  const details = [...new Set(ab.terms.map((t) => t.detail).filter(Boolean))];
  const stepWord = { parent: "parent", child: "child", partner: "partner", sibling: "sibling" };
  const pathHtml = ab.path && ab.path.length > 1
    ? `<div class="path">${ab.path.map((p, i) => (i ? `<span class="step">→ ${stepWord[p.kind]} →</span>` : "") + chip(p.id)).join("")}</div>`
    : "";
  const specs = speculativeAmong([...(ab.path ?? []).map((p) => p.id), ...(anc?.ids ?? [])]);
  const specHtml = specs.length
    ? `<p class="small spec-note">${SPEC_TAG} This depends on ${specs.length === 1 ? "a speculative link" : "speculative links"}: ${specs.map((r) => esc(relLabel(r))).join("; ")}.</p>`
    : "";
  const commonHtml = anc
    ? `<h3>Common ancestor${anc.common.length > 1 ? "s" : ""}</h3><dl class="kin"><dt></dt><dd>${anc.common.map((c) => chip(c)).join("")}</dd></dl>`
    : "";
  out.innerHTML = `
    <div class="relation"><div><b>${esc(sentence(f, a, b, ab, name))}</b></div>
      ${details.length ? `<div class="detail">${esc(details.join(" · "))}</div>` : ""}</div>
    ${a !== b ? `<div class="relation" style="border-left-color:var(--accent);background:var(--accent-soft)">${esc(sentence(f, b, a, ba, name))}</div>` : ""}
    ${specHtml}
    ${anc && ab.path ? `<div class="hl-choice" role="radiogroup" aria-label="What to highlight">
        <span class="muted small">Highlight</span>
        <div class="seg"><button role="radio" data-hl="ancestors" aria-checked="${kind === "ancestors"}" title="Both people’s lines up to where they meet">Common ancestors</button><button role="radio" data-hl="path" aria-checked="${kind === "path"}" title="The fewest steps between them">Shortest connection</button></div>
      </div>` : ""}
    ${commonHtml}
    ${pathHtml ? `<h3>Shortest connection (${ab.path.length - 1} step${ab.path.length === 2 ? "" : "s"})</h3>${pathHtml}` : ""}
    <div class="btn-row">${ab.path ? `<button data-act="draw">Show on tree</button>` : ""}<button data-act="clear" ${S.path || S.ancestry ? "" : "disabled"}>Clear highlight</button></div>`;
  out.onclick = (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { goTo(go.dataset.go); setTab("relate"); return; }
    const hl = e.target.closest("[data-hl]")?.dataset.hl;
    if (hl) { S.relHighlight = hl; S.path = null; S.ancestry = null; updateRelate(); return; }
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "draw") { showRelation(a, b, kind); updateRelate(); }
    if (act === "clear") { S.path = null; S.ancestry = null; render(); updateRelate(); }
  };
  // Keep the highlight in sync with the two people (only redraw on a change)
  const want = kind === "ancestors" ? anc : ab.path;
  if (!want) return;
  const current = kind === "ancestors"
    ? S.ancestry && S.ancestry.a === a && S.ancestry.b === b
    : !S.ancestry && S.path && S.path[0].id === a && S.path.at(-1).id === b;
  if (current) return;
  S.ancestry = kind === "ancestors" ? anc : null;
  S.path = kind === "ancestors" ? null : ab.path;
  const ids = kind === "ancestors" ? [...anc.ids] : ab.path.map((p) => p.id);
  if (ids.every((id) => S.visible.has(id))) render();
  out.querySelector("[data-act=clear]").disabled = false;
}

// ---------------------------------------------------------------------------
// Outline (checkbox tree)

function buildOutline() {
  const f = S.family, idx = S.idx;
  const used = new Set();
  const doneRels = new Set();
  const personNode = (id) => {
    if (used.has(id)) return { id, ref: true, kids: [] };
    used.add(id);
    const node = { id, kids: [] };
    for (const ri of idx.rels(id)) {
      const r = f.relationships[ri];
      if (!r.partners.includes(id) || doneRels.has(ri)) continue;
      doneRels.add(ri);
      const others = r.partners.filter((x) => x !== id).map((o) => {
        const ref = used.has(o);
        used.add(o);
        return { id: o, ref };
      });
      node.kids.push({ union: ri, partners: others, current: r.current, kids: r.children.map(personNode) });
    }
    return node;
  };
  const roots = [];
  // Top couples first: people with no parents whose partners also have no parents.
  for (const id of f.people.keys()) {
    if (used.has(id) || idx.parents(id).length) continue;
    if (idx.partners(id).some((p) => idx.parents(p.id).length)) continue;
    if (!idx.rels(id).length) continue;
    roots.push(personNode(id));
  }
  // Remaining relationships (e.g. families joined only through a married-in partner)
  f.relationships.forEach((r, ri) => {
    if (doneRels.has(ri)) return;
    const lead = r.partners.find((p) => !used.has(p));
    if (lead) roots.push(personNode(lead));
    else if (!doneRels.has(ri)) {
      doneRels.add(ri);
      roots.push({ union: ri, partners: r.partners.map((p) => ({ id: p, ref: true })), current: r.current, kids: r.children.map(personNode), root: true });
    }
  });
  for (const id of f.people.keys()) if (!used.has(id)) roots.push(personNode(id));
  return roots;
}

/** All person ids under a node (including itself). */
function subtreeIds(node, acc = new Set()) {
  if (node.id && !node.ref) acc.add(node.id);
  if (node.union != null) for (const p of node.partners) if (!p.ref) acc.add(p.id);
  for (const k of node.kids ?? []) subtreeIds(k, acc);
  return acc;
}

let outlineNodes = new Map();
function renderOutline() {
  const roots = buildOutline();
  outlineNodes = new Map();
  let seq = 0;
  const nameSpan = (id) => {
    const cls = ["nm", S.visible.has(id) ? "" : "out", id === S.selected ? "sel" : "", id === S.focus ? "foc" : ""].join(" ");
    return `<span class="${cls}" data-sel="${esc(id)}" title="${S.visible.has(id) ? "" : "Not in current view"}">${esc(name(id))}</span>`;
  };
  const checkbox = (key, ids, selfId) => {
    const on = selfId ? !S.hidden.has(selfId) : true;
    const allOn = [...ids].every((x) => !S.hidden.has(x));
    const noneOn = [...ids].every((x) => S.hidden.has(x));
    const ind = !allOn && !noneOn;
    return `<input type="checkbox" data-key="${key}" ${on && !ind ? "checked" : ""} ${ind ? "data-ind" : ""} aria-label="Show ${esc(selfId ? name(selfId) : "")}" />`;
  };
  const html = (node) => {
    const key = "n" + seq++;
    outlineNodes.set(key, node);
    const ids = subtreeIds(node);
    const hasKids = node.kids?.length > 0;
    const collapsed = S.collapsed.has(node.union != null ? "u" + node.union : node.id);
    const caret = `<button class="caret ${hasKids ? "" : "leaf"}" data-toggle="${esc(node.union != null ? "u" + node.union : node.id)}" aria-label="Expand or collapse">${collapsed ? "▶" : "▼"}</button>`;
    if (node.union != null) {
      const ps = node.partners.map((p) => {
        const k2 = "n" + seq++;
        outlineNodes.set(k2, { id: p.id, kids: [], single: true });
        return p.ref ? `${nameSpan(p.id)}` : `${checkbox(k2, new Set([p.id]), p.id)} ${nameSpan(p.id)}`;
      });
      const label = node.root
        ? `${ps.join(" &amp; ")}`
        : ps.length ? `with ${ps.join(" &amp; ")}${node.current ? "" : ' <span class="ref">(former)</span>'}` : `<span class="ref">children</span>`;
      return `<li class="${collapsed ? "collapsed" : ""}"><div class="ol-row union">${caret}<span class="sym">⚭</span>${label}</div>
        ${hasKids ? `<ul>${node.kids.map(html).join("")}</ul>` : ""}</li>`;
    }
    if (node.ref) return `<li><div class="ol-row">${caret}${nameSpan(node.id)} <span class="ref">↑ listed above</span></div></li>`;
    return `<li class="${collapsed ? "collapsed" : ""}"><div class="ol-row">${caret}${checkbox(key, ids, node.id)} ${nameSpan(node.id)}</div>
      ${hasKids ? `<ul>${node.kids.map(html).join("")}</ul>` : ""}</li>`;
  };
  $("#outline").innerHTML = `<ul>${roots.map(html).join("")}</ul>`;
  for (const cb of $$("#outline input[data-ind]")) cb.indeterminate = true;
  const nHidden = S.hidden.size;
  $("#ol-status").innerHTML = `${S.visible.size} of ${S.family.people.size} shown${nHidden ? ` · ${nHidden} hidden` : ""}${S.degree !== Infinity ? ` · limited to ${S.degree} degree${S.degree > 1 ? "s" : ""} (greyed names are out of range)` : ""}`
    + (nHidden && S.editable ? ` · <button class="link" id="ol-tosv" title="Save to this view: don’t include the hidden people">Save hidden to view</button>` : "");
  const tucked = [...S.hiddenAnc].filter((id) => S.family.people.has(id));
  const stopped = [...S.stopAt].filter((id) => S.family.people.has(id));
  if (tucked.length || stopped.length) {
    $("#ol-status").innerHTML += `<div class="ol-tucked">`
      + tucked.map((id) => `<span>Ancestors hidden: <b>${esc(name(id))}</b> <button class="link" data-show-anc="${esc(id)}">show</button></span>`).join("")
      + stopped.map((id) => `<span>Collapsed at <b>${esc(name(id))}</b> <button class="link" data-unstop="${esc(id)}">expand</button></span>`).join("")
      + `</div>`;
  }
  const tosv = $("#ol-tosv");
  if (tosv) tosv.onclick = () => {
    const ids = [...S.hidden];
    mutate((f) => { for (const id of ids) M.toggleConfigList(M.getConfig(f, S.configName), "skipVisit", id, true); });
    S.hidden.clear();
    refresh();
    toast(`The ${configLabel()} view no longer includes ${ids.length} ${ids.length === 1 ? "person" : "people"}`);
  };
  $("#ol-status").onclick = (e) => {
    const a = e.target.closest("[data-show-anc]"), u = e.target.closest("[data-unstop]");
    if (a) toggleAncestors(a.dataset.showAnc);
    if (u) toggleStop(u.dataset.unstop);
  };
}

$("#outline").addEventListener("click", (e) => {
  const t = e.target;
  const tog = t.closest("[data-toggle]");
  if (tog) {
    const k = tog.dataset.toggle;
    S.collapsed.has(k) ? S.collapsed.delete(k) : S.collapsed.add(k);
    tog.closest("li").classList.toggle("collapsed");
    tog.textContent = S.collapsed.has(k) ? "▶" : "▼";
    return;
  }
  const sel = t.closest("[data-sel]");
  if (sel) { goTo(sel.dataset.sel); setTab("outline"); return; }
  if (t.matches("input[type=checkbox][data-key]")) {
    const node = outlineNodes.get(t.dataset.key);
    const wasInd = t.hasAttribute("data-ind");
    const show = wasInd ? true : t.checked;
    const ids = e.altKey || node.single ? new Set([node.id]) : subtreeIds(node);
    for (const id of ids) show ? S.hidden.delete(id) : S.hidden.add(id);
    if (!show && ids.has(S.focus)) {
      const next = [...S.visible].find((x) => !S.hidden.has(x));
      if (next) S.focus = next;
    }
    render();
    renderToolbar();
    renderOutline();
  }
});
$("#ol-expand").onclick = () => { S.collapsed.clear(); renderOutline(); };
$("#ol-collapse").onclick = () => {
  for (const n of outlineNodes.values()) {
    if (n.kids?.length) S.collapsed.add(n.union != null ? "u" + n.union : n.id);
  }
  renderOutline();
};
$("#ol-showall").onclick = () => { S.hidden.clear(); S.hiddenAnc.clear(); S.stopAt.clear(); S.degree = Infinity; refresh({ frame: "fit" }); };

// ---------------------------------------------------------------------------
// YAML tab

const yamlText = $("#yaml-text");
function renderYaml() {
  if (!S.yamlDirty) {
    yamlText.value = currentYaml();
    $("#yaml-status").innerHTML = `<span class="muted">Live view of the current tree. Edit and press <b>Apply</b>.</span>`;
  }
  $("#yaml-apply").disabled = !S.yamlDirty;
  $("#yaml-revert").disabled = !S.yamlDirty;
}
yamlText.addEventListener("input", () => {
  S.yamlDirty = true;
  $("#yaml-apply").disabled = false;
  $("#yaml-revert").disabled = false;
  $("#yaml-status").innerHTML = `<span style="color:var(--select)">Unapplied edits</span>`;
});
yamlText.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: en } = yamlText;
    yamlText.setRangeText("  ", s, en, "end");
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") $("#yaml-apply").click();
});
$("#yaml-apply").onclick = () => {
  let raw;
  try { raw = jsyaml.load(yamlText.value); } catch (err) {
    $("#yaml-status").innerHTML = `<span style="color:var(--danger)">${esc(err.message.split("\n")[0])}</span>`;
    return;
  }
  const { family, warnings } = M.normalize(raw);
  S.yamlDirty = false;
  const configBefore = JSON.stringify(resolvedConfig());
  mutate((f) => { Object.assign(f, family); });
  S.warnings = warnings;
  // Edited the config being shown (or removed it): show it as it now is
  if (JSON.stringify(resolvedConfig()) !== configBefore) {
    applyConfigView(S.configName);
    refresh({ frame: "fit", tidy: true });
  }
  renderYaml();
  toast("Applied YAML");
};
$("#yaml-revert").onclick = () => { S.yamlDirty = false; renderYaml(); };

$("#yaml-copy").onclick = async () => {
  try { await navigator.clipboard.writeText(yamlText.value); toast("Copied YAML"); } catch { yamlText.select(); toast("Press ⌘C to copy"); }
};

// ---------------------------------------------------------------------------
// Dates: upcoming birthdays and anniversaries (the rules are in dates.js)

const nameLink = (id) => `<a href="#" class="date-name" data-go="${esc(id)}" title="${S.visible.has(id) ? "Select" : "Not in view — click to go there"}">${esc(name(id))}</a>`;
const nameLinks = (ids) => ids.map(nameLink).join(" &amp; ");

/** "turns 67", "turns about 31", "18 years", or just what it is when the year isn't known. */
function occasion({ kind, years, approx }) {
  if (!years) return kind;
  const n = `${approx ? "about " : ""}${years}`;
  return kind === "birthday" ? `turns ${n}` : `${n} year${years === 1 ? "" : "s"} married`;
}

function renderDates() {
  const today = calendarDay(new Date());
  const all = S.datesOf === "all";
  for (const b of $$("#dates-of button")) b.setAttribute("aria-checked", String(b.dataset.of === S.datesOf));
  const { events, incomplete, undated } = upcomingDates(S.family, today, all ? undefined : (ids) => ids.some((id) => S.visible.has(id)));

  const isToday = ({ on }) => on.year === today.year && on.month === today.month && on.day === today.day;
  const heading = (e) => (isToday(e) ? "Today" : `${MONTH_NAMES[e.on.month - 1]}${e.on.year === today.year ? "" : ` ${e.on.year}`}`);
  const row = (e) => `<li><span class="date-day"${e.on.day ? "" : ` title="Day not known"`}>${e.on.day ?? "?"}</span>
    <span class="date-who">${nameLinks(e.ids)}</span><span class="date-what">${occasion(e)}</span></li>`;
  const sections = d3.groups(events, heading).map(([h, es]) => `<h3>${h}</h3><ul class="dates">${es.map(row).join("")}</ul>`);

  const dayFormats = DATE_FORMATS.map((x) => x.example).filter((x) => parseDate(x).day);
  const wasOpen = new Set($$("#dates-out details[open]").map((d) => d.dataset.gap)); // stay open across re-renders
  const gap = (key, title, body) => `<details data-gap="${key}" ${wasOpen.has(key) ? "open" : ""}><summary>${title}</summary>${body}</details>`;
  const gaps = [
    incomplete.length ? gap("incomplete", `${incomplete.length} incomplete date${incomplete.length === 1 ? "" : "s"}`,
      `<p class="small muted">No month is recorded, or the date isn’t in a format the viewer understands.${S.editable ? ` To list one, write it like ${dayFormats.map((x) => `<code>${esc(x)}</code>`).join(", ")}.` : ""}</p>
      <ul class="dates">${incomplete.map((x) => `<li><span class="date-who">${nameLinks(x.ids)}</span><span class="date-what">${x.kind === "birthday" ? "born" : "married"} ${esc(x.value)}</span></li>`).join("")}</ul>`) : "",
    undated.length ? gap("undated", `${undated.length} ${undated.length === 1 ? "person" : "people"} with no birth or death date`,
      `<p class="date-undated">${undated.map(nameLink).join(", ")}</p>`) : "",
  ].join("");
  $("#dates-out").innerHTML = (sections.join("") || `<p class="none">No birthdays or anniversaries ${all ? "in this file" : "among the people shown"}.</p>`)
    + (gaps && `<h3>Not listed</h3><div class="date-gaps">${gaps}</div>`);
}

$("#pane-dates").addEventListener("click", (e) => {
  const of = e.target.closest("#dates-of button");
  if (of) { S.datesOf = of.dataset.of; renderDates(); syncUrl(); return; }
  const go = e.target.closest("[data-go]");
  if (go) { e.preventDefault(); goTo(go.dataset.go); setTab("dates"); }
});

// ---------------------------------------------------------------------------
// Views tab: switch between the file's configs (called views in the UI), and
// edit them. Viewers (view-only) can switch and revert; editing needs edit mode.

// Person lists of a view, as headings: expand / skipExpansion / skipVisit
const CONFIG_LISTS = [
  ["expand", "Show hidden relatives for…"],
  ["skipExpansion", "Don’t include relatives beyond…"],
  ["skipVisit", "Don’t include…"],
];
// What each field is called in the Views tab
const CONFIG_LABELS = {
  origin: "origin", view: "view", degrees: "degrees", partnerSteps: "partner steps", siblingSteps: "sibling steps",
  showYears: "years on boxes", showBadges: "badges", highlightLineage: "lineage highlight", unnamed: "people with no name", englishFirst: "English names first",
};
const VIEW_NAMES = { family: "Family", ancestors: "Ancestors", descendants: "Descendants" };

/** "Family of Prince William, 2 degrees" */
function configSummary(n) {
  const c = M.resolveConfig(S.family, M.getConfig(S.family, n), { editable: S.fullEdit });
  const fam = c.mode === "family";
  const view = { family: "Family", anc: "Ancestors", desc: "Descendants" }[c.mode];
  const deg = c.degree === Infinity ? (fam ? "everyone" : "all generations") : `${c.degree} ${fam ? "degree" : "generation"}${c.degree === 1 ? "" : "s"}`;
  return `${view} of ${name(c.focus)}, ${deg}`;
}

function renderConfigs() {
  const pane = $("#pane-views");
  const f = S.family;
  const n = S.configName;
  const cfg = activeConfig();
  const c = resolvedConfig();
  const v = M.viewToConfig(c);
  const isDefault = (x) => x === f.defaultConfig || (x == null && !f.defaultConfig);
  const tag = (t, title = "") => `<span class="cfg-tag" title="${esc(title)}">${t}</span>`;
  const english = M.englishFirstApplies(f) || cfg.englishFirst !== undefined;
  const unset = Object.keys(CONFIG_LABELS).filter((k) => cfg[k] === undefined && (k !== "englishFirst" || english));

  const list = M.configNames(f).map((x) => `<button class="cfg-item${x === n ? " on" : ""}" data-cfg="${esc(x ?? "")}" aria-pressed="${x === n}">
      <span class="cfg-title">${esc(x ?? "Default")}${x != null && isDefault(x) ? tag("default") : ""}</span>
      <span class="cfg-sum">${esc(configSummary(x))}</span></button>`).join("");

  const status = viewDiffersFromConfig()
    ? `<div class="cfg-status">What’s shown has changed from this view.<br>
        ${ED(`<button data-act="cfg-save" title="Save what’s shown now as this view: the focus, degrees, settings, relatives shown with badges, and anyone hidden or collapsed">Save to view</button>`)}
        <button data-act="cfg-revert" title="Go back to this view as saved">Revert</button></div>`
    : `<div class="cfg-status same">Showing this view as saved.</div>`;

  const sel = (k, opts) => `<select data-cfg-field="${k}">${opts.map(([val, text]) => `<option value="${esc(val)}" ${String(v[k]) === String(val) ? "selected" : ""}>${esc(text)}</option>`).join("")}</select>`;
  const seg = (k, vals) => `<div class="seg" role="radiogroup" data-cfg-field="${k}">${vals.map((x) => `<button role="radio" data-v="${x}" aria-checked="${v[k] === x}">${x}</button>`).join("")}</div>`;
  const degrees = [...new Set([...DEGREES.filter(Number.isFinite), ...(Number.isFinite(c.degree) ? [c.degree] : [])])].sort((a, b) => a - b);
  const chk = (k) => `<input type="checkbox" data-cfg-field="${k}" ${v[k] ? "checked" : ""} />`;
  const row = (label, k, control, text) => `<div class="field cfg-field"><span>${label}</span>${S.editable ? control : `<span>${text}</span>`}</div>`;
  const people = (k) => {
    const chips = (cfg[k] ?? []).map((id) => {
      const known = f.people.has(id);
      return `<span class="pchip cfg-chip${S.visible.has(id) ? "" : " out"}"><span ${known ? `data-go="${esc(id)}" title="${S.visible.has(id) ? "Select" : "Not shown — click to go there"}"` : `title="Not in this file"`}>${esc(known ? name(id) : id)}</span>${ED(`<button class="xbtn" data-cfg-remove="${k}" data-id="${esc(id)}" title="Remove">✕</button>`)}</span>`;
    }).join("");
    return `<div class="cfg-chips">${chips || `<span class="none">Nobody</span>`}</div>
      ${ED(`<input class="cfg-add" data-cfg-list="${k}" placeholder="Add a person…" autocomplete="off" spellcheck="false" />`)}`;
  };

  pane.innerHTML = `
    ${warningsHtml()}
    <div class="cfg-list">${list}</div>
    ${ED(`<div class="btn-row"><button data-act="cfg-new" title="Save what’s shown now as a new view">+ New view from what’s shown</button></div>`)}
    <h3>${esc(n ?? "Default")} view</h3>
    ${status}
    ${ED(`<label class="field"><span>Name</span><input id="cfg-name" value="${esc(n ?? "")}" placeholder="none (unnamed default)" spellcheck="false" /><span class="err" id="cfg-name-err"></span></label>`)}
    ${row("Origin", "origin", `<input id="cfg-origin" autocomplete="off" spellcheck="false" />`, esc(name(c.focus)))}
    ${row("View", "view", sel("view", Object.entries(VIEW_NAMES)), VIEW_NAMES[v.view])}
    ${row(v.view === "family" ? "Degrees" : "Generations", "degrees", sel("degrees", [...degrees.map((d) => [d, String(d)]), ["all", "All"]]), v.degrees === "all" ? "All" : v.degrees)}
    ${row("Partner steps", "partnerSteps", seg("partnerSteps", [0, 1]), v.partnerSteps)}
    ${row("Sibling steps", "siblingSteps", seg("siblingSteps", [1, 2]), v.siblingSteps)}
    ${row("Years on boxes", "showYears", chk("showYears"), v.showYears ? "Shown" : "Hidden")}
    ${row("Badges", "showBadges", chk("showBadges"), v.showBadges ? "Shown" : "Hidden")}
    ${row("Lineage highlight", "highlightLineage", chk("highlightLineage"), v.highlightLineage ? "On" : "Off")}
    ${english ? row("English first", "englishFirst", chk("englishFirst"), v.englishFirst ? "On" : "Off") : ""}
    ${row("No name", "unnamed", `<select data-cfg-field="unnamed">${[["", "Default (identifier; “Name unknown” when view-only)"], ...M.UNNAMED.map((x) => [x, UNNAMED_LABELS[x]])]
      .map(([val, text]) => `<option value="${val}" ${(cfg.unnamed ?? "") === val ? "selected" : ""}>${esc(text)}</option>`).join("")}</select>`, UNNAMED_LABELS[v.unnamed])}
    ${unset.length ? `<p class="small muted" style="margin:2px 0 0">Using default values for ${unset.map((k) => CONFIG_LABELS[k]).join(", ")}.</p>` : ""}
    ${CONFIG_LISTS.map(([k, title]) => `<h4>${title}</h4>${people(k)}`).join("")}
    ${ED(`<h4>Other fields</h4>${customFieldsHtml(cfg.extra, Object.keys(M.CONFIG_FIELDS), "config")}
      <div class="btn-row">
        ${isDefault(n) ? `<button disabled title="The file opens with this view">Default view</button>` : `<button data-act="cfg-default" title="Open the file with this view">Make default</button>`}
        ${isDefault(n) ? "" : `<button class="danger" data-act="cfg-delete">Delete view</button>`}
      </div>`)}
  `;
  if (!S.editable) return;
  makePicker($("#cfg-origin"), { onPick: (id) => editConfig({ origin: id }) }).set(c.focus);
  for (const input of $$(".cfg-add", pane)) makePicker(input, { onPick: (id) => editConfigList(input.dataset.cfgList, id, true) });
}

/** Change fields of the active config, then show it as it now is. */
function editConfig(fields) {
  mutate((f) => M.setConfigFields(M.getConfig(f, S.configName), fields), { reapply: true });
}
/** Add `id` to, or remove them from, a person list of the active config. */
function editConfigList(key, id, on) {
  // Skips apply to the view as it is; open badges are replayed from the start
  mutate((f) => M.toggleConfigList(M.getConfig(f, S.configName), key, id, on), { reapply: key === "expand" });
}

const configsPane = $("#pane-views");
configsPane.addEventListener("click", (e) => {
  const t = e.target;
  const go = t.closest("[data-go]");
  if (go) { goTo(go.dataset.go); setTab("views"); return; }
  const item = t.closest("[data-cfg]");
  if (item) { const x = item.dataset.cfg || null; if (x !== S.configName) switchConfig(x); return; }
  const rm = t.closest("[data-cfg-remove]");
  if (rm) { editConfigList(rm.dataset.cfgRemove, rm.dataset.id, false); return; }
  const segBtn = t.closest(".seg[data-cfg-field] button");
  if (segBtn) { editConfig({ [segBtn.parentElement.dataset.cfgField]: Number(segBtn.dataset.v) }); return; }
  const a = t.closest("[data-act]");
  if (!a) return;
  const act = a.dataset.act;
  if (act === "cf-add" || act === "cf-del") customFieldClick(a, () => activeConfig().extra, Object.keys(M.CONFIG_FIELDS));
  else if (act === "cfg-save") saveViewToConfig();
  else if (act === "cfg-revert") switchConfig(S.configName);
  else if (act === "cfg-new") newConfigFromView();
  else if (act === "cfg-default") {
    const kept = mutate((f) => M.setDefaultConfig(f, S.configName));
    toast(`The file now opens with the ${configLabel()} view${kept ? ` (the old default is kept as ${kept})` : ""}`);
  } else if (act === "cfg-delete") {
    if (!a.classList.contains("armed")) {
      a.classList.add("armed");
      a.textContent = "Click again to delete";
      setTimeout(() => { a.classList.remove("armed"); a.textContent = "Delete view"; }, 3000);
      return;
    }
    const gone = S.configName;
    mutate((f) => { M.deleteConfig(f, gone); S.configName = f.defaultConfig; }, { reapply: true });
    toast(`Deleted the ${gone} view`);
  }
});
configsPane.addEventListener("change", (e) => {
  const t = e.target;
  if (t.matches("input[type=checkbox][data-cfg-field]")) editConfig({ [t.dataset.cfgField]: t.checked });
  else if (t.matches("select[data-cfg-field]")) {
    const k = t.dataset.cfgField;
    editConfig({ [k]: k === "degrees" && t.value !== "all" ? Number(t.value) : t.value || null });
  } else if (t.id === "cfg-name") {
    const next = t.value.trim();
    if (next === (S.configName ?? "")) return;
    const err = M.configNameError(S.family, next);
    if (err) { $("#cfg-name-err").textContent = err; return; }
    mutate((f) => { M.renameConfig(f, S.configName, next); S.configName = next; });
  } else if (t.matches(".cf-val, .cf-key")) customFieldChange(t, () => activeConfig().extra, Object.keys(M.CONFIG_FIELDS));
});

// ---------------------------------------------------------------------------
// Boot

window.addEventListener("resize", () => {});
(async function boot() {
  document.body.classList.add("readonly"); // until we know the file (below)
  onPhone = !!window.matchMedia?.("(max-width: 820px)").matches;
  // On a phone the side panel would take half the screen; start with it closed (☰ opens it).
  // panel=closed starts it closed on any screen (a viewing-only site, say); clicking someone opens it.
  if (window.matchMedia?.("(max-width: 820px)").matches || new URLSearchParams(location.search).get("panel") === "closed") {
    document.body.classList.add("side-closed");
  }
  // A browser that cached an older model.js alongside this app.js would crash
  // part-way through loading; say what's wrong instead.
  if (!M.PERSON_FIELDS || !M.RELATIONSHIP_FIELDS) {
    showBanner(`<span>The browser loaded an out-of-date copy of the viewer. Reload the page without the cache (Safari: ⌥⌘R; Chrome: ⇧⌘R). Serving with <code>python serve.py</code> prevents this.</span>`, [["Reload", () => location.reload()]]);
    return;
  }
  const files = await discoverExamples();
  const params = new URLSearchParams(location.search);
  const draft = localStorageSafe.get(DRAFT_KEY);
  const want = params.get("file");
  const first = want ?? (files.includes("example.yaml") ? "example.yaml" : files[0]);
  // A file the host can save opens for viewing, with an Edit button if it takes this
  // person's edits. So does any file on a phone, where edits are hard to get off the
  // device otherwise. Any other file opens with editing on. ?edit=1 / ?edit=0 overrides.
  {
    const e = params.get("edit");
    askEdit = e !== "0" && e !== "1" && (onPhone || fileSaves.has(first));
    S.editable = S.fullEdit = S.canEdit = e === "1" || (e !== "0" && !askEdit);
    S.yamlTab = !onPhone || e === "1";
    document.body.classList.toggle("readonly", !S.editable);
    document.body.classList.toggle("no-yaml", !S.yamlTab);
  }
  await loadUrl(first.includes("/") ? first : "examples/" + first, first.split("/").pop());
  // Restore the view described by the URL (see syncUrl)
  const has = (id) => id && S.family.people.has(id);
  if (S.family.configs.has(params.get("config"))) applyConfigView(params.get("config"));
  for (const [key, param, ok] of [["partnerCost", "partner", [0, 1]], ["siblingCost", "sibling", [1, 2]]]) {
    const v = params.get(param);
    if (v && ok.includes(Number(v))) S[key] = Number(v);
  }
  syncViewControls();
  const deg = params.get("deg");
  if (deg) S.degree = deg === "all" ? Infinity : Math.max(1, Number(deg) || 1);
  if (["family", "anc", "desc"].includes(params.get("mode"))) S.mode = params.get("mode");
  if (params.get("focus") === "") { S.focus = null; refresh({ frame: "fit" }); }
  else if (has(params.get("focus"))) setFocus(params.get("focus"), { frame: "auto" });
  else refresh({ frame: "auto" });
  const sel = params.get("sel");
  if (sel === "") S.selected = null;
  else if (has(sel)) {
    S.selected = sel;
    if (!computeVisible().has(sel)) S.extra.add(sel);
  }
  const relParam = Number(params.get("rel"));
  if (params.get("rel") !== null && S.family.relationships[relParam]) { S.selRel = S.family.relationships[relParam]; S.selected = null; }
  for (const id of (params.get("hideanc") ?? "").split(",")) if (has(id)) S.hiddenAnc.add(id);
  for (const id of (params.get("stop") ?? "").split(",")) if (has(id)) S.stopAt.add(id);
  if (has(params.get("a"))) relPickA.set(params.get("a"));
  if (has(params.get("b"))) relPickB.set(params.get("b"));
  const tab = params.get("tab") === "configs" ? "views" : params.get("tab");
  if (params.get("dates") === "all") S.datesOf = "all";
  if (["person", "relate", "outline", "dates", "views", "yaml"].includes(tab)) S.tab = tab;
  S.booting = false;
  setTab(S.tab);
  refresh({ tidy: true });
  if (params.get("show") === "timeline") setPicture("timeline");
  S.initialView = { fileName: S.fileName, configName: S.configName, focus: S.focus, mode: S.mode, degree: S.degree, selected: S.selected,
    partnerCost: S.partnerCost, siblingCost: S.siblingCost, showDates: S.showDates, badges: S.badges, lineage: S.lineage, unnamed: S.unnamed, englishFirst: S.englishFirst, hiddenAnc: [...S.hiddenAnc], stopAt: [...S.stopAt] };
  if (S.tab === "relate" && relPickA.id && relPickB.id && S.path) render({ frame: "fit" });
  await saveReady; // whether they can edit may be up to the host
  if (S.canEdit && draft?.yaml) askDraft(draft);
})();
