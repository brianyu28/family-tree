// Family-tree layout, in the visual style of the Python renderer:
// partners side by side joined by a horizontal line, children hanging off a
// bus routed beneath the partner line, one row per generation.
//
// Steps
//  1. Generations: BFS from the focus person (partners same gen, children +1),
//     exactly as src/graph.py does. Each connected component is laid out
//     separately and the components are placed side by side.
//  2. Blocks: people joined by partnerships in the same generation form a
//     rigid block (the hub in the middle, partners alternating either side).
//  3. Ordering, one of two ways:
//     - tidy: DFS seed orders refined by barycentre sweeps, swaps of
//       neighbouring blocks and sifting, then the best moved a whole branch
//       of the family at a time, keeping the fewest edge crossings (and
//       families whose children interleave, which count extra);
//     - keeping order (given the previous layout): blocks already shown keep
//       their left-to-right order, so revealing or hiding people doesn't
//       reshuffle everyone else. New blocks start beside the relatives they
//       were revealed from and are sifted to wherever they cross the fewest
//       lines; a block already shown moves only if that removes a crossing.
//  4. X positions: repeated sweeps where each block is pulled toward its
//     parents' drop point and its children's centre; non-overlap within a row
//     is enforced exactly with isotonic regression (pool-adjacent-violators).
//  5. Edges: partner lines (routed above the boxes when partners are not
//     adjacent) and child buses on non-overlapping lanes. Given a previous
//     layout, everything is translated so the people already shown stay put.

// Share of the "move toward your parents" force applied per child rather than
// per sibling group (0.5 measured best on the examples and a real 125-person tree).
const INDIVIDUAL_PULL = 0.5;
// Ordering cost of one edge crossing; line length (in slots) only breaks ties.
const CROSSING = 1e6;
// Keep the previous order only when at least this share of a component was
// already shown; past that (e.g. "1 degree" → "All") a tidy layout is better.
const KEEP_ORDER_MIN_SHARED = 1 / 3;
// Extra cost, in crossings, of two families whose children are interleaved
const INTERLEAVED = 2;
// Tie-breaker cost of a sibling to the left of the one listed before them
const OUT_OF_ORDER = 1e-3;
// Packs a line's drop slot and child slot into one sortable number (see `crossings`)
const KEY = 1 << 16;
// Spots either side of its barycentre tried for each further row of a branch being moved
const GROUP_WINDOW = 2;

export const DIM = {
  W: 164, H: 62,
  GAP: 36, // between unrelated neighbours
  PGAP: 34, // between partners
  COMP_GAP: 120,
  BUS: 36, // parent bottom → first bus lane
  LANE: 12,
  BELOW_BUS: 36, // last lane → child top
  ROUTE: 18, // partner route height above boxes
  ROUTE_LANE: 9,
};

/**
 * Lay out the `visible` people of `family`, giving the `focus` person's
 * family priority. With `prev` (the layout currently on screen), keep its
 * left-to-right order and position; with `tidy` as well, only its position.
 * The result's `tidy` says whether the ordering was optimised from scratch.
 */
export function computeLayout(family, visible, focus, { prev = null, tidy = false } = {}) {
  const order = [...family.people.keys()].filter((id) => visible.has(id));
  const unions = visibleUnions(family, visible);
  const { gen, hop, comps } = generations(order, unions, focus);
  const before = new Map(prev?.nodes.map((n) => [n.id, n]));
  const anchor = tidy ? new Map() : new Map([...before].map(([id, n]) => [id, n.x]));

  const fileRank = new Map(order.map((id, i) => [id, i]));
  const pos = new Map(); // id -> center x
  let offset = 0, allTidy = true;
  for (const members of comps) {
    members.sort((a, b) => fileRank.get(a) - fileRank.get(b));
    const set = new Set(members);
    const G = componentGraph(members, unions.filter((u) => set.has(u.partners[0] ?? u.children[0])), gen, hop, focus);
    const shared = members.filter((m) => anchor.has(m)).length;
    const keep = shared > 0 && shared >= members.length * KEEP_ORDER_MIN_SHARED;
    if (keep) allTidy = false;
    const local = placeX(G, keep ? keptOrder(G, anchor) : tidyOrder(G));
    let min = Infinity, max = -Infinity;
    for (const x of local.values()) { min = Math.min(min, x); max = Math.max(max, x); }
    for (const [id, x] of local) pos.set(id, x - min + offset + DIM.W / 2);
    offset += max - min + DIM.W + DIM.COMP_GAP;
  }

  return { ...buildGeometry(order, unions, gen, pos, before), focus, tidy: allTidy };
}

// ---------------------------------------------------------------------------
// 1. Unions and generations

/** Relationships restricted to visible people (dropping any that no longer join two people). */
function visibleUnions(family, visible) {
  const unions = [];
  family.relationships.forEach((r, ri) => {
    const partners = r.partners.filter((v) => visible.has(v));
    const children = r.children.filter((v) => visible.has(v));
    if (partners.length + children.length < 2) return;
    if (partners.length === 0 && children.length < 2) return;
    unions.push({ ri, partners, children, current: r.current, speculative: !!r.extra?.speculative });
  });
  return unions;
}

