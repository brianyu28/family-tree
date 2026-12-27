// Unit tests for the web viewer's pure modules. No dependencies:
//   node --test web/tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../js/model.js";
import { describe, sentence, bloodTerm } from "../js/kinship.js";
import { computeLayout, DIM } from "../js/layout.js";

// A slice of examples/royal-extended.yaml, as the object yaml.load would return.
const RAW = {
  people: {
    Victoria: { name: "Queen Victoria" },
    Albert: { name: "Prince Albert" },
    ChristianIX: { name: "Christian IX" },
    LouiseHK: { name: "Louise of Hesse-Kassel" },
    EdwardVII: { name: "Edward VII" },
    Alexandra: { name: "Alexandra of Denmark" },
    Alice: { name: "Princess Alice" },
    LouisIV: { name: "Louis IV" },
    VictoriaHesse: { name: "Victoria of Hesse" },
    LouisBattenberg: { name: "Louis of Battenberg" },
    GeorgeIGreece: { name: "George I of Greece" },
    Olga: { name: "Olga Constantinovna" },
    AndrewGreece: { name: "Andrew of Greece" },
    AliceBattenberg: { name: "Alice of Battenberg" },
    GeorgeV: { name: "George V" },
    Mary: { name: "Mary of Teck" },
    GeorgeVI: { name: "George VI" },
    QueenMother: { name: "Queen Mother" },
    ElizabethII: { name: "Elizabeth II" },
    Philip: { name: "Philip" },
    Margaret: { name: "Margaret" },
    Charles: { name: "Charles" },
    Diana: { name: "Diana" },
    Camilla: { name: "Camilla" },
    APB: { name: "Andrew Parker Bowles" },
    Tom: { name: "Tom Parker Bowles" },
    Anne: { name: "Anne" },
    Mark: { name: "Mark Phillips" },
    Sandy: { name: "Sandy Pflueger" },
    Stephanie: { name: "Stephanie Phillips" },
    Peter: { name: "Peter Phillips" },
    William: { name: "William" },
    Catherine: { name: "Catherine" },
    Harry: { name: "Harry" },
    Meghan: { name: "Meghan" },
    George: { name: "George" },
    Eugenie: { name: "Eugenie" },
    Andrew: { name: "Andrew" },
    Unrelated: { name: "Someone Else", secondaryName: "1900–1990", note: "kept" },
  },
  relationships: [
    { partners: ["Victoria", "Albert"], children: ["EdwardVII", "Alice"] },
    { partners: ["ChristianIX", "LouiseHK"], children: ["Alexandra", "GeorgeIGreece"] },
    { partners: ["EdwardVII", "Alexandra"], children: ["GeorgeV"] },
    { partners: ["Alice", "LouisIV"], children: ["VictoriaHesse"] },
    { partners: ["VictoriaHesse", "LouisBattenberg"], children: ["AliceBattenberg"] },
    { partners: ["GeorgeIGreece", "Olga"], children: ["AndrewGreece"] },
    { partners: ["AndrewGreece", "AliceBattenberg"], children: ["Philip"] },
    { partners: ["GeorgeV", "Mary"], children: ["GeorgeVI"] },
    { partners: ["GeorgeVI", "QueenMother"], children: ["ElizabethII", "Margaret"] },
    { partners: ["ElizabethII", "Philip"], children: ["Charles", "Anne", "Andrew"] },
    { partners: ["Charles", "Diana"], current: false, children: ["William", "Harry"] },
    { partners: ["Camilla", "APB"], current: false, children: ["Tom"] },
    { partners: ["Charles", "Camilla"] },
    { partners: ["Anne", "Mark"], current: false, children: ["Peter"] },
    { partners: ["Mark", "Sandy"], current: false, children: ["Stephanie"] },
    { partners: ["William", "Catherine"], children: ["George"] },
    { partners: ["Harry", "Meghan"] },
    { partners: ["Andrew"], children: ["Eugenie"] },
  ],
  config: { origin: "ElizabethII", skipExpansion: [], skipVisit: [] },
};

const load = () => M.normalize(structuredClone(RAW)).family;
const rel = (f, a, b) => sentence(f, a, b, describe(M.buildIndex(f), a, b));

