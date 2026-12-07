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
//  3. Ordering: DFS seed order, then barycentre sweeps keeping the ordering
//     with the fewest edge crossings; blocks are flipped when that helps.
//  4. X positions: repeated sweeps where each block is pulled toward its
//     parents' drop point and its children's centre; non-overlap within a row
//     is enforced exactly with isotonic regression (pool-adjacent-violators).
//  5. Edges: partner lines (routed above the boxes when partners are not
//     adjacent) and child buses on non-overlapping lanes.

// Share of the "move toward your parents" force applied per child rather than
// per sibling group (0.5 measured best on the examples and a real 125-person tree).
const INDIVIDUAL_PULL = 0.5;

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

export function computeLayout(family, visible, focus) {
  const order = [...family.people.keys()].filter((id) => visible.has(id));
  const fileRank = new Map(order.map((id, i) => [id, i]));

  // Unions restricted to visible people
  const unions = [];
  family.relationships.forEach((r, ri) => {
    const partners = r.partners.filter((v) => visible.has(v));
    const children = r.children.filter((v) => visible.has(v));
    if (partners.length === 0 && children.length < 2) return;
    if (partners.length + children.length < 2) return;
    unions.push({ ri, partners, children, current: r.current, speculative: !!r.extra?.speculative });
  });
  const unionsOf = new Map();
  for (const u of unions) for (const p of new Set([...u.partners, ...u.children])) (unionsOf.get(p) ?? unionsOf.set(p, []).get(p)).push(u);

  // 1. generations + components
  const gen = new Map();
  const hop = new Map(); // steps from the focus (or component start), used to favour the focus's own line
  const compOf = new Map();
  const comps = [];
  const starts = visible.has(focus) ? [focus, ...order] : order;
  for (const s of starts) {
    if (gen.has(s)) continue;
    const ci = comps.length;
    const members = [s];
    gen.set(s, 0);
    hop.set(s, 0);
    compOf.set(s, ci);
    const q = [s];
    while (q.length) {
      const id = q.shift();
      const g = gen.get(id);
      for (const u of unionsOf.get(id) ?? []) {
        const isPartner = u.partners.includes(id);
        const rel = isPartner
          ? [...u.partners.map((p) => [p, g]), ...u.children.map((c) => [c, g + 1])]
          : [...u.partners.map((p) => [p, g - 1]), ...u.children.map((c) => [c, g])];
        for (const [o, og] of rel) {
          if (o === id || gen.has(o)) continue;
          gen.set(o, og);
          hop.set(o, hop.get(id) + 1);
          compOf.set(o, ci);
          members.push(o);
          q.push(o);
        }
      }
    }
    const min = Math.min(...members.map((m) => gen.get(m)));
    for (const m of members) gen.set(m, gen.get(m) - min);
    comps.push(members);
  }

  // 2–4 per component
  const pos = new Map(); // id -> center x
  let offset = 0;
  for (const members of comps) {
    const set = new Set(members);
    const cu = unions.filter((u) => set.has(u.partners[0] ?? u.children[0]));
    const local = layoutComponent(members.sort((a, b) => fileRank.get(a) - fileRank.get(b)), cu, gen, hop);
    let min = Infinity, max = -Infinity;
    for (const x of local.values()) { min = Math.min(min, x); max = Math.max(max, x); }
    for (const [id, x] of local) pos.set(id, x - min + offset + DIM.W / 2);
    offset += max - min + DIM.W + DIM.COMP_GAP;
  }

  return buildGeometry(order, unions, gen, pos);
}

// ---------------------------------------------------------------------------

