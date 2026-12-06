// UI: state, d3 rendering, search, panels, outline, editing, YAML I/O.
/* global d3, jsyaml */

import * as M from "./model.js";
import { describe, sentence } from "./kinship.js";
import { computeLayout, DIM } from "./layout.js";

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
  partnerCost: 0,
  respectSkipExp: true,
  badges: true,
  hidden: new Set(),
  extra: new Set(), // people revealed beyond the degree limit (badge clicks, paths, new people)
  path: null, // [{id, kind}] highlighted relationship path
  tab: "person",
  visible: new Set(),
  layout: null,
  prevPos: new Map(),
  dirty: false,
  addMode: null,
  collapsed: new Set(),
  yamlDirty: false,
};
S.idx = M.buildIndex(S.family);

const name = (id) => M.displayName(S.family, id);

// ---------------------------------------------------------------------------
// Visibility

function computeVisible() {
  const f = S.family;
  const blocked = S.hidden;
  const dist = M.distances(S.idx, S.focus, {
    maxDepth: S.degree,
    partnerCost: S.partnerCost,
    blocked,
    noExpand: S.respectSkipExp ? new Set(f.config.skipExpansion) : new Set(),
  });
  const vis = new Set(dist.keys());
  if (S.degree === Infinity) for (const id of f.people.keys()) if (!blocked.has(id)) vis.add(id);
  for (const id of S.extra) if (f.people.has(id) && !blocked.has(id)) vis.add(id);
  return vis;
}