test("bloodTerm covers direct lines, collaterals and cousins", () => {
  assert.equal(bloodTerm(0, 1), "child");
  assert.equal(bloodTerm(0, 3), "great-grandchild");
  assert.equal(bloodTerm(7, 0), "5th great-grandparent");
  assert.equal(bloodTerm(1, 1, true), "half-sibling");
  assert.equal(bloodTerm(3, 1), "great-aunt/uncle");
  assert.equal(bloodTerm(1, 2), "niece/nephew");
  assert.equal(bloodTerm(2, 2), "first cousin");
  assert.equal(bloodTerm(3, 2), "first cousin once removed");
  assert.equal(bloodTerm(4, 4), "third cousin");
  assert.equal(bloodTerm(3, 6), "second cousin three times removed");
});

test("relationship sentences", () => {
  const f = load();
  assert.equal(rel(f, "George", "ElizabethII"), "Elizabeth II is George’s great-grandparent.");
  assert.equal(rel(f, "William", "Harry"), "Harry is William’s sibling.");
  assert.equal(rel(f, "Harry", "Anne"), "Anne is Harry’s aunt/uncle.");
  assert.equal(rel(f, "George", "Eugenie"), "Eugenie is George’s first cousin once removed.");
  assert.equal(rel(f, "Peter", "Stephanie"), "Stephanie Phillips is Peter Phillips’s half-sibling.");
  assert.equal(rel(f, "William", "Tom"), "Tom Parker Bowles is William’s step-sibling.");
  assert.equal(rel(f, "William", "Camilla"), "Camilla is William’s step-parent.");
  assert.equal(rel(f, "Catherine", "Charles"), "Charles is Catherine’s parent-in-law.");
  assert.equal(rel(f, "Harry", "Catherine"), "Catherine is Harry’s sibling-in-law.");
  assert.equal(rel(f, "Meghan", "Catherine"), "Catherine is Meghan’s sibling-in-law.");
  assert.equal(rel(f, "Charles", "Diana"), "Diana is Charles’s former partner.");
});

test("pedigree collapse yields every relationship", () => {
  const f = load();
  // Third cousins via Victoria & Albert, second cousins once removed via Christian IX.
  assert.equal(
    rel(f, "ElizabethII", "Philip"),
    "Philip is Elizabeth II’s partner, second cousin once removed and third cousin."
  );
});

test("unconnected people", () => {
  const f = load();
  assert.equal(rel(f, "George", "Unrelated"), "Someone Else and George aren’t connected in this file.");
});

test("distances respect partner cost, blocked people and skipExpansion", () => {
  const f = load();
  const idx = M.buildIndex(f);
  const d0 = M.distances(idx, "William", { maxDepth: 1, partnerCost: 0 });
  assert.deepEqual(new Set(d0.keys()), new Set(["William", "Charles", "Diana", "Camilla", "Catherine", "George"]));
  const d1 = M.distances(idx, "William", { maxDepth: 1, partnerCost: 1 });
  assert.ok(!d1.has("Camilla"));
  // Siblings are 2 steps away (through a parent) unless they're counted as 1
  assert.ok(!d0.has("Harry"));
  const s1 = M.distances(idx, "William", { maxDepth: 1, partnerCost: 0, siblingCost: 1 });
  assert.deepEqual(new Set(s1.keys()), new Set([...d0.keys(), "Harry", "Meghan"]));
  const blocked = M.distances(idx, "William", { blocked: new Set(["Charles"]) });
  assert.ok(!blocked.has("ElizabethII"));
  const noExpand = M.distances(idx, "George", { noExpand: new Set(["Charles"]) });
  assert.ok(noExpand.has("Charles") && !noExpand.has("ElizabethII"));
});