function generations(order, unions, focus) {
  const unionsOf = groupBy(unions, (u) => new Set([...u.partners, ...u.children]));
  const gen = new Map();
  const hop = new Map(); // steps from the focus (or component start), used to favour the focus's own line
  const comps = [];
  for (const s of order.includes(focus) ? [focus, ...order] : order) {
    if (gen.has(s)) continue;
    const members = [s];
    gen.set(s, 0);
    hop.set(s, 0);
    for (let i = 0; i < members.length; i++) {
      const id = members[i], g = gen.get(id);
      for (const u of unionsOf.get(id) ?? []) {
        const pg = u.partners.includes(id) ? g : g - 1;
        for (const [o, og] of [...u.partners.map((p) => [p, pg]), ...u.children.map((c) => [c, pg + 1])]) {
          if (gen.has(o)) continue;
          gen.set(o, og);
          hop.set(o, hop.get(id) + 1);
          members.push(o);
        }
      }
    }
    const min = Math.min(...members.map((m) => gen.get(m)));
    for (const m of members) gen.set(m, gen.get(m) - min);
    comps.push(members);
  }
  return { gen, hop, comps };
}

// ---------------------------------------------------------------------------
// 2. Blocks: the component's people grouped into rigid partner blocks, with
// the lookups the later steps share.

function componentGraph(members, unions, gen, hop, focus) {
  const rank = new Map(members.map((id, i) => [id, i]));
  const adj = new Map(members.map((m) => [m, []])); // partners in the same generation
  const kidPairs = new Set();
  for (const u of unions) for (const a of u.partners) for (const b of u.partners) {
    if (a === b) continue;
    if (gen.get(a) === gen.get(b) && !adj.get(a).includes(b)) adj.get(a).push(b);
    if (u.children.length) kidPairs.add(a + "\u0000" + b);
  }
  const withKids = (a, b) => (kidPairs.has(a + "\u0000" + b) ? 1 : 0);

  const blockOf = new Map();
  const blocks = [];
  for (const m of members) {
    if (blockOf.has(m)) continue;
    const comp = [m];
    for (let i = 0; i < comp.length; i++) for (const n of adj.get(comp[i])) if (!comp.includes(n)) comp.push(n);
    const b = { members: arrangeBlock(comp, adj, rank, withKids), gen: gen.get(m), left: 0 };
    b.width = b.members.length * DIM.W + (b.members.length - 1) * DIM.PGAP;
    b.minHop = Math.min(...comp.map((x) => hop.get(x)));
    comp.forEach((id) => blockOf.set(id, b));
    blocks.push(b);
  }

  const unionsOf = groupBy(unions, (u) => new Set([...u.partners, ...u.children]));
  const parentUnionsOf = groupBy(unions.filter((u) => u.partners.length), (u) => u.children);
  const childUnionsOf = groupBy(unions.filter((u) => u.children.length), (u) => u.partners);
  for (const b of blocks) b.childUnions = unions.filter((u) => u.children.length && u.partners.some((p) => blockOf.get(p) === b));

  const families = groupBy(unions.filter((u) => u.partners.length && u.children.length), (u) => [gen.get(u.partners[0])]);
  // Lines of each gap, ready to measure: the parents, and each child with its pull
  // (people by index; children as index, pull pairs)
  const index = new Map(members.map((id, i) => [id, i]));
  const gapLines = new Map([...families].map(([k, fams]) => [k, fams.map((u) => ({
    partners: u.partners.map((p) => index.get(p)),
    children: u.children.filter((c) => gen.get(c) === k + 1).flatMap((c) => [index.get(c), 0.5 ** (hop.get(c) - blockOf.get(c).minHop)]),
  }))]));
  const gapsTouching = new Map();
  for (const [k, fams] of families) for (const u of fams) {
    for (const id of [...u.partners, ...u.children]) {
      const g = gen.get(id);
      (gapsTouching.get(g) ?? gapsTouching.set(g, new Set()).get(g)).add(k);
    }
  }

  return {
    unions, gen, blocks, blockOf, parentUnionsOf, childUnionsOf,
    focus: members.includes(focus) ? focus : null,
    gens: [...new Set(blocks.map((b) => b.gen))].sort((a, b) => a - b),
    // Families by their parents' generation, for counting crossings
    families, gapLines, index,
    // Gaps (keys of `families`) whose cost depends on the order of generation g
    gapsTouching: (g) => gapsTouching.get(g) ?? [],
    // Within a couple, the member closer to the focus pulls twice as hard toward
    // their own parents, so the focus's bloodline stays together and in-law
    // families get the longer lines.
    pull: (b, m) => 0.5 ** (hop.get(m) - b.minHop),
    unionsOf: (m) => unionsOf.get(m) ?? [],
    parentsOf: (m) => parentUnionsOf.get(m) ?? [],
    childrenOf: (m) => childUnionsOf.get(m) ?? [],
  };
}

/**
 * Arrange a partner-connected group: the hub (most partners) in the middle,
 * partners alternating either side. Partners the hub has children with go
 * nearest, so a child line never drops from beside a childless partner.
 */
function arrangeBlock(comp, adj, rank, withKids) {
  if (comp.length === 1) return comp;
  const hub = [...comp].sort((a, b) => adj.get(b).length - adj.get(a).length || rank.get(a) - rank.get(b))[0];
  const seq = [hub];
  const seen = new Set([hub]);
  const q = [hub];
  let right = true;
  while (q.length) {
    const c = q.shift();
    const ns = adj.get(c).filter((n) => !seen.has(n))
      .sort((a, b) => withKids(c, b) - withKids(c, a) || rank.get(a) - rank.get(b));
    for (const n of ns) {
      seen.add(n);
      q.push(n);
      if (c === hub) {
        // hub's partners fill outward from the hub, alternating sides
        if (right) seq.push(n); else seq.unshift(n);
        right = !right;
      } else {
        // anyone else goes directly beside their partner, on the outer side
        const ci = seq.indexOf(c);
        seq.splice(ci > seq.indexOf(hub) ? ci + 1 : ci, 0, n);
      }
    }
  }
  return seq;
}