function layoutComponent(members, unions, gen, hop) {
  const rank = new Map(members.map((id, i) => [id, i]));

  // Partner adjacency within the same generation
  const adj = new Map(members.map((m) => [m, []]));
  for (const u of unions) {
    for (const a of u.partners) for (const b of u.partners) {
      if (a !== b && gen.get(a) === gen.get(b) && !adj.get(a).includes(b)) adj.get(a).push(b);
    }
  }

  const kidPairs = new Set();
  for (const u of unions) if (u.children.length) for (const a of u.partners) for (const b of u.partners) if (a !== b) kidPairs.add(a + "\u0000" + b);
  const withKids = (a, b) => (kidPairs.has(a + "\u0000" + b) ? 1 : 0);

  // 2. blocks
  const blockOf = new Map();
  const blocks = [];
  for (const m of members) {
    if (blockOf.has(m)) continue;
    const comp = [];
    const q = [m];
    const seen = new Set([m]);
    while (q.length) {
      const c = q.shift();
      comp.push(c);
      for (const n of adj.get(c)) if (!seen.has(n)) { seen.add(n); q.push(n); }
    }
    const b = { members: arrangeBlock(comp, adj, rank, withKids), gen: gen.get(m), left: 0 };
    b.width = b.members.length * DIM.W + (b.members.length - 1) * DIM.PGAP;
    b.members.forEach((id) => blockOf.set(id, b));
    blocks.push(b);
  }

  const gens = [...new Set(blocks.map((b) => b.gen))].sort((a, b) => a - b);
  const rows = new Map(gens.map((g) => [g, []]));

  // 3a. seed order by DFS from the top generation down through children
  const childUnions = (b) => unions.filter((u) => u.children.length && u.partners.some((p) => blockOf.get(p) === b));
  const parentUnions = new Map();
  for (const u of unions) for (const c of u.children) (parentUnions.get(c) ?? parentUnions.set(c, []).get(c)).push(u);
  const seedRows = (seedBlocks) => {
    const placed = new Set();
    for (const g of gens) rows.set(g, []);
    const visit = (b) => {
      if (placed.has(b)) return;
      placed.add(b);
      rows.get(b.gen).push(b);
      // Pull in the parents of anyone married into this block (and, through
      // them, that person's siblings) right away, so an in-law's family lands
      // beside them instead of at the end of every row.
      for (const m of b.members) for (const u of parentUnions.get(m) ?? []) {
        for (const p of u.partners) if (gen.get(p) < b.gen) visit(blockOf.get(p));
      }
      for (const u of childUnions(b)) for (const c of u.children) visit(blockOf.get(c));
    };
    // Start from top-generation blocks, then anything left (e.g. ancestors on other lines)
    for (const g of gens) for (const b of seedBlocks) if (b.gen === g) visit(b);
  };

  // Within a couple, the member closer to the focus pulls twice as hard toward
  // their own parents, so the focus's bloodline stays together and in-law
  // families get the longer lines.
  const pull = (b, m) => 0.5 ** (hop.get(m) - Math.min(...b.members.map((x) => hop.get(x))));
  // Helper: slot positions (index-based) used by ordering heuristics
  const slots = () => {
    const s = new Map();
    for (const row of rows.values()) {
      let i = 0;
      for (const b of row) for (const m of b.members) s.set(m, i++);
    }
    return s;
  };
  const dropSlot = (u, s) => (u.partners.length ? avg(u.partners.map((p) => s.get(p))) : avg(u.children.map((c) => s.get(c))));
  // Ordering cost: edge crossings first; ties broken by total parent→child
  // distance (in slots), weighted toward the focus's own line (see `pull`).
  const crossings = () => {
    const s = slots();
    let total = 0, length = 0;
    for (const g of gens) {
      const edges = [];
      for (const u of unions) {
        if (!u.partners.length) continue;
        const pg = gen.get(u.partners[0]);
        if (pg !== g) continue;
        const d = dropSlot(u, s);
        for (const c of u.children) if (gen.get(c) === g + 1) {
          edges.push([d, s.get(c)]);
          length += pull(blockOf.get(c), c) * Math.abs(d - s.get(c));
        }
      }
      for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
        const [a1, b1] = edges[i], [a2, b2] = edges[j];
        if ((a1 - a2) * (b1 - b2) < 0) total++;
      }
    }
    return total * 1e6 + length;
  };

  const parentBary = (b, s) => {
    let sum = 0, wsum = 0;
    for (const m of b.members) for (const u of unions) {
      if (u.children.includes(m) && u.partners.length && gen.get(u.partners[0]) < b.gen) {
        const w = pull(b, m);
        sum += w * dropSlot(u, s);
        wsum += w;
      }
    }
    return wsum ? sum / wsum : null;
  };
  const childBary = (b, s) => {
    const vals = [];
    for (const u of childUnions(b)) for (const c of u.children) if (gen.get(c) > b.gen) vals.push(s.get(c));
    return vals.length ? avg(vals) : null;
  };
  const orientBlocks = (s, useParents) => {
    for (const b of blocks) {
      if (b.members.length < 2) continue;
      // Each member's preferred slot from its own parents (or its own children's unions)
      const pref = b.members.map((m) => {
        const vals = [];
        for (const u of unions) {
          if (useParents && u.children.includes(m) && u.partners.length) vals.push(dropSlot(u, s));
          if (!useParents && u.partners.includes(m)) for (const c of u.children) if (gen.get(c) > b.gen) vals.push(s.get(c));
        }
        return vals.length ? avg(vals) : null;
      });
      let inv = 0, ord = 0;
      for (let i = 0; i < pref.length; i++) for (let j = i + 1; j < pref.length; j++) {
        if (pref[i] == null || pref[j] == null) continue;
        if (pref[i] > pref[j]) inv++;
        else if (pref[i] < pref[j]) ord++;
      }
      if (inv > ord) b.members.reverse();
    }
  };
  const sortRow = (g, baryFn, s) => {
    const row = rows.get(g);
    const keyed = row.map((b, i) => {
      const v = baryFn(b, s);
      // keep blocks without information near their current slot
      const first = s.get(b.members[0]);
      return { b, k: v ?? first + (b.members.length - 1) / 2, i };
    });
    keyed.sort((x, y) => x.k - y.k || x.i - y.i);
    rows.set(g, keyed.map((x) => x.b));
  };

  // Sweeps + transpose from one seed; returns the crossing count left in `rows`.
  const optimise = () => {
    let best = snapshot(rows);
    let bestC = crossings();
    for (let it = 0; it < 8; it++) {
      const down = it % 2 === 0;
      const seq = down ? gens.slice(1) : gens.slice(0, -1).reverse();
      for (const g of seq) {
        const s = slots();
        sortRow(g, down ? parentBary : childBary, s);
      }
      orientBlocks(slots(), down);
      const c = crossings();
      if (c < bestC) { bestC = c; best = snapshot(rows); }
    }
    restore(rows, best);
    orientBlocks(slots(), true);
    if (crossings() > bestC) restore(rows, best);
    else bestC = crossings();

    // 3b. Transpose: swap neighbouring blocks (or flip a block) while that removes crossings.
    for (let pass = 0; pass < 6; pass++) {
      let improved = false;
      for (const g of gens) {
        const row = rows.get(g);
        for (let i = 0; i < row.length; i++) {
          const tries = [];
          if (i + 1 < row.length) tries.push(() => { [row[i], row[i + 1]] = [row[i + 1], row[i]]; });
          if (row[i].members.length > 1) tries.push(() => { row[i].members.reverse(); });
          for (const apply of tries) {
            apply();
            const c = crossings();
            if (c < bestC) { bestC = c; improved = true; }
            else apply(); // both moves are their own inverse
          }
        }
      }
      if (!improved) break;
    }

    // 3c. Sifting: try each block at every position in its row. Catches moves
    // that only pay off after several swaps. Skipped on very large trees.
    if (blocks.length <= 250) {
      for (let pass = 0; pass < 2; pass++) {
        let moved = false;
        for (const g of gens) {
          const row = rows.get(g);
          for (const b of [...row]) {
            const from = row.indexOf(b);
            row.splice(from, 1);
            let bestPos = from;
            for (let i = 0; i <= row.length; i++) {
              if (i === from) continue;
              row.splice(i, 0, b);
              const c = crossings();
              if (c < bestC) { bestC = c; bestPos = i; }
              row.splice(i, 1);
            }
            row.splice(bestPos, 0, b);
            if (bestPos !== from) moved = true;
          }
        }
        if (!moved) break;
      }
    }
    return bestC;
  };

  // Try a few seed orders (file order, reversed, and each top-level family first) and keep the best.
  const seeds = [blocks, [...blocks].reverse()];
  const tops = blocks.filter((b) => b.gen === gens[0]);
  for (let i = 1; i < Math.min(tops.length, 6); i++) seeds.push([tops[i], ...blocks.filter((b) => b !== tops[i])]);
  let bestOrder = null, bestCross = Infinity;
  for (const seed of seeds) {
    const saved = blocks.map((b) => [...b.members]);
    seedRows(seed);
    const c = optimise();
    if (c < bestCross) { bestCross = c; bestOrder = snapshot(rows); }
    blocks.forEach((b, i) => { b.members = saved[i]; });
  }
  restore(rows, bestOrder);

  // 4. x assignment
  const x = new Map(); // id -> center
  const setBlock = (b) => b.members.forEach((m, i) => x.set(m, b.left + i * (DIM.W + DIM.PGAP) + DIM.W / 2));
  for (const g of gens) {
    const row = rows.get(g);
    let cur = 0;
    for (const b of row) { b.left = cur; cur += b.width + DIM.GAP; }
    const shift = -(cur - DIM.GAP) / 2;
    for (const b of row) { b.left += shift; setBlock(b); }
  }

  const dropX = (u) => unionDropX(u, x, blockOf);
  const blockShift = (b, up, down) => {
    let sum = 0, n = 0;
    if (up) {
      const seen = new Set();
      for (const m of b.members) for (const u of unions) {
        if (!u.children.includes(m) || !u.partners.length || seen.has(u)) continue;
        if (gen.get(u.partners[0]) >= b.gen) continue;
        seen.add(u);
        const kids = u.children.filter((c) => gen.get(c) === b.gen);
        const d = dropX(u);
        // Blend: keep the sibling group centred under the parents, and pull this
        // child toward the parents so siblings can't drift apart (a group can be
        // centred and still have a gap in the middle).
        const mineIds = b.members.filter((c) => kids.includes(c));
        const mine = avg(mineIds.map((c) => x.get(c)));
        const w = Math.max(...mineIds.map((c) => pull(b, c)));
        sum += w * ((1 - INDIVIDUAL_PULL) * (d - avg(kids.map((c) => x.get(c)))) + INDIVIDUAL_PULL * (d - mine));
        n += w;
      }
    }
    if (down) {
      for (const u of childUnions(b)) {
        const kids = u.children.filter((c) => gen.get(c) > b.gen);
        if (!kids.length) continue;
        sum += avg(kids.map((c) => x.get(c))) - dropX(u);
        n++;
      }
    }
    return n ? sum / n : 0;
  };

  const ITER = 40;
  for (let it = 0; it < ITER; it++) {
    const down = it % 2 === 0;
    const seq = down ? gens : [...gens].reverse();
    for (const g of seq) {
      const row = rows.get(g);
      const targets = row.map((b) => b.left + blockShift(b, true, true));
      const lefts = isotonic(targets, row.map((b) => b.width));
      row.forEach((b, i) => { b.left = lefts[i]; setBlock(b); });
    }
  }
  return x;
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