test("siblings with no recorded parents stay connected", () => {
  // A's parents are recorded; A's siblings B and C come from a relationship with none.
  const f = M.normalize({
    people: { P: null, A: null, B: null, C: null, D: null },
    relationships: [
      { partners: ["P"], children: ["A"] },
      { partners: [], children: ["A", "B", "C"] },
      { partners: ["C", "D"] },
    ],
  }).family;
  const idx = M.buildIndex(f);
  const d2 = M.distances(idx, "P");
  assert.deepEqual(Object.fromEntries(d2), { P: 0, A: 1, B: 3, C: 3, D: 4 });
  assert.ok(!M.distances(idx, "A", { maxDepth: 1 }).has("B"));
  assert.equal(M.distances(idx, "A", { maxDepth: 2 }).get("B"), 2);
  assert.equal(M.distances(idx, "A", { siblingCost: 1 }).get("B"), 1);
  assert.ok(!M.distances(idx, "A", { blocked: new Set(["C"]) }).has("D"));
  assert.deepEqual(M.shortestPath(idx, "P", "D").map((s) => s.kind), [null, "child", "sibling", "partner"]);
});

test("badge reveals siblings only when they count as 1 step, and half-siblings only with a shared parent", () => {
  const idx = M.buildIndex(load());
  const shown = new Set(["Peter"]);
  assert.deepEqual(M.revealable(idx, "Peter", { shown }), new Set(["Anne", "Mark"]));
  // Stephanie is a half-sibling through Mark, who is revealed in the same click
  assert.deepEqual(M.revealable(idx, "Peter", { siblings: true, shown }), new Set(["Anne", "Mark", "Stephanie"]));
  // With Mark hidden she'd have no line back to Peter
  assert.deepEqual(M.revealable(idx, "Peter", { siblings: true, shown, hidden: new Set(["Mark"]) }), new Set(["Anne"]));
  assert.deepEqual(M.revealable(idx, "Peter", { siblings: true, shown, blocked: new Set(["Mark"]) }), new Set(["Anne", "Mark"]));
  // Full siblings come even when their parents aren't shown
  assert.ok(M.revealable(idx, "William", { siblings: true, shown: new Set(["William"]), hidden: new Set(["Charles", "Diana"]) }).has("Harry"));
});

test("YAML round trip keeps structure, order and unknown fields", () => {
  const f = load();
  const plain = M.toPlain(f);
  assert.deepEqual(Object.keys(plain), ["people", "relationships", "config"]);
  assert.deepEqual(Object.keys(plain.people), Object.keys(RAW.people));
  assert.equal(plain.people.Unrelated.note, "kept");
  assert.deepEqual(plain.relationships[10], { partners: ["Charles", "Diana"], current: false, children: ["William", "Harry"] });
  assert.deepEqual(plain.relationships[12], { partners: ["Charles", "Camilla"] });
  const again = M.toPlain(M.normalize(structuredClone(plain)).family);
  assert.deepEqual(again, plain);
});

test("normalize tolerates sloppy input and reports unknown references", () => {
  const { family, warnings } = M.normalize({ people: { A: null }, relationships: [{ partners: ["A", "B"] }, null] });
  assert.ok(family.people.has("B"));
  assert.equal(M.resolveConfig(family, family.config).focus, "A");
  assert.equal(warnings.length, 1);
});

test("edits: rename, add, remove", () => {
  const f = load();
  assert.equal(M.renamePerson(f, "Charles", "CharlesIII"), null);
  assert.ok(f.relationships.some((r) => r.partners.includes("CharlesIII")));
  assert.match(M.renamePerson(f, "Anne", "CharlesIII"), /already used/);

  const baby = M.addPerson(f, { name: "Baby Sussex" });
  assert.equal(baby, "BabySussex");
  const ri = M.findRel(f, ["Harry", "Meghan"]);
  M.addChild(f, baby, { ri });
  const idx = M.buildIndex(f);
  assert.deepEqual(idx.parents(baby).sort(), ["Harry", "Meghan"]);

  // A second parent joins a single-parent relationship
  M.addParent(f, "Eugenie", "Sarah");
  assert.deepEqual(M.buildIndex(f).parents("Eugenie").sort(), ["Andrew", "Sarah"]);

  M.removePerson(f, "Meghan");
  assert.ok(!f.relationships.some((r) => r.partners.includes("Meghan")));
  assert.deepEqual(M.buildIndex(f).parents(baby), ["Harry"]);
});

