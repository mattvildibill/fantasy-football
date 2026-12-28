/* Cargo: puzzle generator and solver.
   A puzzle is a deck of cells, split into holds with rules, plus a set of two-square
   containers (each different, 0-6 pips a side). Everything comes from a seed, so the same
   day gives the same puzzle on every device.

   How one is made, much as a person would go about it:
   1. pick the day's emphasis (sums, twins, spread, roomy or mixed), so days feel different
   2. draw a deck, often a symmetrical one, by laying containers side by side: a full layout always exists
   3. split it into holds, choose which are "all the same" or "all different", and fill in containers to suit
   4. label the holds loosely, then look for a second answer; while there is one, tighten a rule that
      lets it through, until exactly one arrangement of pips is left. Then free any rule that isn't needed
   5. test-solve it the way a person does. A calm board must have an obvious first move, a
      rough one must not, and every level has a band for how many "what if?" steps a solver may need
   6. turn down slogs, pushovers, stringy shapes and mere matching, then keep the best of several
      drafts: varied rules, few giveaways, a tidy shape, and totals that pin down particular containers */
const Cargo = (() => {
  const LEVELS = {
    calm:   { n: [4, 6],   w: 5, h: 5, size: [1, 4], grade: [0, 0], doubles: 2, draws: 1, loose: .25, same: .34, lone: .34 },
    choppy: { n: [7, 8],   w: 5, h: 5, size: [1, 5], grade: [0, 2], doubles: 3, draws: 1, loose: .5, same: .4, lone: .25 },
    rough:  { n: [11, 15], w: 7, h: 7, size: [2, 4], grade: [1, 7], doubles: 4, draws: 3, loose: .45, same: .55, lone: .3 }
  };

  /* what a day leans towards, as changes to its level's settings */
  const LEANS = {
    mixed: {}, sums: { same: .15, spread: .3, loose: .3 }, twins: { same: .7, spread: .3 },
    spread: { same: .3, spread: .85, swap: 'diff' }, roomy: { same: .4, spread: .4, loose: .8, swap: 'loose' }
  };

  function rng(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = h << 13 | h >>> 19; }
    let a = h >>> 0;
    const next = () => {
      a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
    next.pick = a => a[Math.floor(next() * a.length)];
    next.shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    return next;
  }

  const sum = a => a.reduce((x, y) => x + y, 0);

  /* Is a hold's rule met by a full list of values? */
  function met(rule, vals) {
    switch (rule.t) {
      case 'sum': return sum(vals) === rule.n;
      case 'under': return sum(vals) < rule.n;
      case 'over': return sum(vals) > rule.n;
      case 'same': return vals.every(v => v === vals[0]);
      case 'diff': return new Set(vals).size === vals.length;
    }
    return true;
  }

  /* Could it still be met with `left` empty squares? */
  function open(rule, vals, left) {
    if (!left) return met(rule, vals);
    const s = sum(vals);
    switch (rule.t) {
      case 'sum': return s <= rule.n && s + 6 * left >= rule.n;
      case 'under': return s < rule.n;
      case 'over': return s + 6 * left > rule.n;
      case 'same': return vals.every(v => v === vals[0]);
      case 'diff': return new Set(vals).size === vals.length;
    }
    return true;
  }

  function grow(R, L, n) {
    const { w, h } = L, used = new Map(), pairs = [];
    const nb = c => { const x = c % w, y = (c - x) / w, o = []; if (x) o.push(c - 1); if (x < w - 1) o.push(c + 1); if (y) o.push(c - w); if (y < h - 1) o.push(c + w); return o; };
    const add = (a, b) => { used.set(a, 1); used.set(b, 1); pairs.push([a, b]); };
    const s = R.int(0, w * h - 1); add(s, R.pick(nb(s)));
    while (pairs.length < n) {
      const opts = [];
      for (let a = 0; a < w * h; a++) if (!used.has(a)) for (const b of nb(a)) if (b > a && !used.has(b)) {
        const touch = [...nb(a), ...nb(b)].filter(c => used.has(c)).length;
        for (let k = 0; k < touch; k++) opts.push([a, b]);
      }
      if (!opts.length) return null;
      add(...R.pick(opts));
    }
    return { cells: [...used.keys()].sort((a, b) => a - b), pairs, nb };
  }

  /* The same, but the left half mirrors the right. */
  function mirror(R, L, n) {
    const w = R.int(Math.max(3, L.w - 2), L.w), h = L.h, W = L.w, used = new Set(), pairs = [];
    const nb = c => { const x = c % W, y = (c - x) / W, o = []; if (x) o.push(c - 1); if (x < W - 1) o.push(c + 1); if (y) o.push(c - W); if (y < h - 1) o.push(c + W); return o; };
    const flip = c => c - c % W + (w - 1 - c % W), opts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (const [a, b] of [[y * W + x, x < w - 1 ? y * W + x + 1 : -1], [y * W + x, y < h - 1 ? (y + 1) * W + x : -1]]) {
      if (b < 0) continue;
      const m = [flip(a), flip(b)].sort((p, q) => p - q), self = m[0] === a && m[1] === b;
      if (self) opts.push([[a, b]]); else if (a < m[0] && !m.includes(a) && !m.includes(b)) opts.push([[a, b], m]);
    }
    while (pairs.length < n) {
      const can = opts.filter(o => pairs.length + o.length <= n && o.flat().every(c => !used.has(c)) && (!pairs.length || o.some(p => p.some(c => nb(c).some(x => used.has(x))))));
      if (!can.length) return null;
      const o = R.pick(can); o.forEach(p => { pairs.push(p); p.forEach(c => used.add(c)); });
    }
    const cells = [...used].sort((a, b) => a - b);
    return joined(cells, nb) ? { cells, pairs, nb } : null;
  }

  function split(R, L, cells, nb) {
    const left = new Set(cells), out = [];
    while (left.size) {
      const c = [...left].sort((a, b) => nb(a).filter(x => left.has(x)).length - nb(b).filter(x => left.has(x)).length || a - b)[0];
      const want = R.int(...L.size), g = [c]; left.delete(c);
      while (g.length < want) {
        const f = [...new Set(g.flatMap(nb))].filter(x => left.has(x));
        if (!f.length) break;
        const x = R.pick(f); g.push(x); left.delete(x);
      }
      out.push(g);
    }
    /* most stray single squares join the smallest hold next door */
    for (const g of [...out]) if (g.length === 1 && out.length > 2 && R() < .85) {
      const by = out.filter(o => o !== g && o.length <= L.size[1] && o.some(c => nb(c).includes(g[0]))).sort((a, b) => a.length - b.length)[0];
      if (by) { by.push(g[0]); out.splice(out.indexOf(g), 1); }
    }
    return out.map(g => g.sort((a, b) => a - b));
  }

  /* Choose different containers for a known layout, keeping to the same/different holds. */
  function load(R, pairs, holds, kinds) {
    const where = {}; holds.forEach((g, i) => g.forEach(c => where[c] = i));
    const val = {}, used = new Set(); let steps = 0;
    const order = [...pairs].sort((a, b) => b.filter(c => kinds[where[c]]).length - a.filter(c => kinds[where[c]]).length);
    const fits = c => { const i = where[c]; return !kinds[i] || open({ t: kinds[i] }, holds[i].filter(x => x in val).map(x => val[x]), holds[i].filter(x => !(x in val)).length); };
    const go = k => {
      if (k === order.length) return true;
      if (++steps > 3000) return false;
      const [a, b] = order[k], all = [];
      for (let p = 0; p < 7; p++) for (let q = 0; q < 7; q++) all.push([p, q]);
      for (const [p, q] of R.shuffle(all)) {
        const id = Math.min(p, q) * 7 + Math.max(p, q);
        if (used.has(id)) continue;
        val[a] = p; val[b] = q;
        if (fits(a) && fits(b)) { used.add(id); if (go(k + 1)) return true; used.delete(id); }
        delete val[a]; delete val[b];
      }
      return false;
    };
    return go(0) ? val : null;
  }

  /* Look for an arrangement whose pips differ from `known` (or any at all when known is null).
     Always works on the most constrained square next. */
  function solve(p, known, cap = 20000) {
    const { cells, w, holds, tiles } = p, size = Math.max(...cells) + 1;
    const val = new Int8Array(size).fill(-1), where = new Int8Array(size).fill(-1), nbs = [];
    holds.forEach((g, i) => g.cells.forEach(c => where[c] = i));
    const inside = c => c >= 0 && c < size && where[c] >= 0;
    for (const c of cells) nbs[c] = [c % w ? c - 1 : -1, c % w < w - 1 ? c + 1 : -1, c - w, c + w].filter(inside);
    const H = holds.map(g => ({ t: g.rule.t, n: g.rule.n, s: 0, left: g.cells.length, seen: 0 }));
    const spent = tiles.map(() => false), laid = [], stock = new Int8Array(7);
    tiles.forEach(([a, b]) => { stock[a]++; stock[b]++; });
    let nodes = 0, capped = false;

    /* Values a square may take, as bits, given what else is in its hold. */
    const mask = c => {
      const h = H[where[c]], rest = h.left - 1; let m = 0;
      let lo = 0, hi = 0;
      if (h.t === 'sum' || h.t === 'under' || h.t === 'over') {
        for (let v = 0, k = rest; k > 0 && v < 7; v++) { const u = Math.min(k, stock[v]); lo += u * v; k -= u; }
        for (let v = 6, k = rest; k > 0 && v >= 0; v--) { const u = Math.min(k, stock[v]); hi += u * v; k -= u; }
      }
      for (let v = 0; v < 7; v++) {
        if (!stock[v]) continue;
        const s = h.s + v;
        if (h.t === 'sum' ? s + lo <= h.n && s + hi >= h.n : h.t === 'under' ? s + lo < h.n : h.t === 'over' ? s + hi > h.n
          : h.t === 'same' ? (!h.seen || h.seen === 1 << v) && stock[v] > rest : h.t === 'diff' ? !(h.seen >> v & 1) : true) m |= 1 << v;
      }
      return m;
    };
    /* Both halves in one hold need checking together. */
    const both = (h, a, b) => {
      const s = h.s + a + b, k = h.left - 2;
      switch (h.t) {
        case 'sum': return s <= h.n && s + 6 * k >= h.n;
        case 'under': return s < h.n;
        case 'over': return s + 6 * k > h.n;
        case 'same': return a === b;
        case 'diff': return a !== b;
      }
      return true;
    };
    const put = (c, v) => { const h = H[where[c]], was = h.seen; val[c] = v; h.s += v; h.left--; h.seen |= 1 << v; stock[v]--; return was; };
    const take = (c, was) => { const h = H[where[c]], v = val[c]; val[c] = -1; h.s -= v; h.left++; h.seen = was; stock[v]++; };
    const same = () => known && cells.every(c => val[c] === known[c]);

    const go = () => {
      if (laid.length === tiles.length) return !same();
      if (++nodes > cap) { capped = true; return false; }
      const masks = [];
      for (const c of cells) if (val[c] < 0 && !(masks[c] = mask(c))) return false;
      let best = null;
      for (const c of cells) {
        if (val[c] >= 0) continue;
        const opts = [], mc = masks[c];
        for (const d of nbs[c]) {
          if (val[d] >= 0) continue;
          const md = masks[d], one = where[c] === where[d] ? H[where[c]] : null;
          for (let t = 0; t < tiles.length; t++) {
            if (spent[t]) continue;
            const x = tiles[t][0], y = tiles[t][1];
            if (mc >> x & 1 && md >> y & 1 && (!one || both(one, x, y))) opts.push([c, d, x, y, t]);
            if (x !== y && mc >> y & 1 && md >> x & 1 && (!one || both(one, x, y))) opts.push([c, d, y, x, t]);
          }
          if (best && opts.length >= best.length) break;
        }
        if (!opts.length) return false;
        if (!best || opts.length < best.length) { best = opts; if (best.length === 1) break; }
      }
      for (const [c, d, u, v, t] of best) {
        const a = put(c, u), b = put(d, v); spent[t] = true; laid.push([c, d, t]);
        if (go()) return true;
        laid.pop(); spent[t] = false; take(d, b); take(c, a);
        if (capped) return false;
      }
      return false;
    };
    const found = go();
    return { found, capped, nodes, val: found ? Object.fromEntries(cells.map(c => [c, val[c]])) : null, laid: found ? [...laid] : null };
  }

  const lones = holds => holds.filter(g => g.cells.length === 1 && g.rule.t === 'sum').length;

  /* Few stray arms, some solid middle, not too long and thin. */
  function tidy({ cells, nb }, W) {
    const at = new Set(cells), xs = cells.map(c => c % W), ys = cells.map(c => Math.floor(c / W)), span = a => Math.max(...a) - Math.min(...a);
    return sum(cells.map(c => { const k = nb(c).filter(x => at.has(x)).length; return k === 1 ? -1 : k === 4 ? .15 : 0; })) - Math.abs(span(xs) - span(ys)) * .3;
  }

  function attempt(R, L) {
    const draw = R() < .5 ? mirror : grow, decks = Array.from({ length: L.draws }, () => draw(R, L, R.int(...L.n))).filter(Boolean);
    const deck = decks.sort((a, b) => tidy(b, L.w) - tidy(a, L.w))[0]; if (!deck) return null;
    if (deck.cells.filter(c => !joined(deck.cells.filter(x => x !== c), deck.nb)).length > deck.cells.length / 4) return null; // too stringy
    const groups = split(R, L, deck.cells, deck.nb);
    const kinds = groups.map(g => g.length < 2 ? null : g.length <= 5 && R() < L.same ? 'same' : g.length > 2 && R() < (L.spread ?? .4) ? 'diff' : null);
    const val = load(R, deck.pairs, groups, kinds); if (!val) return null;
    if (deck.pairs.filter(([a, b]) => val[a] === val[b]).length > L.doubles) return null;
    const holds = groups.map((g, i) => {
      const s = sum(g.map(c => val[c]));
      let rule;
      if (kinds[i]) rule = { t: kinds[i] };
      else if (R() < L.loose) {
        const lo = s < 3 * g.length + R.int(-1, 1);
        rule = g.length === 1 && R() < .4 ? { t: 'free' } : lo ? { t: 'under', n: s + R.int(1, 2) } : s > 0 ? { t: 'over', n: s - R.int(1, Math.min(2, s)) } : { t: 'sum', n: 0 };
      } else rule = { t: 'sum', n: s };
      return { cells: g, rule };
    });
    const tiles = R.shuffle(deck.pairs.map(([a, b]) => [val[a], val[b]].sort((x, y) => x - y)));
    const p = { w: L.w, h: L.h, cells: deck.cells, holds, tiles };
    let last;
    for (let k = 0; k < 40; k++) {
      if (lones(holds) > L.lone * Math.max(holds.length, L.n[1] * .8)) return null; // too many squares given away
      last = solve(p, val, 2500);
      if (last.capped) return null;
      if (!last.found) break;
      const bad = R.shuffle(holds).filter(g => g.cells.some(c => last.val[c] !== val[c]));
      const fix = bad.find(g => g.rule.t !== 'sum' && sum(g.cells.map(c => last.val[c])) !== sum(g.cells.map(c => val[c])));
      if (fix) { fix.rule = { t: 'sum', n: sum(fix.cells.map(c => val[c])) }; continue; }
      /* a sum alone can't tell them apart: divide the hold where the two answers differ, as evenly as it will go */
      const g = bad.sort((a, b) => b.cells.length - a.cells.length)[0], part = divide(R, g.cells, deck.nb, c => last.val[c] - val[c]);
      if (!part) return null;
      const s = sum(part.map(c => val[c]));
      g.cells = g.cells.filter(x => !part.includes(x));
      if (g.rule.t === 'sum' || g.rule.t === 'over' && g.rule.n > s) g.rule.n -= s;
      else if (g.rule.t === 'over' || g.cells.length === 1) g.rule = { t: 'sum', n: sum(g.cells.map(x => val[x])) };
      holds.push({ cells: part, rule: { t: 'sum', n: s } });
    }
    if (last.found) return null;
    /* over/under rules and single squares that aren't needed go free */
    for (const g of R.shuffle(holds)) {
      if (g.rule.t === 'free' || (g.rule.t !== 'under' && g.rule.t !== 'over' && g.cells.length > 1)) continue;
      const was = g.rule; g.rule = { t: 'free' };
      const z = solve(p, val, 2500);
      if (z.found || z.capped) g.rule = was; else last = z;
    }
    /* let the day's emphasis show: swap a few exact totals for its kind of rule, where one answer survives */
    let swaps = L.n[1] > 8 ? 3 : 1;
    if (L.swap) for (const g of R.shuffle(holds)) {
      const v = g.cells.map(c => val[c]), n = sum(v), was = g.rule;
      if (!swaps || was.t !== 'sum' || v.length < 2 || L.swap === 'diff' && new Set(v).size < v.length) continue;
      g.rule = L.swap === 'diff' ? { t: 'diff' } : n <= 3 * v.length ? { t: 'under', n: n + 1 } : { t: 'over', n: n - 1 };
      const z = solve(p, val, 2500);
      if (z.found || z.capped) g.rule = was; else { last = z; swaps--; }
    }
    /* one square with one possible value may as well say so */
    for (const g of holds) if (g.cells.length === 1 && (g.rule.t === 'under' || g.rule.t === 'over')) {
      const can = [0, 1, 2, 3, 4, 5, 6].filter(v => met(g.rule, [v]));
      if (can.length === 1) g.rule = { t: 'sum', n: can[0] };
    }
    /* trim to the box the deck really fills */
    const xs = p.cells.map(c => c % p.w), ys = p.cells.map(c => Math.floor(c / p.w));
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 + 1, h = Math.max(...ys) - y0 + 1;
    const m = c => (Math.floor(c / p.w) - y0) * w + c % p.w - x0;
    return {
      w, h, cells: p.cells.map(m), tiles, work: last.nodes,
      holds: holds.map(g => ({ cells: g.cells.map(m), rule: g.rule })),
      answer: deck.pairs.map(([a, b]) => { const t = tiles.findIndex(([x, y]) => x === Math.min(val[a], val[b]) && y === Math.max(val[a], val[b])); return tiles[t][0] === val[a] ? [m(a), m(b), t] : [m(b), m(a), t]; })
    };
  }

  function divide(R, cells, nb, gap) {
    let best = null;
    for (let i = 0; i < 40 && cells.length > 1; i++) {
      const want = R.int(1, cells.length >> 1), part = [R.pick(cells)];
      while (part.length < want) { const f = part.flatMap(nb).filter(x => cells.includes(x) && !part.includes(x)); if (!f.length) break; part.push(R.pick(f)); }
      if ((!best || part.length > best.length) && sum(part.map(gap)) && joined(cells.filter(x => !part.includes(x)), nb)) best = part;
    }
    return best;
  }

  function joined(cells, nb) {
    const s = new Set(cells), q = [cells[0]]; s.delete(cells[0]);
    while (q.length) for (const x of nb(q.pop())) if (s.delete(x)) q.push(x);
    return !s.size;
  }

  /* Grade a puzzle by solving it as a person would: rule out what can't fit hold by hold, and count dots across
     holds ("those three sixes are all spoken for"). When that runs dry, ask "what if this square were a 4?".
     The grade is how many of those questions it takes; 99 means one inside another. */
  function grade(p, max = 40) {
    const inside = new Set(p.cells), where = {}; p.holds.forEach((g, i) => g.cells.forEach(c => where[c] = i));
    let opts = [];
    for (const a of p.cells) for (const b of [a % p.w < p.w - 1 ? a + 1 : -1, a + p.w]) if (inside.has(b)) p.tiles.forEach(([x, y], t) => { opts.push([a, b, x, y, t]); if (x !== y) opts.push([a, b, y, x, t]); });
    const spot = o => o[0] * 100 + o[1], ends = k => [Math.floor(k / 100), k % 100], clash = (o, q) => o[0] === q[0] || o[0] === q[1] || o[1] === q[0] || o[1] === q[1];
    const total = Array(7).fill(0); p.tiles.flat().forEach(v => total[v]++);
    const values = C => { const d = {}; for (const c of p.cells) d[c] = new Set(); for (const [a, b, x, y] of C) { d[a].add(x); d[b].add(y); } return d; };

    function narrow(C) {                              // returns the options left, or null if nothing can work
      const most = p.holds.map(() => [...total]), least = p.holds.map(() => Array(7).fill(0)); // how many of each dot a hold may take
      for (;;) {
        const n = C.length, dom = values(C);
        if (new Set(C.map(o => o[4])).size < p.tiles.length || p.cells.some(c => !dom[c].size)) return null;
        for (let news = true; news;) {
          news = false; const lo = [], hi = [];
          p.holds.forEach((g, i) => {
            const k = g.cells.length, ok = g.cells.map(() => new Set()), v = [], cnt = Array(7).fill(0), mn = Array(7).fill(99), mx = Array(7).fill(0);
            const go = j => {
              if (j === k) {
                if (!met(g.rule, v) || cnt.some((x, q) => x < least[i][q])) return;
                v.forEach((x, m) => ok[m].add(x)); cnt.forEach((x, q) => { mn[q] = Math.min(mn[q], x); mx[q] = Math.max(mx[q], x); }); return;
              }
              for (const x of dom[g.cells[j]]) if (cnt[x] < most[i][x] && !(g.rule.t === 'same' && j && x !== v[0])) { cnt[x]++; v[j] = x; go(j + 1); cnt[x]--; }
              v.length = j;
            };
            go(0); lo.push(mn); hi.push(mx);
            g.cells.forEach((c, j) => { if (ok[j].size < dom[c].size) { dom[c] = ok[j]; news = true; } });
          });
          if (p.cells.some(c => !dom[c].size)) return null;
          for (let q = 0; q < 7; q++) {
            const few = sum(lo.map(m => m[q])), many = sum(hi.map(m => m[q])); if (few > total[q] || many < total[q]) return null;
            p.holds.forEach((_, i) => {
              const up = total[q] - (few - lo[i][q]), down = total[q] - (many - hi[i][q]);
              if (up < hi[i][q]) { most[i][q] = up; news = true; }
              if (down > lo[i][q]) { least[i][q] = down; news = true; }
            });
          }
        }
        C = C.filter(([a, b, x, y]) => {
          if (!dom[a].has(x) || !dom[b].has(y)) return false;
          if (where[a] !== where[b]) return true;
          const g = p.holds[where[a]];
          return g.cells.length === 2 ? met(g.rule, [x, y]) : g.rule.t === 'same' ? x === y : g.rule.t === 'diff' ? x !== y : true;
        });
        const spots = {}, homes = {};
        for (const o of C) { const k = spot(o); (spots[o[0]] ??= new Set()).add(k); (spots[o[1]] ??= new Set()).add(k); (homes[o[4]] ??= new Set()).add(k); }
        for (const c of p.cells) {
          if (!spots[c]) return null;
          if (spots[c].size > 1) continue;
          const [k] = spots[c], q = ends(k);
          C = C.filter(o => spot(o) === k || !clash(o, q));
          const ts = new Set(C.filter(o => spot(o) === k).map(o => o[4]));
          if (!ts.size) return null;
          if (ts.size === 1) C = C.filter(o => !ts.has(o[4]) || spot(o) === k);
        }
        for (const t in homes) if (homes[t].size === 1) { const q = ends([...homes[t]][0]); C = C.filter(o => o[4] === +t || !clash(o, q)); }
        if (C.length === n) return C;
      }
    }
    let C = narrow(opts), asked = 0;
    while (C) {
      const d = values(C), open = p.cells.filter(c => d[c].size > 1).sort((a, b) => d[a].size - d[b].size);
      if (!open.length) return asked;
      if (asked >= max) return asked;
      let next = null;
      for (const c of open) {
        const g = p.holds[where[c]], twins = g.rule.t === 'same' ? g.cells : [c]; if (next || twins.find(x => d[x].size > 1) !== c) continue;
        const says = (o, v) => (!twins.includes(o[0]) || o[2] === v) && (!twins.includes(o[1]) || o[3] === v);
        const v = [...d[c]].find(v => !narrow(C.filter(o => says(o, v))));
        if (v !== undefined) next = narrow(C.filter(o => !(twins.includes(o[0]) && o[2] === v) && !(twins.includes(o[1]) && o[3] === v)));
      }
      if (!next) return 99;
      C = next; asked++;
    }
    return 99;
  }

  /* Openings: squares that, judged only by their own hold and their neighbours', can take just one container one way round. */
  function openers(p) {
    const stock = Array(7).fill(0), may = {}, hold = {}, at = new Set(p.cells); p.tiles.flat().forEach(v => stock[v]++);
    p.holds.forEach((g, i) => {
      const ok = new Set(), v = [];
      const go = (from, left) => { if (!left) { if (met(g.rule, v)) v.forEach(x => ok.add(x)); return; } for (let x = from; x < 7; x++) if (stock[x]) { stock[x]--; v.push(x); go(x, left - 1); v.pop(); stock[x]++; } };
      go(0, g.cells.length); g.cells.forEach(c => { may[c] = ok; hold[c] = i; });
    });
    const clash = ({ rule: r, cells }, m, q) => r.t === 'same' ? m !== q : r.t === 'diff' ? m === q : r.t === 'free' ? false : cells.length === 2 ? !met(r, [m, q]) : r.t === 'sum' && m + q > r.n;
    return p.cells.filter(c => {
      let n = 0; const x = c % p.w;
      for (const d of [x < p.w - 1 ? c + 1 : -1, x ? c - 1 : -1, c + p.w, c - p.w]) if (at.has(d)) for (const [a, b] of p.tiles) for (const [m, q] of a === b ? [[a, b]] : [[a, b], [b, a]])
        if (may[c].has(m) && may[d].has(q) && !(hold[c] === hold[d] && clash(p.holds[hold[c]], m, q)) && ++n > 1) return false;
      return n === 1;
    }).length;
  }

  /* Totals near the top or bottom of what a hold can reach pin down which dots go there. */
  const tight = p => p.holds.filter(({ rule: r, cells }) => r.t === 'sum' && cells.length > 1 && (r.n >= cells.length * 5 || r.n <= cells.length / 2)).length;

  /* Share of squares with a partner across the deck's middle: 1 is a perfect mirror. */
  const poise = p => { const s = new Set(p.cells); return p.cells.filter(c => s.has(c - c % p.w + p.w - 1 - c % p.w)).length / p.cells.length; };

  /* Containers lying wholly inside one hold: too many and the board is only a matching exercise. */
  const nested = p => { const at = {}; p.holds.forEach((g, i) => g.cells.forEach(c => at[c] = i)); return p.answer.filter(([a, b]) => at[a] === at[b]).length; };

  /* The same board turned on its side. */
  function turned(p) {
    const t = c => c % p.w * p.h + Math.floor(c / p.w), all = a => a.map(t).sort((x, y) => x - y);
    return { ...p, w: p.h, h: p.w, cells: all(p.cells), holds: p.holds.map(g => ({ ...g, cells: all(g.cells) })), answer: p.answer.map(([a, b, k]) => [t(a), t(b), k]) };
  }

  /* "Less than 1" and "more than 11" in two squares are exact totals in disguise, so say so. */
  const plain = p => ({ ...p, holds: p.holds.map(g => ({ ...g, rule: g.rule.t === 'under' && g.rule.n === 1 ? { t: 'sum', n: 0 } : g.rule.t === 'over' && g.rule.n === g.cells.length * 6 - 1 ? { t: 'sum', n: g.rule.n + 1 } : g.rule })) });

  function make(seed, level) {
    const day = rng('day/' + level + '/' + seed), lean = day.pick(Object.keys(LEANS)), many = day.int(...LEVELS[level].n), keep = level === 'rough' ? 1 : 4, open = level === 'calm' || level === 'choppy' && day() < .4;
    /* the day's size is settled first (big boards fail more often, so leaving it to chance would favour small ones) */
    const any = { ...LEVELS[level], ...LEANS[lean] }, L = { ...any, n: [many, many] };
    let best = null, kept = 0;
    for (let i = 0; i < 60000 && !(kept && i >= 9000); i++) {
      /* a fresh stream per attempt: one long stream per day can run into another day's and repeat its board */
      const p = attempt(rng('cargo/' + level + '/' + seed + '/' + i), i < 2500 ? L : i < 9000 ? any : LEVELS[level]); if (!p) continue;
      const lone = lones(p.holds), same = sum(p.holds.map(g => g.rule.t === 'same' ? g.cells.length : 0));
      if (lone > p.holds.length * L.lone || same > p.cells.length * .6) continue;
      if (level !== 'rough' && nested(p) > p.tiles.length / 2) continue;
      const zero = p.holds.filter(g => g.rule.t === 'sum' && !g.rule.n); if (zero.length > 1 || zero[0]?.cells.length > 3) continue;
      if (sum(p.holds.map(g => g.rule.t === 'free' ? g.cells.length : 0)) > p.tiles.length / 2) continue;
      const start = openers(p); if (open ? !start : level === 'rough' && start) continue;
      p.grade = grade(p, L.grade[1] + 1);
      if (p.grade < L.grade[0] || p.grade > L.grade[1]) continue;
      const score = 2 * new Set(p.holds.map(g => g.rule.t)).size - lone * 2 + poise(p) * (level === 'calm' ? 1 : 3) + tight(p) - Math.abs(p.w - p.h) * .5 + (level === 'choppy' ? p.grade : 0)
        + (lean === 'spread' ? 2 * p.holds.filter(g => g.rule.t === 'diff').length : lean === 'roomy' ? p.holds.filter(g => g.rule.t === 'free').length : 0);
      p.lean = lean;
      if (!kept || score > best.score) best = { ...p, score };
      if (++kept >= keep) break;
    }                                                 // (a hard-to-please day drops its size, then its emphasis)
    return best && plain(day() < .5 ? turned(best) : best);
  }

  return { make, solve, grade, openers, plain, met, rng, LEVELS };
})();
if (typeof module !== 'undefined') module.exports = Cargo;