// ---------------------------------------------------------------------------
// 3. Ordering: the blocks of each generation, left to right.

/**
 * Rows of blocks (generation → blocks), plus their cost: crossings first, then
 * line length. The cost is kept per gap between two generations, so a change
 * to one row only re-measures the gaps next to it.
 */
class Ordering {
  constructor(G, rows) {
    this.G = G;
    this.rows = rows;
    this.recount();
  }

  /** Re-measure everything: every slot (index within its row) and every gap. */
  recount() {
    this.s = new Float64Array(this.G.blocks.length ? this.G.index.size : 0).fill(NaN); // slot by person index; NaN: not in a row
    for (const g of this.rows.keys()) this.refreshRow(g);
    this.gaps = new Map([...this.G.families.keys()].map((g) => [g, this.gapCost(g)]));
    this.cost = sum(this.gaps.values());
    return this.cost;
  }

  refreshRow(g) {
    let i = 0;
    const { s } = this, { index } = this.G;
    for (const b of this.rows.get(g) ?? []) for (const m of b.members) s[index.get(m)] = i++;
  }

  /** Total cost if row `g` were re-measured now, without keeping it (see `commitRow`). */
  evalRow(g) {
    this.refreshRow(g);
    let c = this.cost;
    for (const k of this.G.gapsTouching(g)) c += this.gapCost(k) - this.gaps.get(k);
    return c;
  }

  /** Re-measure row `g` and keep it. */
  commitRow(g) {
    this.refreshRow(g);
    for (const k of this.G.gapsTouching(g)) this.gaps.set(k, this.gapCost(k));
    this.cost = sum(this.gaps.values());
    return this.cost;
  }

  /**
   * Edge crossings × CROSSING + total parent→child distance in slots, weighted
   * toward the focus's line (see `pull`), for the lines from generation `g` to
   * `g + 1`. Lines to anyone not in a row just now are skipped.
   */
  gapCost(g) {
    const { s } = this;
    const lines = this.G.gapLines.get(g);
    if (!lines) return 0;
    const keys = this.keyBuf ??= new Float64Array(this.G.index.size);
    const spans = this.spanBuf ??= [];
    let length = 0, n = 0, m = 0;
    for (const { partners, children } of lines) {
      let d = 0;
      for (const p of partners) d += s[p];
      if (Number.isNaN(d)) continue;
      d /= partners.length;
      let last = -Infinity, lo = Infinity, hi = -Infinity;
      for (let k = 0; k < children.length; k += 2) {
        const v = s[children[k]];
        if (Number.isNaN(v)) continue;
        // sortable by drop slot, then child slot (drop slots are averages of up to a few slots; ×12 makes them whole)
        keys[n++] = Math.round(d * 12) * KEY + v;
        length += children[k + 1] * Math.abs(d - v);
        // siblings out of their order in the file (usually birth order)
        if (v < last) length += OUT_OF_ORDER;
        last = v;
        lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
      if (hi > lo) { const sp = spans[m++] ??= [0, 0]; sp[0] = lo; sp[1] = hi; }
    }
    // Two families' children overlapping without one inside the other: each
    // family is split by the other, which reads worse than the crossings alone
    let interleaved = 0;
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
      const a = spans[i], b = spans[j];
      if (a[0] < b[0] && b[0] < a[1] && a[1] < b[1]) interleaved++;
    }
    return (crossings(keys.subarray(0, n)) + INTERLEAVED * interleaved) * CROSSING + length;
  }

  /** Apply a move to row `g` that is its own inverse; keep it only if it lowers the cost by more than `need`. */
  attempt(g, move, need = 0) {
    move();
    if (this.evalRow(g) < this.cost - need) { this.commitRow(g); return true; }
    move();
    this.refreshRow(g);
    return false;
  }

  snapshot() { return { cost: this.cost, rows: [...this.rows].map(([g, r]) => [g, r.map((b) => [b, [...b.members]])]) }; }
  restore({ rows }) {
    this.rows = new Map(rows.map(([g, r]) => [g, r.map(([b, m]) => { b.members = [...m]; return b; })]));
    this.recount();
  }

  /** Barycentre sweeps, alternately down (toward parents) and up (toward children); keeps the best ordering seen. */
  sweep(iterations = 8) {
    const { G } = this;
    let best = this.snapshot();
    for (let it = 0; it < iterations; it++) {
      const down = it % 2 === 0;
      for (const g of down ? G.gens.slice(1) : G.gens.slice(0, -1).reverse()) {
        const s = this.slotMap();
        const key = (b) => (down ? this.parentBary(b, s) : this.childBary(b, s))
          // blocks without information stay near their current slot
          ?? s.get(b.members[0]) + (b.members.length - 1) / 2;
        this.rows.set(g, sortBy(this.rows.get(g), key));
      }
      this.orient(down);
      if (this.recount() < best.cost) best = this.snapshot();
    }
    this.restore(best);
    this.orient(true);
    if (this.recount() > best.cost) this.restore(best);
  }

  /** Fresh slots of everyone in the rows as they stand. */
  slotMap() {
    const s = new Map();
    for (const row of this.rows.values()) {
      let i = 0;
      for (const b of row) for (const m of b.members) s.set(m, i++);
    }
    return s;
  }