test("layout: no overlaps, partners side by side, children below parents", () => {
  const f = load();
  const L = computeLayout(f, new Set(f.people.keys()), "ElizabethII");
  const pos = new Map(L.nodes.map((n) => [n.id, n]));
  assert.equal(L.nodes.length, f.people.size);
  const rows = new Map();
  for (const n of L.nodes) (rows.get(n.y) ?? rows.set(n.y, []).get(n.y)).push(n.x);
  for (const xs of rows.values()) {
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= DIM.W + Math.min(DIM.GAP, DIM.PGAP) - 0.01, "boxes overlap");
  }
  for (const r of f.relationships) {
    const [a, b] = r.partners;
    if (b) assert.equal(pos.get(a).y, pos.get(b).y, `${a} and ${b} on one row`);
    for (const c of r.children) assert.ok(pos.get(c).y > pos.get(a).y, `${c} below ${a}`);
  }
  // Elizabeth and Philip are adjacent despite being on very different ancestral lines
  assert.ok(Math.abs(pos.get("ElizabethII").x - pos.get("Philip").x) < DIM.W + DIM.PGAP + 1);
});

test("layout: in-laws' parents and siblings stay next to them", () => {
  // One big family whose children marry into three other families. The in-laws'
  // parents have no parents in the file, so a purely top-down walk reaches them
  // last; they should still end up beside the person who married in.
  const people = { A: {}, B: {} };
  const relationships = [{ partners: ["A", "B"], children: [] }];
  for (let i = 0; i < 8; i++) {
    people["K" + i] = {}; people["KP" + i] = {}; people["G" + i] = {};
    relationships[0].children.push("K" + i);
    relationships.push({ partners: ["K" + i, "KP" + i], children: ["G" + i] });
  }
  const inlaws = [["K2", "Robin"], ["K4", "Sam"], ["K6", "Pat"]];
  for (const [k, who] of inlaws) {
    const sibs = [1, 2, 3].map((i) => who + "Sib" + i);
    for (const id of [who, who + "P1", who + "P2", ...sibs]) people[id] = {};
    relationships.push({ partners: [k, who], children: [] });
    relationships.push({ partners: [who + "P1", who + "P2"], children: [who, ...sibs] });
  }
  const f = M.normalize({ people, relationships, config: { origin: "A" } }).family;
  const L = computeLayout(f, new Set(f.people.keys()), "A");
  const x = new Map(L.nodes.map((n) => [n.id, n.x]));
  const slot = DIM.W + DIM.GAP;
  for (const [, who] of inlaws) {
    for (const i of [1, 2, 3]) assert.ok(Math.abs(x.get(who + "Sib" + i) - x.get(who)) <= 3.5 * slot, `${who}'s sibling ${i} is beside ${who}`);
    const parents = (x.get(who + "P1") + x.get(who + "P2")) / 2;
    assert.ok(Math.abs(parents - x.get(who)) <= 3.5 * slot, `${who}'s parents are above ${who}`);
  }
});

test("layout: each side of the family stays together, with no crossing lines", () => {
  // Shaped like a real view that used to come out tangled: Me's mother's
  // cousins, father's side (an aunt married into another family) and partner's
  // family all fit without a crossing, but only if whole branches move at once.
  const rels = [
    [["GGP1", "GGP2"], ["MomDad", "GreatUncle1", "GreatUncle2", "GreatAunt"]],
    [["MomDad", "MomMom"], ["Mom", "Uncle"]],
    [["GreatUncle1", "GU1P"], ["Cousin1", "Cousin2"]],
    [["Cousin1", "C1P"], ["Cousin1Kid1", "Cousin1Kid2"]],
    [["GreatUncle2", "GU2P"], ["Cousin3", "Cousin4", "Cousin5"]],
    [["Cousin4", "C4P"], ["Cousin4Kid1", "Cousin4Kid2"]],
    [["DadMomDad", "DadMomMom"], ["DadMom"]],
    [["DadDad", "DadMom"], ["Aunt1", "Aunt2", "Dad"]],
    [["Aunt1", "A1P"], ["Cousin6", "Cousin7"]],
    [["InLawDad", "InLawMom"], ["InLaw1", "InLaw2", "InLaw3", "A2P"]],
    [["A2P", "Aunt2"], ["Cousin8", "Cousin9", "Cousin10"]],
    [["Dad", "Mom"], ["Me", "Brother"]],
    [["PartnerDad", "PartnerMom"], ["PartnerBrother", "Partner"]],
    [["Partner", "Me"], []],
  ];
  const people = Object.fromEntries(rels.flatMap(([p, c]) => [...p, ...c]).map((id) => [id, {}]));
  const f = M.normalize({ people, relationships: rels.map(([partners, children]) => ({ partners, children })) }).family;
  const L = computeLayout(f, new Set(f.people.keys()), "Me");
  const pos = new Map(L.nodes.map((n) => [n.id, n]));
  const lines = f.relationships.flatMap((r) => r.children.map((c) => ({
    top: r.partners.reduce((t, p) => t + pos.get(p).x, 0) / r.partners.length, row: pos.get(c).y, bottom: pos.get(c).x, who: `${r.partners.join("+")}→${c}`,
  })));
  for (const a of lines) for (const b of lines) {
    assert.ok(!(a.row === b.row && a.top < b.top && a.bottom > b.bottom), `${a.who} crosses ${b.who}`);
  }
  // The partner's brother stands beside them, not off past everyone else
  assert.ok(Math.abs(pos.get("PartnerBrother").x - pos.get("Partner").x) <= 2 * (DIM.W + DIM.GAP));
});

