/* node slack-tide/tests/cargo.test.cjs [days] [level] : checks every generated Cargo puzzle. */
const C = require('../cargo.js'), days = +process.argv[2] || 60;
let bad = 0;
for (const lv of process.argv[3] ? [process.argv[3]] : ['calm', 'choppy', 'rough']) {
  let lone = 0; const ms = [], work = [], n = [], kinds = {}, holds = [];
  for (let d = 1; d <= days; d++) {
    const t = performance.now(), p = C.make('day-' + d, lv); ms.push(performance.now() - t);
    const fail = m => { bad++; console.log('FAIL', lv, d, m); };
    if (!p) { fail('none'); continue; }
    const val = {}; p.answer.forEach(([a, b, t]) => { val[a] = p.tiles[t][0]; val[b] = p.tiles[t][1]; if (![1, p.w].includes(Math.abs(a - b))) fail('split container'); });
    if (Object.keys(val).length !== p.cells.length || p.cells.length !== 2 * p.tiles.length) fail('coverage');
    if (new Set(p.answer.map(a => a[2])).size !== p.tiles.length) fail('container reused');
    if (p.holds.flatMap(g => g.cells).length !== p.cells.length) fail('holds');
    p.holds.forEach(g => { if (!C.met(g.rule, g.cells.map(c => val[c]))) fail('rule broken'); kinds[g.rule.t] = (kinds[g.rule.t] || 0) + 1; if (g.cells.length === 1 && g.rule.t === 'sum') lone++; });
    const s = C.solve(p, val, 1e6); if (s.found || s.capped) fail('not unique');
    if (!C.solve(p, null, 1e6).found) fail('unsolvable');
    if (JSON.stringify(C.make('day-' + d, lv)) !== JSON.stringify(p)) fail('not repeatable');
    if (p.grade < C.LEVELS[lv].grade[0] || p.grade > C.LEVELS[lv].grade[1]) fail('grade'); if (lv === 'calm' && !C.openers(p)) fail('no obvious start'); if (lv === 'rough' && C.openers(p)) fail('obvious start'); work.push(p.grade); n.push(p.tiles.length); holds.push(p.holds.length);
  }
  const q = (a, f) => Math.round([...a].sort((x, y) => x - y)[Math.floor(f * (a.length - 1))]);
  console.log(lv, 'ms med/max', q(ms, .5), q(ms, 1), '| grade', q(work, 0), q(work, .5), q(work, 1), '| containers', q(n, 0), q(n, 1), '| holds', q(holds, 0), q(holds, .5), q(holds, 1), kinds, 'one-square share', (lone / holds.reduce((a, b) => a + b, 0)).toFixed(2));
}
console.log(bad ? bad + ' problems' : 'all good'); process.exit(bad ? 1 : 0);