  /** Mean slot of `b`'s parents' or children's lines in generation `g` (above or below), or null. */
  baryToward(b, g) {
    const { G } = this, vals = [];
    const at = (id) => this.s[G.index.get(id)];
    for (const m of b.members) {
      if (g < b.gen) {
        for (const u of G.parentsOf(m)) {
          const d = avg(u.partners.map(at));
          if (u.partners.every((p) => G.gen.get(p) === g) && !Number.isNaN(d)) vals.push(d);
        }
      } else {
        for (const u of G.childrenOf(m)) for (const c of u.children) if (G.gen.get(c) === g && !Number.isNaN(at(c))) vals.push(at(c));
      }
    }
    return vals.length ? avg(vals) : null;
  }

  parentBary(b, s) {
    let sum = 0, wsum = 0;
    for (const m of b.members) for (const u of this.G.parentsOf(m)) {
      if (this.G.gen.get(u.partners[0]) >= b.gen) continue;
      const w = this.G.pull(b, m);
      sum += w * dropSlot(u, s);
      wsum += w;
    }
    return wsum ? sum / wsum : null;
  }

  childBary(b, s) {
    const vals = [];
    for (const u of b.childUnions) for (const c of u.children) if (this.G.gen.get(c) > b.gen) vals.push(s.get(c));
    return vals.length ? avg(vals) : null;
  }

  /** Flip blocks whose members' parents (or children) mostly lie in the opposite order. */
  orient(useParents) {
    const { G } = this, s = this.slotMap();
    for (const b of G.blocks) {
      if (b.members.length < 2) continue;
      const pref = b.members.map((m) => {
        const vals = useParents
          ? G.parentsOf(m).map((u) => dropSlot(u, s))
          : G.childrenOf(m).flatMap((u) => u.children.filter((c) => G.gen.get(c) > b.gen).map((c) => s.get(c)));
        return vals.length ? avg(vals) : null;
      });
      if (inversions(pref) > inversions([...pref].reverse())) b.members.reverse();
    }
  }

  /** Swap neighbouring blocks, or flip a block, while that lowers the cost. */
  transpose(passes = 6) {
    for (let pass = 0; pass < passes; pass++) {
      let improved = false;
      for (const [g, row] of this.rows) {
        for (let i = 0; i < row.length; i++) {
          if (i + 1 < row.length && this.attempt(g, () => { [row[i], row[i + 1]] = [row[i + 1], row[i]]; })) improved = true;
          if (row[i].members.length > 1 && this.attempt(g, () => row[i].members.reverse())) improved = true;
        }
      }
      if (!improved) break;
    }
  }

  /**
   * Try each block at every position in its row, moving it to the cheapest if
   * that saves more than `need(b)`. Catches moves that only pay off after
   * several swaps. Returns whether anything moved.
   */
  sift(need = () => 0) {
    let moved = false;
    for (const [g, row] of this.rows) {
      for (const b of [...row]) {
        const from = row.indexOf(b);
        row.splice(from, 1);
        let bestPos = from, bestCost = this.cost - need(b);
        for (let i = 0; i <= row.length; i++) {
          if (i === from) continue;
          row.splice(i, 0, b);
          const c = this.evalRow(g);
          if (c < bestCost) { bestCost = c; bestPos = i; }
          row.splice(i, 1);
        }
        row.splice(bestPos, 0, b);
        this.commitRow(g);
        if (bestPos !== from) moved = true;
      }
    }
    return moved;
  }

  /**
   * Move a whole branch of the family (`group`, blocks joined to the rest by a
   * single line; see `branches`) at once, which sifting single blocks can't:
   * moving any one of them alone only adds crossings. The branch stays in
   * order and together in each row. Every spot in its row `first` is tried,
   * the other rows following wherever their lines to the rows already placed
   * cost least. Keeps the cheapest if it beats the current order.
   */
  moveGroup(group, first) {
    const before = this.snapshot();
    const runs = new Map();
    for (const [g, row] of this.rows) {
      const run = row.filter((b) => group.has(b));
      if (run.length) runs.set(g, run);
    }
    const gens = [...runs.keys()].sort((a, b) => Math.abs(a - first) - Math.abs(b - first) || a - b);
    const lift = () => {
      for (const [g, run] of runs) {
        this.rows.set(g, this.rows.get(g).filter((b) => !group.has(b)));
        for (const b of run) for (const m of b.members) this.s[this.G.index.get(m)] = NaN;
      }
      for (const g of gens) this.commitRow(g);
    };
    const place = (i0) => {
      for (const g of gens) {
        const row = this.rows.get(g), run = runs.get(g);
        let bestI = i0, bestC = Infinity;
        if (g !== first) {
          // Aim at the run's barycentre toward the rows already placed, and try a few spots around it
          const toward = g > first ? g - 1 : g + 1;
          const bary = (b) => this.baryToward(b, toward);
          const target = avg(run.map(bary).filter((v) => v != null));
          let at = 0;
          row.forEach((b, i) => { const v = bary(b); if (v != null && v <= target) at = i + 1; });
          for (let i = Math.max(0, at - GROUP_WINDOW); i <= Math.min(row.length, at + GROUP_WINDOW); i++) {
            row.splice(i, 0, ...run);
            const c = this.evalRow(g);
            if (c < bestC) { bestC = c; bestI = i; }
            row.splice(i, run.length);
          }
        }
        row.splice(bestI, 0, ...run);
        this.commitRow(g);
      }
      return this.cost;
    };
    // Mirrored too: a branch moved to the other side of its relatives usually wants flipping
    const mirror = () => {
      for (const run of runs.values()) { run.reverse(); for (const b of run) b.members.reverse(); }
    };
    lift();
    let best = null, bestCost = before.cost - 1e-6;
    for (const flip of [false, true]) {
      if (flip) mirror();
      for (let i = 0; i <= this.rows.get(first).length; i++) {
        const c = place(i);
        if (c < bestCost) { bestCost = c; best = { i, flip }; }
        lift();
      }
    }
    // (mirrored now; unmirror unless the best was)
    if (!best) { mirror(); this.restore(before); return false; }
    if (!best.flip) mirror();
    place(best.i);
    return true;
  }
}