test("layout: partners with children sit beside the person; childless partners go outside", () => {
  // Three partners: two with children, one without. A child line must never
  // drop from beside the childless partner.
  const f = M.normalize({
    people: { Hub: {}, WithKids1: {}, NoKids: {}, WithKids2: {}, K1: {}, K2: {} },
    relationships: [
      { partners: ["WithKids1", "Hub"], current: false, children: ["K1"] },
      { partners: ["Hub", "NoKids"] }, // listed before the second partner with children
      { partners: ["WithKids2", "Hub"], current: false, children: ["K2"] },
    ],
  }).family;
  const L = computeLayout(f, new Set(f.people.keys()), "Hub");
  const row = L.nodes.filter((n) => n.gen === 0).sort((a, b) => a.x - b.x).map((n) => n.id);
  const hub = row.indexOf("Hub");
  assert.deepEqual(new Set([row[hub - 1], row[hub + 1]]), new Set(["WithKids1", "WithKids2"]), row.join(" | "));
});

test("layout: no line passes through someone's box", () => {
  // The royal slice forces a parent→child line to skip a generation
  // (George I of Greece sits two rows below Christian IX).
  const f = load();
  const L = computeLayout(f, new Set(f.people.keys()), "ElizabethII");
  for (const l of L.links) {
    let x = 0, y = 0;
    for (const [, c, a, b] of l.d.matchAll(/([MVHL])([-\d.]+)(?:,([-\d.]+))?/g)) {
      if (c === "M") { x = +a; y = +b; continue; }
      const nx = c === "H" || c === "L" ? +a : x, ny = c === "V" ? +a : c === "L" ? +b : y;
      for (const n of L.nodes) {
        const inX = (v) => v > n.x - DIM.W / 2 + 1 && v < n.x + DIM.W / 2 - 1;
        const inY = (v) => v > n.y - DIM.H / 2 + 1 && v < n.y + DIM.H / 2 - 1;
        const vertical = x === nx && inX(x) && Math.min(y, ny) < n.y - DIM.H / 2 && Math.max(y, ny) > n.y + DIM.H / 2;
        const horizontal = y === ny && inY(y) && Math.min(x, nx) < n.x - DIM.W / 2 && Math.max(x, nx) > n.x + DIM.W / 2;
        assert.ok(!vertical && !horizontal, `${l.key} passes through ${n.id}`);
      }
      x = nx; y = ny;
    }
  }
});

test("optional fields: dates stay text, known fields are written in a fixed order, custom fields kept", () => {
  // js-yaml turns an unquoted 1910-06-15 into a Date; it should come back as the text.
  const { family } = M.normalize({
    people: {
      A: { notes: "n", custom: 7, died: new Date("1985-03-10T00:00:00Z"), name: "A", born: "1910-06-15", gender: "female", maidenName: "X" },
      B: { name: "B" },
    },
    relationships: [{ children: ["A"], marriagePlace: "Springfield", partners: ["B"], married: new Date("1930-06-01T00:00:00Z"), note: "x" }],
  });
  const plain = M.toPlain(family);
  assert.deepEqual(Object.keys(plain.people.A), ["name", "maidenName", "gender", "born", "died", "notes", "custom"]);
  assert.equal(plain.people.A.died, "1985-03-10");
  assert.equal(plain.people.A.custom, 7);
  assert.deepEqual(Object.keys(plain.relationships[0]), ["partners", "married", "marriagePlace", "children", "note"]);
  assert.equal(plain.relationships[0].married, "1930-06-01");
});