function hiddenRelatives(id) {
  let n = 0;
  const seen = new Set();
  for (const nb of S.idx.neighbors(id)) {
    if (seen.has(nb.id)) continue;
    seen.add(nb.id);
    if (!S.visible.has(nb.id) && !S.hidden.has(nb.id)) n++;
  }
  return n;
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
  const nm = p.name || id;
  const sub = p.secondaryName ? String(p.secondaryName) : "";
  const key = nm + "\u0000" + sub;
  if (labelCache.has(key)) return labelCache.get(key);
  const maxW = DIM.W - 18;
  const maxLines = sub ? 2 : 3;
  let size = 14, lines;
  for (size of [14, 13, 12, 11]) {
    lines = wrap(nm, size, maxW);
    if (lines.length <= (size >= 13 ? 2 : maxLines) && lines.every((l) => textWidth(l, size) <= maxW)) break;
  }
  if (lines.length > maxLines) lines = [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")];
  lines = lines.map((l) => truncate(l, size, maxW));
  const subLine = sub ? truncate(sub, 11, maxW, 400) : "";
  const lh = size * 1.18;
  const total = lines.length * lh + (subLine ? 15 : 0);
  const y0 = -total / 2 + size * 0.86;
  const out = { lines: lines.map((t, i) => ({ t, y: y0 + i * lh })), size, sub: subLine, subY: y0 + lines.length * lh + 2 };
  labelCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------------------
// D3 scene

const svg = d3.select("#svg");
const view = svg.append("g").attr("class", "tree");
const gLinks = view.append("g").attr("class", "links");
const gNodes = view.append("g").attr("class", "nodes");
const zoom = d3.zoom().scaleExtent([0.08, 2.5]).on("zoom", (e) => view.attr("transform", e.transform));
svg.call(zoom).on("dblclick.zoom", null);
svg.on("click", (e) => { if (e.target === svg.node()) clearPath(); });

let layoutCache = { key: null, L: null };
function render({ frame = null } = {}) {
  S.visible = computeVisible();
  // Layout is the expensive part (~200 ms for a 125-person tree); selection and
  // highlighting don't change it, so reuse it until data, focus or visibility change.
  const key = `${S.famVersion}|${S.focus}|${[...S.visible].sort().join("\u0000")}`;
  if (layoutCache.key !== key) layoutCache = { key, L: computeLayout(S.family, S.visible, S.focus) };
  const L = layoutCache.L;
  S.layout = L;
  const T = d3.transition().duration(450).ease(d3.easeCubicOut);
  const pos = new Map(L.nodes.map((n) => [n.id, n]));

  $("#empty").hidden = L.nodes.length > 0;

  // Path highlighting
  const pathIds = new Set(S.path?.map((p) => p.id) ?? []);
  const pairs = [];
  if (S.path) for (let i = 1; i < S.path.length; i++) pairs.push([S.path[i - 1].id, S.path[i].id]);
  const onPath = (l) => pairs.some(([a, b]) => {
    if (l.type === "partner") return l.ids.includes(a) && l.ids.includes(b);
    const c = l.ids.at(-1);
    return (c === a && l.ids.slice(0, -1).includes(b)) || (c === b && l.ids.slice(0, -1).includes(a));
  });
  view.classed("has-path", !!S.path && S.path.length > 1);

  // Links
  gLinks.selectAll("path.link")
    .data(L.links, (d) => d.key + "|" + d.d.replace(/[\d.-]+/g, "")) // re-enter when the shape changes
    .join(
      (enter) => enter.append("path").attr("class", "link").attr("d", (d) => d.d).style("opacity", 0)
        .call((s) => s.transition(T).delay(150).style("opacity", 1)),
      (update) => update.call((s) => s.transition(T).attr("d", (d) => d.d).style("opacity", 1)),
      (exit) => exit.transition(T).duration(200).style("opacity", 0).remove()
    )
    .classed("dashed", (d) => d.dashed)
    .classed("on-path", onPath);

  // Nodes
  const startPos = (d) => {
    const prev = S.prevPos.get(d.id);
    if (prev) return prev;
    for (const nb of S.idx.neighbors(d.id)) if (S.prevPos.has(nb.id)) return S.prevPos.get(nb.id);
    return d;
  };
  const nodes = gNodes.selectAll("g.node").data(L.nodes, (d) => d.id).join(
    (enter) => {
      const g = enter.append("g").attr("class", "node")
        .attr("transform", (d) => { const p = startPos(d); return `translate(${p.x},${p.y})`; })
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
      b.on("click", (e, d) => { e.stopPropagation(); expand(d.id); })
        .on("dblclick", (e) => e.stopPropagation());
      return g;
    },
    (update) => update,
    (exit) => exit.transition(T).duration(220).style("opacity", 0).remove()
  );
  nodes.transition(T).attr("transform", (d) => `translate(${d.x},${d.y})`).style("opacity", 1);
  nodes
    .classed("focus", (d) => d.id === S.focus)
    .classed("selected", (d) => d.id === S.selected)
    .classed("on-path", (d) => pathIds.has(d.id));
  nodes.select("g.label").each(function (d) {
    const lb = label(d.id);
    const g = d3.select(this);
    g.selectAll("text.name").data(lb.lines).join("text").attr("class", "name")
      .attr("y", (l) => l.y).style("font-size", lb.size + "px").text((l) => l.t);
    g.selectAll("text.sub").data(lb.sub ? [lb] : []).join("text").attr("class", "sub")
      .attr("y", (l) => l.subY).style("font-size", "11px").text((l) => l.sub);
  });
  nodes.each(function (d) {
    const n = S.badges ? hiddenRelatives(d.id) : 0;
    const b = d3.select(this).select(".badge").attr("display", n ? null : "none");
    b.select("text").text("+" + n);
    b.select("title").text(`${n} relative${n === 1 ? "" : "s"} not shown — click to reveal`);
  });
  nodes.select(".box").attr("aria-label", (d) => name(d.id));
  nodes.selectAll("title.nm").data((d) => [d]).join("title").attr("class", "nm").text((d) => name(d.id) + "\n(double-click to focus)");

  S.prevPos = new Map(L.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  if (frame) frameView(frame, pos);
}

function frameView(mode, pos) {
  const { width, height } = svg.node().getBoundingClientRect();
  const b = S.layout.bounds;
  if (!b.w) return;
  const pad = 40;
  const fitK = Math.min((width - pad * 2) / b.w, (height - pad * 2) / (b.h + 20), 1.2);
  const cur = d3.zoomTransform(svg.node());
  let t;
  if (mode === "fit" || (mode === "auto" && fitK >= 0.55)) {
    t = d3.zoomIdentity.translate(width / 2, height / 2).scale(fitK).translate(-(b.x + b.w / 2), -(b.y + b.h / 2));
  } else {
    const id = mode === "auto" ? S.focus : mode;
    const p = pos.get(id);
    if (!p) return;
    const k = Math.max(cur.k, 0.7);
    t = d3.zoomIdentity.translate(width / 2, height / 2).scale(k).translate(-p.x, -p.y);
  }
  svg.transition().duration(550).ease(d3.easeCubicInOut).call(zoom.transform, t);
}

function centerOn(id) {
  const p = S.layout?.nodes.find((n) => n.id === id);
  if (p) frameView(id, new Map([[id, p]]));
}

function flash(id) {
  const n = gNodes.selectAll("g.node").filter((d) => d.id === id);
  n.classed("flash", false);
  requestAnimationFrame(() => n.classed("flash", true));
  setTimeout(() => n.classed("flash", false), 2600);
}

// ---------------------------------------------------------------------------
// Actions

function refresh(opts = {}) {
  render(opts);
  renderToolbar();
  renderSide();
}

function setFocus(id, { frame = "auto" } = {}) {
  if (!S.family.people.has(id)) return;
  S.focus = id;
  S.selected = id;
  S.extra.clear();
  S.hidden.delete(id);
  refresh({ frame });
}

function select(id, { center = false } = {}) {
  S.selected = id;
  S.addMode = null;
  if (S.tab !== "person" && S.tab !== "relate" && S.tab !== "outline") setTab("person");
  refresh();
  if (center) centerOn(id);
}

function goTo(id) {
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

function expand(id) {
  for (const nb of S.idx.neighbors(id)) if (!S.hidden.has(nb.id)) S.extra.add(nb.id);
  S.extra.add(id);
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
}

function clearPath() {
  if (!S.path) return;
  S.path = null;
  render();
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2200);
}

/** Apply an edit with undo support. */
function mutate(fn, { reveal = [] } = {}) {
  S.history.push(snap());
  if (S.history.length > 200) S.history.shift();
  S.future = [];
  const result = fn(S.family);
  afterFamilyChange();
  for (const id of reveal) if (id && S.family.people.has(id)) S.extra.add(id);
  S.dirty = true;
  saveDraft();
  refresh();
  return result;
}

function afterFamilyChange() {
  S.famVersion = (S.famVersion ?? 0) + 1;
  S.idx = M.buildIndex(S.family);
  labelCache.clear();
  const has = (id) => id && S.family.people.has(id);
  if (!has(S.focus)) S.focus = S.family.config.origin ?? S.family.people.keys().next().value ?? null;
  if (!has(S.selected)) S.selected = null;
  for (const set of [S.hidden, S.extra]) for (const id of set) if (!has(id)) set.delete(id);
  if (S.path && !S.path.every((p) => has(p.id))) S.path = null;
  if (!S.yamlDirty) S.yamlStale = true;
}

/** Undo entries capture the view too, so undoing a delete brings the person back into view. */
function snap() {
  return { family: M.cloneFamily(S.family), focus: S.focus, selected: S.selected, extra: new Set(S.extra) };
}
function restoreSnap(s) {
  S.family = s.family;
  S.focus = s.focus;
  S.selected = s.selected;
  S.extra = new Set(s.extra);
}

function undo() {
  if (!S.history.length) return;
  S.future.push(snap());
  restoreSnap(S.history.pop());
  afterFamilyChange();
  saveDraft();
  refresh();
  toast("Undone");
}
function redo() {
  if (!S.future.length) return;
  S.history.push(snap());
  restoreSnap(S.future.pop());
  afterFamilyChange();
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
  S.history = [];
  S.future = [];
  S.hidden = new Set(family.config.skipVisit);
  S.extra.clear();
  S.path = null;
  S.collapsed.clear();
  S.dirty = fromDraft;
  S.yamlDirty = false;
  afterFamilyChange();
  S.focus = family.config.origin;
  S.selected = S.focus;
  S.degree = family.people.size > 150 ? 3 : Infinity;
  S.prevPos = new Map();
  if (!fromDraft) localStorageSafe.remove(DRAFT_KEY);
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
      S.fileParam = url.startsWith("../examples/") ? url.slice("../examples/".length) : url;
      syncUrl();
    }
  } catch (err) {
    toast("Couldn’t load " + url);
    showBanner(`<span>Couldn’t load <code>${esc(url)}</code> (${esc(err.message)}). Serve the repo root over HTTP, or use <b>Open…</b>.</span>`, [["Dismiss", hideBanner]]);
  }
}

async function discoverExamples() {
  const sel = $("#file-select");
  let files = [];
  try {
    const res = await fetch("../examples/");
    if (res.ok) {
      const html = await res.text();
      files = [...html.matchAll(/href="([^"?#]+\.ya?ml)"/gi)].map((m) => decodeURIComponent(m[1].split("/").pop()));
    }
  } catch { /* directory listing unavailable */ }
  if (!files.length) files = ["example.yaml"];
  files = [...new Set(files)].sort();
  sel.innerHTML = `<option value="" disabled>Examples</option>` + files.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
  return files;
}

function currentYaml() {
  return M.toYaml(S.family, jsyaml.dump);
}

function exportYaml() {
  const blob = new Blob([currentYaml()], { type: "text/yaml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = S.fileName.replace(/(\.edited)?\.ya?ml$/i, "") + (S.dirty ? ".edited" : "") + ".yaml";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Downloaded ${a.download}`);
}

const localStorageSafe = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
function saveDraft() {
  localStorageSafe.set(DRAFT_KEY, { fileName: S.fileName, yaml: currentYaml(), savedAt: Date.now() });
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
}
function hideBanner() { $("#banner").hidden = true; }

// ---------------------------------------------------------------------------
// Search + pickers (shared dropdown)

const fold = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
function searchPeople(q, limit = 12) {
  q = fold(q).trim();
  if (!q) return [];
  const toks = q.split(/\s+/);
  const out = [];
  for (const [id, p] of S.family.people) {
    const hay = fold(`${p.name ?? ""} ${p.secondaryName ?? ""} ${id}`);
    if (!toks.every((t) => hay.includes(t))) continue;
    const nm = fold(p.name ?? id);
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
          const p = S.family.people.get(id) || {};
          const where = !S.visible.has(id) ? " · not in view" : "";
          return `<li data-id="${esc(id)}" class="${i === active ? "active" : ""}"><span>${esc(name(id))}</span><span class="meta">${esc(p.secondaryName ? p.secondaryName + " · " : "")}${esc(id)}${where}</span></li>`;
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
    if (S.fileParam) p.set("file", S.fileParam);
    if (S.focus) p.set("focus", S.focus);
    p.set("deg", S.degree === Infinity ? "all" : String(S.degree));
    if (S.selected && S.selected !== S.focus) p.set("sel", S.selected);
    if (S.tab !== "person") p.set("tab", S.tab);
    if (S.tab === "relate" && relPickA.id && relPickB.id) { p.set("a", relPickA.id); p.set("b", relPickB.id); }
    const qs = p.toString();
    if (qs !== location.search.slice(1)) {
      try { history.replaceState(history.state, "", `${location.pathname}?${qs}${location.hash}`); } catch { /* sandboxed */ }
    }
  }, 120);
}

function renderToolbar() {
  syncUrl();
  $("#deg-seg").innerHTML = DEGREES.map((d) => {
    const lbl = d === Infinity ? "All" : d;
    return `<button role="radio" aria-checked="${S.degree === d}" data-deg="${d}" title="${d === Infinity ? "Everyone" : `Up to ${d} step${d > 1 ? "s" : ""} from the focus person`}">${lbl}</button>`;
  }).join("");
  $("#focus-chip").textContent = S.focus ? name(S.focus) : "—";
  $("#undo-btn").disabled = !S.history.length;
  $("#redo-btn").disabled = !S.future.length;
  $("#export-btn").textContent = S.dirty ? "Export YAML •" : "Export YAML";
  document.title = `${S.dirty ? "• " : ""}${S.fileName} — Family Tree`;
  const sel = $("#file-select");
  sel.value = [...sel.options].some((o) => o.value === S.fileName) ? S.fileName : "";
}

$("#deg-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-deg]");
  if (!b) return;
  S.degree = Number(b.dataset.deg);
  refresh({ frame: "auto" });
});
$("#focus-chip").onclick = () => { if (S.focus) { select(S.focus); centerOn(S.focus); } };
$("#opt-partner").onchange = (e) => { S.partnerCost = e.target.checked ? 1 : 0; refresh({ frame: "auto" }); };
$("#opt-skipexp").onchange = (e) => { S.respectSkipExp = e.target.checked; refresh({ frame: "auto" }); };
$("#opt-badges").onchange = (e) => { S.badges = e.target.checked; render(); };
$("#undo-btn").onclick = undo;
$("#redo-btn").onclick = redo;
$("#fit-btn").onclick = () => frameView("fit");
$("#export-btn").onclick = exportYaml;
$("#side-btn").onclick = () => { document.body.classList.toggle("side-closed"); };
$("#open-btn").onclick = () => $("#file-input").click();
$("#file-input").onchange = async (e) => {
  const file = e.target.files[0];
  if (file) loadText(await file.text(), file.name);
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
  if (e.target.value) loadUrl("../examples/" + e.target.value, e.target.value);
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
  if (file) loadText(await file.text(), file.name);
});

// Keyboard
window.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === "y" && !typing) { e.preventDefault(); redo(); return; }
  if (typing || mod || e.altKey) return;
  if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
  else if (e.key === "Escape") { S.path = null; S.selected = null; refresh(); }
  else if (e.key === "f" && S.selected) setFocus(S.selected);
  else if (e.key === "0") frameView("fit");
  else if (e.key === "c" && S.selected) centerOn(S.selected);
  else if (/^[1-6]$/.test(e.key)) { S.degree = Number(e.key); refresh({ frame: "auto" }); }
  else if (e.key === "a") { S.degree = Infinity; refresh({ frame: "auto" }); }
});