/**
 * Best of a few DFS seed orders (file order, reversed, and each top-level
 * family first; each walked with in-laws' parents visited right away or
 * last), each fully refined.
 */
function tidyOrder(G) {
  const { blocks } = G;
  const tops = blocks.filter((b) => b.gen === G.gens[0]);
  const seeds = [blocks, [...blocks].reverse()];
  for (let i = 1; i < Math.min(tops.length, 6); i++) seeds.push([tops[i], ...blocks.filter((b) => b !== tops[i])]);
  // Sifting and moving branches are skipped on very large trees
  const thorough = blocks.length <= 250;
  const groups = thorough ? branches(G) : [];

  const initial = blocks.map((b) => [...b.members]);
  let best = null;
  for (const seed of seeds) for (const lazy of [false, true]) {
    blocks.forEach((b, i) => { b.members = [...initial[i]]; });
    const o = new Ordering(G, seedRows(G, seed, lazy));
    o.sweep();
    o.transpose();
    if (thorough) for (let pass = 0; pass < 2 && o.sift(); pass++);
    if (!best || o.cost < best.cost) best = o.snapshot();
  }
  const o = new Ordering(G, new Map());
  o.restore(best);
  // Moving whole branches is slower, so only the best ordering goes on to it
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const [group, first] of groups) if (o.moveGroup(group, first)) moved = true;
    if (!moved) break;
    o.transpose();
    o.sift();
  }
  return o.rows;
}

/**
 * Branches of the family that hang off the rest by a single line: cutting
 * one block's tie to a union (as partner or child) splits the component in
 * two. Each branch is the side away from the focus (or the smaller side, with
 * no focus), with the generation where it attaches. Single blocks are left to
 * sifting.
 */
function branches(G) {
  const { blocks, blockOf, unions } = G;
  const adj = new Map();
  const link = (a, b) => {
    for (const [x, y] of [[a, b], [b, a]]) (adj.get(x) ?? adj.set(x, new Set()).get(x)).add(y);
  };
  for (const u of unions) for (const id of [...u.partners, ...u.children]) link(u, blockOf.get(id));
  const focusBlock = G.focus != null ? blockOf.get(G.focus) : null;
  const out = [], seen = new Set();
  for (const u of unions) for (const b of adj.get(u)) {
    // what u still reaches without its tie to b
    const side = new Set([u]), q = [u];
    while (q.length) {
      const n = q.pop();
      for (const m of adj.get(n)) if (!side.has(m) && !(n === u && m === b)) { side.add(m); q.push(m); }
    }
    if (side.has(b)) continue;
    const uSide = blocks.filter((x) => side.has(x)), bSide = blocks.filter((x) => !side.has(x));
    const away = focusBlock ? (side.has(focusBlock) ? bSide : uSide) : (uSide.length <= bSide.length ? uSide : bSide);
    const key = away.map((x) => blocks.indexOf(x)).join();
    if (away.length < 2 || seen.has(key)) continue;
    seen.add(key);
    // the branch's end of the cut: b itself, or u's partners (its children, with none)
    const first = away.includes(b) ? b.gen : G.gen.get(u.partners[0] ?? u.children[0]);
    out.push([new Set(away), away.some((x) => x.gen === first) ? first : away[0].gen]);
  }
  return out;
}

/**
 * Rows from a walk down the tree, starting with `seed`'s top-generation blocks.
 * The parents of anyone married into a block (and, through them, that person's
 * siblings) are visited right away, so an in-law's family lands beside them
 * instead of at the end of every row; or, `lazy`, once the family they married
 * into has been walked, so it isn't split by theirs.
 */
function seedRows(G, seed, lazy = false) {
  const rows = new Map(G.gens.map((g) => [g, []]));
  const placed = new Set();
  const later = [];
  const visit = (b) => {
    if (placed.has(b)) return;
    placed.add(b);
    rows.get(b.gen).push(b);
    const inLaws = () => {
      for (const m of b.members) for (const u of G.parentsOf(m)) {
        for (const p of u.partners) if (G.gen.get(p) < b.gen) visit(G.blockOf.get(p));
      }
    };
    if (lazy) later.push(inLaws); else inLaws();
    for (const u of b.childUnions) for (const c of u.children) visit(G.blockOf.get(c));
  };
  for (const g of G.gens) for (const b of seed) if (b.gen === g) {
    visit(b);
    while (later.length) later.shift()();
  }
  return rows;
}

/**
 * Rows that keep the previous left-to-right order (`anchor`: id → previous x).
 * Each block gets an anchor x: its members' previous x, or for new blocks, the
 * average of the relatives they share a family with (spreading outward from
 * those already placed). New blocks are then sifted to their cheapest spot;
 * blocks already shown move only to remove a crossing.
 */