// Same-row pairs of people shown in both layouts whose left-to-right order differs.
function reordered(A, B) {
  const b = new Map(B.nodes.map((n) => [n.id, n]));
  const both = A.nodes.filter((n) => b.has(n.id));
  const out = [];
  for (const p of both) for (const q of both) {
    if (p.id < q.id && p.y === q.y && b.get(p.id).y === b.get(q.id).y && (p.x - q.x) * (b.get(p.id).x - b.get(q.id).x) < 0) out.push(`${p.id}/${q.id}`);
  }
  return out;
}

test("layout: revealing and hiding relatives keeps everyone else's order", () => {
  const f = load();
  const idx = M.buildIndex(f);
  const base = new Set(M.distances(idx, "ElizabethII", { maxDepth: 1, partnerCost: 0 }).keys());
  const L0 = computeLayout(f, base, "ElizabethII");
  assert.ok(L0.tidy);
  let flips = 0, checked = 0;
  for (const id of base) {
    const more = new Set([...base, ...idx.neighbors(id).map((n) => n.id)]);
    if (more.size === base.size) continue;
    checked++;
    const L1 = computeLayout(f, more, "ElizabethII", { prev: L0 });
    assert.equal(L1.tidy, false);
    flips += reordered(L0, L1).length;
    // Hiding them again gives back the original order
    assert.deepEqual(reordered(L0, computeLayout(f, base, "ElizabethII", { prev: L1 })), []);
    // and people who were already shown stay put as a group
    const at = new Map(L1.nodes.map((n) => [n.id, n]));
    const still = L0.nodes.filter((n) => at.get(n.id).x === n.x && at.get(n.id).y === n.y);
    assert.ok(still.length > 0, `nobody kept their place when revealing ${id}'s relatives`);
  }
  assert.ok(checked > 3);
  assert.equal(flips, 0);
});

test("layout: tidying gives the from-scratch layout, translated to stay in place", () => {
  const f = load();
  const all = new Set(f.people.keys());
  const idx = M.buildIndex(f);
  const small = new Set(M.distances(idx, "ElizabethII", { maxDepth: 1, partnerCost: 0 }).keys());
  // Mostly new people: the previous order isn't worth keeping
  assert.ok(computeLayout(f, all, "ElizabethII", { prev: computeLayout(f, small, "ElizabethII") }).tidy);

  const kept = computeLayout(f, all, "ElizabethII", { prev: computeLayout(f, new Set([...all].slice(0, -2)), "ElizabethII") });
  const tidied = computeLayout(f, all, "ElizabethII", { prev: kept, tidy: true });
  const fresh = computeLayout(f, all, "ElizabethII");
  assert.ok(tidied.tidy);
  const t = new Map(tidied.nodes.map((n) => [n.id, n]));
  const [dx, dy] = [t.get("ElizabethII").x - fresh.nodes.find((n) => n.id === "ElizabethII").x, t.get("ElizabethII").y - fresh.nodes.find((n) => n.id === "ElizabethII").y];
  for (const n of fresh.nodes) {
    assert.ok(Math.abs(t.get(n.id).x - n.x - dx) < 1e-6 && Math.abs(t.get(n.id).y - n.y - dy) < 1e-6, `${n.id} is where a fresh layout puts it`);
  }
});