// ---------------------------------------------------------------------------
// Side panel

function setTab(tab) {
  S.tab = tab;
  for (const b of $$(".tabs button")) b.classList.toggle("active", b.dataset.tab === tab);
  for (const p of $$(".pane")) p.hidden = p.id !== "pane-" + tab;
  renderSide();
  syncUrl();
}
$(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (b) setTab(b.dataset.tab);
});

function renderSide() {
  if (S.tab === "person") renderPerson();
  else if (S.tab === "relate") updateRelate();
  else if (S.tab === "outline") renderOutline();
  else if (S.tab === "yaml") renderYaml();
}

function chip(id, extra = "") {
  const cls = S.visible.has(id) ? "pchip" : "pchip out";
  return `<button class="${cls}" data-go="${esc(id)}" title="${S.visible.has(id) ? "Select" : "Not in view — click to go there"}">${esc(name(id))}${extra}</button>`;
}
const chips = (ids, q = () => "") => (ids.length ? ids.map((id) => chip(id, q(id))).join("") : `<span class="none">—</span>`);

function renderPerson() {
  const pane = $("#pane-person");
  const f = S.family;
  const id = S.selected;
  if (!id || !f.people.has(id)) {
    pane.innerHTML = overviewHtml();
    bindPersonPane(pane);
    return;
  }
  const p = f.people.get(id);
  const idx = S.idx;
  const sib = idx.siblings(id);
  const partners = idx.partners(id);

  let relHtml = "";
  if (S.focus && id !== S.focus) {
    const d = describe(idx, S.focus, id);
    const details = [...new Set(d.terms.map((t) => t.detail).filter(Boolean))];
    relHtml = `<div class="relation">
      <div>${esc(sentence(f, S.focus, id, d))}</div>
      ${details.length ? `<div class="detail">${esc(details.join(" · "))}</div>` : ""}
      ${d.path ? `<div class="detail"><button class="link" data-act="showpath">Show path</button> · <button class="link" data-act="relate">Open in Relationship</button></div>` : ""}
    </div>`;
  }

  const relCards = idx.rels(id).map((ri) => {
    const r = f.relationships[ri];
    if (r.partners.includes(id)) {
      const others = r.partners.filter((x) => x !== id);
      return `<div class="rel-card">
        <div class="top"><span class="grow">${others.length ? "With " + others.map((o) => chip(o)).join(" ") : `<span class="muted">Single parent</span>`}</span>
          ${others.length ? `<label class="check" title="Unchecked = former partner (drawn dashed)"><input type="checkbox" data-act="current" data-ri="${ri}" ${r.current ? "checked" : ""}/> current</label>` : ""}
          <button class="xbtn" data-act="delrel" data-ri="${ri}" title="Delete this relationship (people are kept)">✕</button></div>
        <div class="kids">${r.children.map((c) => `<span class="kidchip"><span data-go="${esc(c)}">${esc(name(c))}</span><button class="xbtn" data-act="unlink" data-ri="${ri}" data-who="${esc(c)}" title="Remove ${esc(name(c))} from this relationship">✕</button></span>`).join("")}
          <button class="pchip" data-act="add" data-mode="child" data-ri="${ri}" title="Add a child to this relationship">+ child</button></div>
      </div>`;
    }
    return `<div class="rel-card"><div class="top"><span class="grow">Child of ${r.partners.length ? r.partners.map((o) => chip(o)).join(" ") : '<span class="muted">unknown parents</span>'}</span>
      <button class="xbtn" data-act="unlink" data-ri="${ri}" data-who="${esc(id)}" title="Remove ${esc(name(id))} from this relationship">✕</button></div></div>`;
  }).join("");

  const extras = Object.entries(p).filter(([k]) => !["name", "secondaryName"].includes(k));

  pane.innerHTML = `
    ${warningsHtml()}
    <div class="p-head">
      <h2>${esc(name(id))}</h2>
      ${p.secondaryName ? `<div class="sub">${esc(p.secondaryName)}</div>` : ""}
      <code>${esc(id)}</code>
    </div>
    <div class="btn-row">
      ${id !== S.focus ? `<button data-act="focus" title="Make this person the focus (f / double-click)">Focus</button>` : `<button disabled>Focused</button>`}
      <button data-act="center" title="Centre the view (c)">Centre</button>
      <button data-act="hide" title="Hide from the tree (see Outline)">Hide</button>
      ${f.config.origin !== id ? `<button data-act="origin" title="Write config.origin: ${esc(id)}">Set as origin</button>` : ""}
    </div>
    ${relHtml}

    <h3>Family</h3>
    <dl class="kin">
      <dt>Parents</dt><dd>${chips(idx.parents(id))}</dd>
      <dt>Partners</dt><dd>${chips([...new Set(partners.map((x) => x.id))], (pid) => (partners.some((x) => x.id === pid && x.current) ? "" : `<span class="q">former</span>`))}</dd>
      <dt>Siblings</dt><dd>${chips([...sib.keys()], (s) => (sib.get(s) === "half" ? `<span class="q">half</span>` : ""))}</dd>
      <dt>Children</dt><dd>${chips(idx.children(id))}</dd>
    </dl>

    <h3>Edit</h3>
    <label class="field"><span>Name</span><input id="f-name" value="${esc(p.name ?? "")}" placeholder="${esc(id)}" /></label>
    <label class="field"><span>Secondary</span><input id="f-sec" value="${esc(p.secondaryName ?? "")}" placeholder="e.g. 1926–2022, 李小龍" /></label>
    <label class="field"><span>Identifier</span><input id="f-id" value="${esc(id)}" spellcheck="false" /><span class="err" id="f-id-err"></span></label>
    ${extras.length ? `<div class="small muted">Other fields: ${extras.map(([k, v]) => `<code>${esc(k)}: ${esc(typeof v === "object" ? JSON.stringify(v) : v)}</code>`).join(", ")} (edit in YAML tab)</div>` : ""}
    <label class="check"><input type="checkbox" data-act="skipexp" ${f.config.skipExpansion.includes(id) ? "checked" : ""}/> <span>Don’t expand beyond this person <code class="muted">skipExpansion</code></span></label>
    <label class="check"><input type="checkbox" data-act="skipvisit" ${f.config.skipVisit.includes(id) ? "checked" : ""}/> <span>Omit from the PNG <code class="muted">skipVisit</code></span></label>

    <h3>Relationships</h3>
    ${relCards || `<div class="none">None yet.</div>`}
    <div class="add-row" style="margin-top:8px">
      <button data-act="add" data-mode="parent">+ Parent</button>
      <button data-act="add" data-mode="partner">+ Partner</button>
      <button data-act="add" data-mode="child">+ Child</button>
      <button data-act="add" data-mode="sibling">+ Sibling</button>
    </div>
    <div id="add-slot"></div>

    <h3>Danger zone</h3>
    <button class="danger" data-act="delete">Delete ${esc(name(id))}</button>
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
    <div class="p-head"><h2>${esc(S.fileName)}</h2><div class="sub">Nobody selected — click a box.</div></div>
    <div class="stats">
      <div><b>${f.people.size}</b><span>people</span></div>
      <div><b>${f.relationships.length}</b><span>relationships</span></div>
      <div><b>${n}</b><span>separate tree${n === 1 ? "" : "s"}</span></div>
    </div>
    <button data-act="addloose">+ Add unconnected person</button>
    <h3>Keys</h3>
    <ul class="keys">
      <li><kbd>/</kbd> find a person</li>
      <li><kbd>1</kbd>–<kbd>6</kbd>, <kbd>a</kbd> degrees shown</li>
      <li><kbd>f</kbd> focus selected · <kbd>c</kbd> centre · <kbd>0</kbd> fit</li>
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
    if (act === "focus") setFocus(id);
    else if (act === "center") centerOn(id);
    else if (act === "hide") { S.hidden.add(id); S.selected = null; refresh(); toast(`Hid ${name(id)} — restore from Outline`); }
    else if (act === "origin") mutate((f) => { f.config.origin = id; });
    else if (act === "showpath") { showPath(S.focus, id); }
    else if (act === "relate") { relPickA.set(S.focus); relPickB.set(id); setTab("relate"); }
    else if (act === "delrel") mutate((f) => M.removeRel(f, ri));
    else if (act === "unlink") mutate((f) => M.removeFromRel(f, ri, a.dataset.who));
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
      toast(`Deleted ${nm} (⌘Z to undo)`);
    }
  };
  pane.onchange = (e) => {
    const t = e.target;
    if (!id) return;
    if (t.id === "f-name") mutate((f) => M.updatePerson(f, id, { name: t.value.trim() }));
    else if (t.id === "f-sec") mutate((f) => M.updatePerson(f, id, { secondaryName: t.value.trim() }));
    else if (t.id === "f-id") {
      const nid = t.value.trim();
      const before = snap();
      const err = M.renamePerson(S.family, id, nid);
      if (err) { $("#f-id-err").textContent = err; return; }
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
    } else if (t.dataset.act === "current") {
      mutate((f) => { f.relationships[Number(t.dataset.ri)].current = t.checked; });
    } else if (t.dataset.act === "skipexp" || t.dataset.act === "skipvisit") {
      const key = t.dataset.act === "skipexp" ? "skipExpansion" : "skipVisit";
      mutate((f) => {
        const list = f.config[key].filter((x) => x !== id);
        if (t.checked) list.push(id);
        f.config[key] = list;
      });
      if (key === "skipVisit") toast(t.checked ? "Still shown here; the PNG renderer will skip them" : "Removed from skipVisit");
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
  (form.nm).focus();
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

function showPath(a, b) {
  const d = describe(S.idx, a, b);
  if (!d.path) { toast("No connection between them"); return; }
  S.path = d.path;
  // If the path leaves the current view, re-centre the view on A so the path stays connected.
  if (d.path.some((p) => !S.visible.has(p.id)) && S.focus !== a) {
    S.focus = a;
    S.extra.clear();
  }
  for (const p of d.path) { S.extra.add(p.id); S.hidden.delete(p.id); }
  refresh({ frame: "fit" });
}

function updateRelate() {
  syncUrl();
  const out = $("#rel-out");
  const a = relPickA.id, b = relPickB.id;
  if (S.tab !== "relate") return;
  if (!a || !b || !S.family.people.has(a) || !S.family.people.has(b)) {
    out.innerHTML = `<p class="muted">Pick two people to see how they’re related.</p>`;
    if (S.path) { S.path = null; render(); }
    return;
  }
  const f = S.family;
  const ab = describe(S.idx, a, b);
  const ba = describe(S.idx, b, a);
  const details = [...new Set(ab.terms.map((t) => t.detail).filter(Boolean))];
  const stepWord = { parent: "parent", child: "child", partner: "partner" };
  const pathHtml = ab.path && ab.path.length > 1
    ? `<div class="path">${ab.path.map((p, i) => (i ? `<span class="step">→ ${stepWord[p.kind]} →</span>` : "") + chip(p.id)).join("")}</div>`
    : "";
  out.innerHTML = `
    <div class="relation"><div><b>${esc(sentence(f, a, b, ab))}</b></div>
      ${details.length ? `<div class="detail">${esc(details.join(" · "))}</div>` : ""}</div>
    ${a !== b ? `<div class="relation" style="border-left-color:var(--accent);background:var(--accent-soft)">${esc(sentence(f, b, a, ba))}</div>` : ""}
    ${pathHtml ? `<h3>Shortest connection (${ab.path.length - 1} step${ab.path.length === 2 ? "" : "s"})</h3>${pathHtml}` : ""}
    <div class="btn-row">${ab.path ? `<button data-act="draw">Show on tree</button>` : ""}<button data-act="clear" ${S.path ? "" : "disabled"}>Clear highlight</button></div>`;
  out.onclick = (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { goTo(go.dataset.go); setTab("relate"); return; }
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "draw") { showPath(a, b); updateRelate(); }
    if (act === "clear") { S.path = null; render(); updateRelate(); }
  };
  // Keep highlight in sync when both are chosen
  if (ab.path && (!S.path || S.path[0].id !== a || S.path.at(-1).id !== b)) {
    S.path = ab.path;
    const missing = ab.path.some((p) => !S.visible.has(p.id));
    if (!missing) render();
    else out.querySelector("[data-act=clear]").disabled = false;
  }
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
    + (nHidden ? ` · <button class="link" id="ol-tosv">Save hidden as <code>skipVisit</code></button>` : "");
  const tosv = $("#ol-tosv");
  if (tosv) tosv.onclick = () => { mutate((f) => { f.config.skipVisit = [...S.hidden]; }); toast(`config.skipVisit now lists ${S.hidden.size} people`); };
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
$("#ol-showall").onclick = () => { S.hidden.clear(); S.degree = Infinity; refresh({ frame: "fit" }); };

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
  mutate((f) => { Object.assign(f, family); });
  S.warnings = warnings;
  renderYaml();
  toast("Applied YAML");
};
$("#yaml-revert").onclick = () => { S.yamlDirty = false; renderYaml(); };
$("#yaml-copy").onclick = async () => {
  try { await navigator.clipboard.writeText(yamlText.value); toast("Copied YAML"); } catch { yamlText.select(); toast("Press ⌘C to copy"); }
};

// ---------------------------------------------------------------------------
// Boot

window.addEventListener("resize", () => {});
(async function boot() {
  const files = await discoverExamples();
  const params = new URLSearchParams(location.search);
  const draft = localStorageSafe.get(DRAFT_KEY);
  const want = params.get("file");
  if (want) await loadUrl(want.includes("/") ? want : "../examples/" + want, want.split("/").pop());
  else await loadUrl("../examples/" + (files.includes("example.yaml") ? "example.yaml" : files[0]), files.includes("example.yaml") ? "example.yaml" : files[0]);
  // Restore the view described by the URL (see syncUrl)
  const has = (id) => id && S.family.people.has(id);
  const deg = params.get("deg");
  if (deg) S.degree = deg === "all" ? Infinity : Math.max(1, Number(deg) || 1);
  if (has(params.get("focus"))) setFocus(params.get("focus"), { frame: "auto" });
  else if (deg) refresh({ frame: "auto" });
  const sel = params.get("sel");
  if (has(sel)) {
    S.selected = sel;
    if (!computeVisible().has(sel)) S.extra.add(sel);
  }
  if (has(params.get("a"))) relPickA.set(params.get("a"));
  if (has(params.get("b"))) relPickB.set(params.get("b"));
  const tab = params.get("tab");
  if (["person", "relate", "outline", "yaml"].includes(tab)) S.tab = tab;
  S.booting = false;
  setTab(S.tab);
  refresh();
  if (S.tab === "relate" && relPickA.id && relPickB.id && S.path) render({ frame: "fit" });
  if (draft?.yaml) {
    const ago = Math.round((Date.now() - draft.savedAt) / 60000);
    showBanner(`<span>Unsaved edits to <b>${esc(draft.fileName)}</b> from ${ago < 1 ? "just now" : ago < 120 ? ago + " min ago" : Math.round(ago / 60) + " h ago"}.</span>`, [
      ["Restore", () => { hideBanner(); loadText(draft.yaml, draft.fileName, { fromDraft: true }); }, "primary"],
      ["Discard", () => { hideBanner(); localStorageSafe.remove(DRAFT_KEY); }],
    ]);
  }
})();