function keptOrder(G, anchor) {
  const { blocks, blockOf } = G;
  const isNew = (b) => !b.members.some((m) => anchor.has(m));
  for (const b of blocks) {
    const known = b.members.filter((m) => anchor.has(m));
    b.anchorX = known.length ? avg(known.map((m) => anchor.get(m))) : null;
    // keep previously shown partners in the same order
    const was = b.members.map((m) => anchor.get(m) ?? null);
    if (inversions(was) > inversions(was.reverse())) b.members.reverse();
  }
  const relatives = (b) => b.members
    .flatMap(G.unionsOf)
    .flatMap((u) => [...u.partners, ...u.children])
    .map((id) => blockOf.get(id))
    .filter((r) => r !== b && r.anchorX != null);
  for (let pending = blocks.filter(isNew); pending.length;) {
    const next = pending.map((b) => [b, relatives(b)]).filter(([, rs]) => rs.length);
    if (!next.length) break; // can't happen within a connected component
    for (const [b, rs] of next) b.anchorX = avg(rs.map((r) => r.anchorX));
    pending = pending.filter((b) => b.anchorX == null);
  }

  const rows = new Map(G.gens.map((g) => [g, sortBy(blocks.filter((b) => b.gen === g), (b) => b.anchorX ?? Infinity)]));
  const o = new Ordering(G, rows);
  for (const b of blocks) if (isNew(b) && b.members.length > 1) o.attempt(b.gen, () => b.members.reverse());
  for (let pass = 0; pass < 3 && o.sift((b) => (isNew(b) ? 0 : CROSSING / 2)); pass++);
  return o.rows;
}

/** Slot where the child line leaves a union. */
function dropSlot(u, s) {
  return u.partners.length ? avg(u.partners.map((p) => s.get(p))) : avg(u.children.map((c) => s.get(c)));
}

// ---------------------------------------------------------------------------
// 4. X positions

function placeX(G, rows) {
  const { gen, blockOf } = G;
  const x = new Map(); // id -> center
  const setBlock = (b) => b.members.forEach((m, i) => x.set(m, b.left + i * (DIM.W + DIM.PGAP) + DIM.W / 2));

  // Start from the previous positions where there are any, else from rows packed around 0
  for (const row of rows.values()) {
    let cur = 0;
    const packed = row.map((b) => { const l = cur; cur += b.width + DIM.GAP; return l; });
    const shift = -(cur - DIM.GAP) / 2;
    const starts = row.map((b, i) => (b.anchorX != null ? b.anchorX - b.width / 2 : packed[i] + shift));
    isotonic(starts, row.map((b) => b.width)).forEach((l, i) => { row[i].left = l; setBlock(row[i]); });
  }

  const dropX = (u) => unionDropX(u, x, blockOf);
  const blockShift = (b) => {
    let sum = 0, n = 0;
    const seen = new Set();
    for (const m of b.members) for (const u of G.parentsOf(m)) {
      if (seen.has(u) || gen.get(u.partners[0]) >= b.gen) continue;
      seen.add(u);
      // Siblings who married into a family closer to the focus are held in
      // place by it; centring the group on them too would push this child
      // past the parents, away from everyone.
      const kids = u.children.filter((c) => gen.get(c) === b.gen && (blockOf.get(c) === b || G.pull(blockOf.get(c), c) === 1));
      const d = dropX(u);
      // Blend: keep the sibling group centred under the parents, and pull this
      // child toward the parents so siblings can't drift apart (a group can be
      // centred and still have a gap in the middle).
      const mineIds = b.members.filter((c) => kids.includes(c));
      const mine = avg(mineIds.map((c) => x.get(c)));
      const w = Math.max(...mineIds.map((c) => G.pull(b, c)));
      sum += w * ((1 - INDIVIDUAL_PULL) * (d - avg(kids.map((c) => x.get(c)))) + INDIVIDUAL_PULL * (d - mine));
      n += w;
    }
    for (const u of b.childUnions) {
      const kids = u.children.filter((c) => gen.get(c) > b.gen);
      if (!kids.length) continue;
      sum += avg(kids.map((c) => x.get(c))) - dropX(u);
      n++;
    }
    return n ? sum / n : 0;
  };

  const ITER = 40;
  for (let it = 0; it < ITER; it++) {
    for (const g of it % 2 === 0 ? G.gens : [...G.gens].reverse()) {
      const row = rows.get(g);
      const lefts = isotonic(row.map((b) => b.left + blockShift(b)), row.map((b) => b.width));
      row.forEach((b, i) => { b.left = lefts[i]; setBlock(b); });
    }
  }
  return x;
}

/** x where the child line leaves a union. */
function unionDropX(u, x, blockOf) {
  const W = DIM.W;
  if (!u.partners.length) return avg(u.children.map((c) => x.get(c)));
  if (u.partners.length === 1) return x.get(u.partners[0]);
  const [a, b] = u.partners;
  const ba = blockOf?.get(a);
  if (ba && ba === blockOf.get(b)) {
    const ia = ba.members.indexOf(a), ib = ba.members.indexOf(b);
    if (Math.abs(ia - ib) === 1) return (x.get(a) + x.get(b)) / 2;
    // gap just inside the farther partner, on the side facing the first partner
    const dir = Math.sign(x.get(b) - x.get(a));
    return x.get(b) - dir * (W / 2 + DIM.PGAP / 2);
  }
  return avg(u.partners.map((p) => x.get(p)));
}

/**
 * Closest (least squares) lefts to `targets` such that
 * left[i+1] >= left[i] + width[i] + GAP. Pool-adjacent-violators on
 * y_i = left_i - offset_i, which must be non-decreasing.
 */