test("configs: a default plus named ones, by name or YAML alias", () => {
  const people = { A: {}, B: {}, C: {} };
  const web = { origin: "B", degrees: 2, skipExpansion: ["C"] };
  // `config: *web` loads as the very same object
  const aliased = M.normalize({ people, configs: { web, all: { origin: "A" } }, config: web }).family;
  assert.equal(aliased.defaultConfig, "web");
  assert.equal(aliased.config, aliased.configs.get("web"));
  assert.deepEqual(M.configNames(aliased), ["web", "all"]);
  // ... and is written back by name
  const plain = M.toPlain(aliased);
  assert.equal(plain.config, "web");
  assert.deepEqual(plain.configs, { web: { origin: "B", degrees: 2, skipExpansion: ["C"] }, all: { origin: "A" } });
  assert.deepEqual(M.toPlain(M.normalize(structuredClone(plain)).family), plain);

  // A default of its own comes first, as `null`
  const own = M.normalize({ people, config: { origin: "C" }, configs: { web } }).family;
  assert.equal(own.defaultConfig, null);
  assert.deepEqual(M.configNames(own), [null, "web"]);
  assert.equal(M.getConfig(own, null).origin, "C");
  assert.equal(M.getConfig(own, "web").origin, "B");
  assert.equal(M.getConfig(own, "nope").origin, "C");

  // Clones keep the default and the named config as one object
  const clone = M.cloneFamily(aliased);
  assert.equal(clone.config, clone.configs.get("web"));
  assert.notEqual(clone.config, aliased.config);
});

test("configs: defaults, view fields and bad values", () => {
  const { family, warnings } = M.normalize({
    people: { A: {}, B: {} },
    configs: { x: { origin: "Nobody", view: "sideways", degrees: 0, partnerSteps: 1, note: "kept" }, y: null },
    config: "missing",
  });
  assert.equal(warnings.length, 4);
  const x = family.configs.get("x");
  assert.deepEqual(x, { partnerSteps: 1, extra: { note: "kept" } });
  assert.deepEqual(M.resolveConfig(family, x), {
    focus: "A", mode: "family", degree: Infinity, partnerCost: 1, siblingCost: 2, showDates: true, badges: true, lineage: true, unnamed: "identifier", englishFirst: false, expand: [], skipExpansion: [], skipVisit: [],
  });
  // People with no name default to their identifier when editing, "Name unknown" when view-only
  assert.equal(M.resolveConfig(family, x, { editable: false }).unnamed, "unknown");
  assert.equal(M.resolveConfig(family, { ...x, unnamed: "blank" }, { editable: false }).unnamed, "blank");
  assert.equal(M.normalize({ people: { A: {} }, config: { unnamed: "nobody" } }).warnings.length, 1);
  assert.deepEqual(M.toPlain(family).configs, { x: { partnerSteps: 1, note: "kept" }, y: {} });
  assert.equal(M.toPlain(family).config, undefined);

  const r = M.resolveConfig(family, { origin: "B", view: "descendants", degrees: 2, siblingSteps: 1, showYears: false, extra: {} });
  assert.deepEqual([r.focus, r.mode, r.degree, r.siblingCost, r.showDates, r.badges], ["B", "desc", 2, 1, false, true]);
  assert.deepEqual(M.viewToConfig(r), {
    view: "descendants", degrees: 2, partnerSteps: 0, siblingSteps: 1, showYears: false, showBadges: true, highlightLineage: true, unnamed: "identifier", englishFirst: false, origin: "B",
  });
  // Display options must be true or false
  assert.equal(M.normalize({ people: { A: {} }, config: { showYears: "no" } }).warnings.length, 1);
  assert.deepEqual(M.viewToConfig({ ...r, focus: null }).degrees, "all");
});

test("configs: renaming and deleting people updates every config", () => {
  const f = M.normalize({
    people: { A: {}, B: {}, C: {} },
    relationships: [{ partners: ["A", "B"], children: ["C"] }],
    configs: { one: { origin: "B", skipVisit: ["C"] }, two: { skipExpansion: ["B", "C"] } },
    config: "one",
  }).family;
  M.renamePerson(f, "B", "Bee");
  assert.equal(f.configs.get("one").origin, "Bee");
  assert.deepEqual(f.configs.get("two").skipExpansion, ["Bee", "C"]);
  M.removePerson(f, "C");
  assert.deepEqual(f.configs.get("one").skipVisit, []);
  assert.deepEqual(f.configs.get("two").skipExpansion, ["Bee"]);
  M.removePerson(f, "Bee");
  assert.equal(f.configs.get("one").origin, undefined);
  assert.equal(f.config, f.configs.get("one"));
});