function avg(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function snapshot(rows) { return new Map([...rows].map(([g, r]) => [g, r.map((b) => ({ b, m: [...b.members] }))])); }
function restore(rows, snap) {
  for (const [g, r] of snap) {
    rows.set(g, r.map(({ b, m }) => { b.members = [...m]; return b; }));
  }
}

// ---------------------------------------------------------------------------
// 5. Geometry

function buildGeometry(order, unions, gen, pos) {
  const { W, H } = DIM;
  const top = (id) => y.get(id) - H / 2;
  const y = new Map();
  const genRows = new Map();
  for (const id of order) (genRows.get(gen.get(id)) ?? genRows.set(gen.get(id), []).get(gen.get(id))).push(id);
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
    const pTop = rowTop.get(pg) ?? 0;
    const busY = pTop + H + DIM.BUS + lane * DIM.LANE;
    let dy;
    if (u.partners.length === 0) dy = busY;
    else if (u.partners.length === 1) dy = y.get(u.partners[0]) + H / 2;
    else dy = y.get(u.partners[0]);
    for (const c of u.children) {
      const cx = pos.get(c);
      let d = `M${dx},${dy}V${busY}H${cx}V${top(c)}`;
      // A child more than one row down (forced when intermarriage puts a couple
      // in rows that disagree) drops through a gap in the rows in between
      // rather than through someone's box, then jogs across to the child.
      const between = [];
      for (let g = pg + 1; g < gen.get(c); g++) between.push(g);
      if (between.length) {
        const gx = freeX(cx, between);
        if (gx !== cx) d = `M${dx},${dy}V${busY}H${gx}V${top(c) - DIM.BELOW_BUS / 2}H${cx}V${top(c)}`;
      }
      links.push({ key: `c-${u.ri}-${c}`, ri: u.ri, ids: [...u.partners, c], d, dashed: false, speculative: u.speculative, type: "child" });
    }
  }

  let minX = Infinity, maxX = -Infinity, maxY = 0, minY = Infinity;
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