function isotonic(targets, widths) {
  const n = targets.length;
  const off = new Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) { off[i] = acc; acc += widths[i] + DIM.GAP; }
  const stack = []; // {sum, count}
  for (let i = 0; i < n; i++) {
    stack.push({ sum: targets[i] - off[i], count: 1 });
    while (stack.length > 1) {
      const t = stack[stack.length - 1], s = stack[stack.length - 2];
      if (s.sum / s.count <= t.sum / t.count) break;
      stack.pop();
      s.sum += t.sum;
      s.count += t.count;
    }
  }
  const out = [];
  for (const blk of stack) for (let k = 0; k < blk.count; k++) out.push(blk.sum / blk.count);
  return out.map((y, i) => y + off[i]);
}

// ---------------------------------------------------------------------------
// 5. Geometry

/** Boxes and line paths; translated so the people in `before` (id → previous node) stay put as a group. */
function buildGeometry(order, unions, gen, pos, before) {
  const { W, H } = DIM;
  const shared = order.filter((id) => before.has(id));
  const shiftX = median(shared.map((id) => before.get(id).x - pos.get(id)));
  pos = new Map([...pos].map(([id, x]) => [id, x + shiftX]));
  const top = (id) => y.get(id) - H / 2;
  const y = new Map();
  const genRows = groupBy(order, (id) => [gen.get(id)]);
  const gens = [...genRows.keys()].sort((a, b) => a - b);

  // Block adjacency (for partner routing) from final x positions
  const sorted = new Map(gens.map((g) => [g, [...genRows.get(g)].sort((a, b) => pos.get(a) - pos.get(b))]));
  const adjacent = (a, b) => {
    if (gen.get(a) !== gen.get(b)) return false;
    const row = sorted.get(gen.get(a));
    return Math.abs(row.indexOf(a) - row.indexOf(b)) === 1 && Math.abs(pos.get(a) - pos.get(b)) < W + DIM.PGAP + 1;
  };

  // Partner links and routed-lane assignment per generation
  const partnerLinks = [];
  const routedByGen = new Map();
  for (const u of unions) {
    const [a, ...rest] = u.partners;
    rest.forEach((b, k) => {
      const link = { key: `p-${u.ri}-${k}`, ri: u.ri, a, b, current: u.current, speculative: u.speculative, kind: adjacent(a, b) ? "adjacent" : gen.get(a) === gen.get(b) ? "routed" : "cross" };
      if (link.kind === "routed") {
        const lo = Math.min(pos.get(a), pos.get(b)), hi = Math.max(pos.get(a), pos.get(b));
        const list = routedByGen.get(gen.get(a)) ?? routedByGen.set(gen.get(a), []).get(gen.get(a));
        link.lane = laneFor(list, lo, hi);
      }
      partnerLinks.push(link);
    });
  }

  // Child bus lanes per parent generation
  const busByGen = new Map();
  const childGroups = [];
  for (const u of unions) {
    if (!u.children.length) continue;
    const pg = u.partners.length ? Math.min(...u.partners.map((p) => gen.get(p))) : gen.get(u.children[0]) - 1;
    const dx = unionDropX(u, pos, null) ?? 0;
    const routedDrop = u.partners.length >= 2 && !adjacent(u.partners[0], u.partners[1]) && gen.get(u.partners[0]) === gen.get(u.partners[1]);
    const xs = u.children.map((c) => pos.get(c));
    const lo = Math.min(dx, ...xs), hi = Math.max(dx, ...xs);
    const list = busByGen.get(pg) ?? busByGen.set(pg, []).get(pg);
    childGroups.push({ u, pg, dx: routedDrop ? routedDropX(u, pos) : dx, lane: laneFor(list, lo - 4, hi + 4) });
  }

  // Row y positions
  const rowTop = new Map();
  let cursor = 0;
  const minG = gens[0] ?? 0, maxG = gens.at(-1) ?? 0;
  for (let g = minG - 1; g <= maxG; g++) {
    const routes = routedByGen.get(g)?.length ?? 0;
    if (g >= minG) {
      if (routes) cursor += DIM.ROUTE + (lanesUsed(routedByGen.get(g)) - 1) * DIM.ROUTE_LANE;
      rowTop.set(g, cursor);
      cursor += H;
    }
    const lanes = busByGen.get(g) ? lanesUsed(busByGen.get(g)) : 0;
    if (g >= minG) cursor += DIM.BUS + Math.max(0, lanes - 1) * DIM.LANE + DIM.BELOW_BUS;
  }
  const shiftY = median(shared.map((id) => before.get(id).y - (rowTop.get(gen.get(id)) + H / 2)));
  for (const [g, t] of rowTop) rowTop.set(g, t + shiftY);
  for (const id of order) y.set(id, rowTop.get(gen.get(id)) + H / 2);

  const nodes = order.map((id) => ({ id, x: pos.get(id), y: y.get(id), gen: gen.get(id) }));

  /** Nearest x to `x0` that doesn't pass through any box in generations `gens`. */
  const freeX = (x0, gens) => {
    const pad = 8;
    const blocked = gens.flatMap((g) => (genRows.get(g) ?? []).map((id) => [pos.get(id) - W / 2 - pad, pos.get(id) + W / 2 + pad]));
    const free = (x) => blocked.every(([l, r]) => x <= l || x >= r);
    if (free(x0)) return x0;
    const candidates = blocked.flatMap(([l, r]) => [l, r]).filter(free);
    return candidates.sort((a, b) => Math.abs(a - x0) - Math.abs(b - x0))[0] ?? x0;
  };

  // Paths
  const links = [];
  for (const l of partnerLinks) {
    const { a, b } = l;
    const [L, R] = pos.get(a) <= pos.get(b) ? [a, b] : [b, a];
    let d;
    if (l.kind === "adjacent") {
      d = `M${pos.get(L) + W / 2},${y.get(L)}H${pos.get(R) - W / 2}`;
    } else if (l.kind === "routed") {
      const ry = top(a) - DIM.ROUTE - l.lane * DIM.ROUTE_LANE;
      // leave from the first partner's top (near the side facing the other), arrive at the far partner's side
      const dir = Math.sign(pos.get(b) - pos.get(a));
      const sx = pos.get(a) + dir * (W / 2 - 16 - l.lane * 8);
      const ex = pos.get(b) - dir * (W / 2 + DIM.PGAP / 2);
      d = `M${sx},${top(a)}V${ry}H${ex}V${y.get(b)}H${pos.get(b) - dir * (W / 2)}`;
    } else {
      d = `M${pos.get(a)},${y.get(a)}L${pos.get(b)},${y.get(b)}`;
    }
    links.push({ key: l.key, ri: l.ri, ids: [a, b], d, dashed: !l.current, speculative: l.speculative, type: "partner" });
  }
  for (const grp of childGroups) {
    const { u, pg, dx, lane } = grp;
    const pTop = rowTop.get(pg) ?? shiftY;
    const busY = pTop + H + DIM.BUS + lane * DIM.LANE;
    let dropY;
    if (u.partners.length === 0) dropY = busY;
    else if (u.partners.length === 1) dropY = y.get(u.partners[0]) + H / 2;
    else dropY = y.get(u.partners[0]);
    for (const c of u.children) {
      const cx = pos.get(c);
      let d = `M${dx},${dropY}V${busY}H${cx}V${top(c)}`;
      // A child more than one row down (forced when intermarriage puts a couple
      // in rows that disagree) drops through a gap in the rows in between
      // rather than through someone's box, then jogs across to the child.
      const between = [];
      for (let g = pg + 1; g < gen.get(c); g++) between.push(g);
      if (between.length) {
        const gx = freeX(cx, between);
        if (gx !== cx) d = `M${dx},${dropY}V${busY}H${gx}V${top(c) - DIM.BELOW_BUS / 2}H${cx}V${top(c)}`;
      }
      links.push({ key: `c-${u.ri}-${c}`, ri: u.ri, ids: [...u.partners, c], d, dashed: false, speculative: u.speculative, type: "child" });
    }
  }

  let minX = Infinity, maxX = -Infinity, maxY = -Infinity, minY = Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - W / 2); maxX = Math.max(maxX, n.x + W / 2);
    minY = Math.min(minY, n.y - H / 2 - DIM.ROUTE * 2); maxY = Math.max(maxY, n.y + H / 2);
  }
  return { nodes, links, bounds: nodes.length ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : { x: 0, y: 0, w: 0, h: 0 } };
}

