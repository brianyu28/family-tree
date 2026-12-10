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
//       neighbouring blocks and sifting, keeping the fewest edge crossings;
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
    const G = componentGraph(members, unions.filter((u) => set.has(u.partners[0] ?? u.children[0])), gen, hop);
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

function componentGraph(members, unions, gen, hop) {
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

  return {
    unions, gen, blocks, blockOf, parentUnionsOf, childUnionsOf,
    gens: [...new Set(blocks.map((b) => b.gen))].sort((a, b) => a - b),
    // Families by their parents' generation, for counting crossings
    families: groupBy(unions.filter((u) => u.partners.length && u.children.length), (u) => [gen.get(u.partners[0])]),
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

/** Rows of blocks (generation → blocks), plus their cost: crossings first, then line length. */
class Ordering {
  constructor(G, rows) {
    this.G = G;
    this.rows = rows;
    this.cost = this.measure();
  }

  /** Slot (index within its row) of every person. */
  slots() {
    const s = new Map();
    for (const row of this.rows.values()) {
      let i = 0;
      for (const b of row) for (const m of b.members) s.set(m, i++);
    }
    return s;
  }

  /** Edge crossings × CROSSING + total parent→child distance in slots, weighted toward the focus's line (see `pull`). */
  measure() {
    const { G } = this, s = this.slots();
    let crossings = 0, length = 0;
    for (const [g, fams] of G.families) {
      const edges = [];
      for (const u of fams) {
        const d = dropSlot(u, s);
        for (const c of u.children) if (G.gen.get(c) === g + 1) {
          edges.push([d, s.get(c)]);
          length += G.pull(G.blockOf.get(c), c) * Math.abs(d - s.get(c));
        }
      }
      for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
        if ((edges[i][0] - edges[j][0]) * (edges[i][1] - edges[j][1]) < 0) crossings++;
      }
    }
    return crossings * CROSSING + length;
  }

  /** Apply a move that is its own inverse; keep it only if it lowers the cost by more than `need`. */
  attempt(move, need = 0) {
    move();
    const c = this.measure();
    if (c < this.cost - need) { this.cost = c; return true; }
    move();
    return false;
  }

  snapshot() { return { cost: this.cost, rows: [...this.rows].map(([g, r]) => [g, r.map((b) => [b, [...b.members]])]) }; }
  restore({ cost, rows }) {
    this.cost = cost;
    this.rows = new Map(rows.map(([g, r]) => [g, r.map(([b, m]) => { b.members = [...m]; return b; })]));
  }

  /** Barycentre sweeps, alternately down (toward parents) and up (toward children); keeps the best ordering seen. */
  sweep(iterations = 8) {
    const { G } = this;
    let best = this.snapshot();
    for (let it = 0; it < iterations; it++) {
      const down = it % 2 === 0;
      for (const g of down ? G.gens.slice(1) : G.gens.slice(0, -1).reverse()) {
        const s = this.slots();
        const key = (b) => (down ? this.parentBary(b, s) : this.childBary(b, s))
          // blocks without information stay near their current slot
          ?? s.get(b.members[0]) + (b.members.length - 1) / 2;
        this.rows.set(g, sortBy(this.rows.get(g), key));
      }
      this.orient(down);
      this.cost = this.measure();
      if (this.cost < best.cost) best = this.snapshot();
    }
    this.restore(best);
    this.orient(true);
    this.cost = this.measure();
    if (this.cost > best.cost) this.restore(best);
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
    const { G } = this, s = this.slots();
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
      for (const row of this.rows.values()) {
        for (let i = 0; i < row.length; i++) {
          if (i + 1 < row.length && this.attempt(() => { [row[i], row[i + 1]] = [row[i + 1], row[i]]; })) improved = true;
          if (row[i].members.length > 1 && this.attempt(() => row[i].members.reverse())) improved = true;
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
    for (const row of this.rows.values()) {
      for (const b of [...row]) {
        const from = row.indexOf(b);
        row.splice(from, 1);
        let bestPos = from, bestCost = this.cost - need(b);
        for (let i = 0; i <= row.length; i++) {
          if (i === from) continue;
          row.splice(i, 0, b);
          const c = this.measure();
          if (c < bestCost) { bestCost = c; bestPos = i; }
          row.splice(i, 1);
        }
        row.splice(bestPos, 0, b);
        if (bestPos !== from) { this.cost = bestCost; moved = true; }
      }
    }
    return moved;
  }
}

/** Best of a few DFS seed orders (file order, reversed, and each top-level family first), each fully refined. */
function tidyOrder(G) {
  const { blocks } = G;
  const tops = blocks.filter((b) => b.gen === G.gens[0]);
  const seeds = [blocks, [...blocks].reverse()];
  for (let i = 1; i < Math.min(tops.length, 6); i++) seeds.push([tops[i], ...blocks.filter((b) => b !== tops[i])]);

  const initial = blocks.map((b) => [...b.members]);
  let best = null;
  for (const seed of seeds) {
    blocks.forEach((b, i) => { b.members = [...initial[i]]; });
    const o = new Ordering(G, seedRows(G, seed));
    o.sweep();
    o.transpose();
    // Sifting is skipped on very large trees
    if (blocks.length <= 250) for (let pass = 0; pass < 2 && o.sift(); pass++);
    if (!best || o.cost < best.cost) best = o.snapshot();
  }
  const o = new Ordering(G, new Map());
  o.restore(best);
  return o.rows;
}

/**
 * Rows from a walk down the tree, starting with `seed`'s top-generation blocks.
 * The parents of anyone married into a block (and, through them, that person's
 * siblings) are visited right away, so an in-law's family lands beside them
 * instead of at the end of every row.
 */
function seedRows(G, seed) {
  const rows = new Map(G.gens.map((g) => [g, []]));
  const placed = new Set();
  const visit = (b) => {
    if (placed.has(b)) return;
    placed.add(b);
    rows.get(b.gen).push(b);
    for (const m of b.members) for (const u of G.parentsOf(m)) {
      for (const p of u.partners) if (G.gen.get(p) < b.gen) visit(G.blockOf.get(p));
    }
    for (const u of b.childUnions) for (const c of u.children) visit(G.blockOf.get(c));
  };
  for (const g of G.gens) for (const b of seed) if (b.gen === g) visit(b);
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
  for (const b of blocks) if (isNew(b) && b.members.length > 1) o.attempt(() => b.members.reverse());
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
      const kids = u.children.filter((c) => gen.get(c) === b.gen);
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