test("configs: add, rename, delete and make default", () => {
  const f = M.normalize({ people: { A: {}, B: {} }, config: { origin: "A" } }).family;
  assert.equal(M.addConfig(f, "b", { origin: "B", expand: ["A"] }), null);
  assert.match(M.addConfig(f, "b"), /already/);
  assert.match(M.addConfig(f, ""), /name/);
  assert.equal(M.uniqueConfigName(f, "b"), "b2");
  assert.deepEqual(M.configNames(f), [null, "b"]);

  // Making "b" the default keeps the old unnamed default, as "default"
  assert.equal(M.setDefaultConfig(f, "b"), "default");
  assert.deepEqual(M.configNames(f), ["b", "default"]);
  assert.equal(f.config, f.configs.get("b"));
  assert.match(M.deleteConfig(f, "b"), /default/);
  assert.equal(M.renameConfig(f, "b", "bee"), null);
  assert.equal(f.defaultConfig, "bee");
  assert.deepEqual(M.toPlain(f).config, "bee");
  assert.deepEqual(M.toPlain(f).configs, { bee: { origin: "B", expand: ["A"] }, default: { origin: "A" } });
  assert.equal(M.deleteConfig(f, "default"), null);
  assert.deepEqual(M.configNames(f), ["bee"]);

  // Naming an unnamed default moves it into configs, first
  const g = M.normalize({ people: { A: {} }, config: { origin: "A" }, configs: { x: {} } }).family;
  assert.equal(M.renameConfig(g, null, "main"), null);
  assert.deepEqual(M.configNames(g), ["main", "x"]);
  assert.equal(M.toPlain(g).config, "main");
  // An unnamed default that sets nothing isn't kept
  const h = M.normalize({ people: { A: {} }, configs: { x: {} } }).family;
  assert.equal(M.setDefaultConfig(h, "x"), null);
  assert.deepEqual(M.configNames(h), ["x"]);
});

test("boxName: a name, or for people without one what the view says", () => {
  const f = M.normalize({ people: { A: { name: "Ann" }, B: {} } }).family;
  assert.equal(M.boxName(f, "A", "blank"), "Ann");
  assert.equal(M.boxName(f, "B", "identifier"), "B");
  assert.equal(M.boxName(f, "B", "unknown"), "Name unknown");
  assert.equal(M.boxName(f, "B", "blank"), "");
});

test("personNames: englishFirst swaps a name in another script with an English secondary name", () => {
  const swapped = (name, secondaryName) => M.personNames({ name, secondaryName }, true).name !== (name ?? "");
  assert.deepEqual(M.personNames({ name: "王小明", secondaryName: "Oscar Wang" }, true), { name: "Oscar Wang", secondary: "王小明" });
  assert.deepEqual(M.personNames({ name: "王小明", secondaryName: "Oscar Wang" }), { name: "王小明", secondary: "Oscar Wang" });
  assert.ok(swapped("Мария", "Maria"));
  // Already in English, no English name to use, or a note rather than a name
  for (const [n, s] of [["Naomi Wang", "王小華"], ["Rosalind", "“Roz”"], ["José", "Joe"], ["Wendy 陳", "Wendy Chen"], ["張大明", undefined],
    ["李小龍", "1940–1973"], ["李小龍", "b. 1940"], ["李小龍", "born 1940"], ["李小龍", "李振藩"], ["+3", "Others"], [undefined, "Ann"]]) {
    assert.ok(!swapped(n, s), `${n} / ${s}`);
  }
  assert.deepEqual(M.personNames(undefined, true), { name: "", secondary: "" });
});

test("englishFirst: only offered when it would change something, and used in relationships", () => {
  const f = M.normalize({ people: { A: { name: "Ann" }, B: { name: "王小明", secondaryName: "Oscar Wang" } }, relationships: [{ partners: ["A", "B"] }] }).family;
  assert.equal(M.englishFirstApplies(f), true);
  assert.equal(M.englishFirstApplies(M.normalize({ people: { A: { name: "Ann", secondaryName: "安" } } }).family), false);
  assert.equal(M.displayName(f, "B", true), "Oscar Wang");
  assert.equal(M.boxName(f, "B", "blank", true), "Oscar Wang");
  const name = (id) => M.displayName(f, id, true);
  assert.equal(sentence(f, "A", "B", describe(M.buildIndex(f), "A", "B", name), name), "Oscar Wang is Ann’s partner.");
});