function routedDropX(u, pos) {
  const [a, b] = u.partners;
  const dir = Math.sign(pos.get(b) - pos.get(a));
  return pos.get(b) - dir * (DIM.W / 2 + DIM.PGAP / 2);
}

/** Greedy interval lane assignment; `list` accumulates [lo, hi, lane]. */
function laneFor(list, lo, hi) {
  let lane = 0;
  while (list.some(([l, h, ln]) => ln === lane && l < hi && lo < h)) lane++;
  list.push([lo, hi, lane]);
  return lane;
}
function lanesUsed(list) { return list.length ? Math.max(...list.map((e) => e[2])) + 1 : 0; }

// ---------------------------------------------------------------------------
// Helpers

function avg(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function sum(a) { let t = 0; for (const v of a) t += v; return t; }
/**
 * Pairs of lines that cross, given each line as drop slot × KEY + child slot:
 * once sorted, the inversions in child order, counted by merge sort.
 */
function crossings(keys) {
  const n = keys.length;
  if (n < 2) return 0;
  keys.sort();
  let a = new Int32Array(n), b = new Int32Array(n), count = 0;
  for (let i = 0; i < n; i++) a[i] = keys[i] % KEY;
  for (let width = 1; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = Math.min(lo + width, n), hi = Math.min(lo + 2 * width, n);
      let i = lo, j = mid, k = lo;
      while (i < mid && j < hi) {
        if (a[j] < a[i]) { count += mid - i; b[k++] = a[j++]; } else b[k++] = a[i++];
      }
      while (i < mid) b[k++] = a[i++];
      while (j < hi) b[k++] = a[j++];
    }
    [a, b] = [b, a];
  }
  return count;
}
function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; }
/** Stable sort by a numeric key. */
function sortBy(items, key) {
  return items.map((v, i) => ({ v, i, k: key(v) })).sort((a, b) => a.k - b.k || a.i - b.i).map((e) => e.v);
}
/** Map from each key `keys(item)` yields to the items, in order. */
function groupBy(items, keys) {
  const m = new Map();
  for (const it of items) for (const k of keys(it)) (m.get(k) ?? m.set(k, []).get(k)).push(it);
  return m;
}
/** Pairs out of order in `prefs`, ignoring nulls. */
function inversions(prefs) {
  let n = 0;
  for (let i = 0; i < prefs.length; i++) for (let j = i + 1; j < prefs.length; j++) {
    if (prefs[i] != null && prefs[j] != null && prefs[i] > prefs[j]) n++;
  }
  return n;
}
