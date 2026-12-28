/* node slack-tide/tests/bank.test.cjs [file] [part/parts] : checks every ready-made Cargo board in cargo-bank.json.
   With a part such as 2/4, the slow one-answer check covers only that share, so four can run side by side. */
const C = require('../cargo.js'), path = require('path'), fs = require('fs');
const bank = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, '../cargo-bank.json'))), ids = new Set(bank.map(p => p.id)), seen = {}; [part, parts] = (process.argv[3] || '1/1').split('/').map(Number); let bad = 0;
const fail = (p, m) => { bad++; console.log('FAIL', p.id || p, m); };
for (const lv of ['calm', 'choppy', 'rough']) for (const [k, n] of [['day-', 366], ['p', 100]]) for (let i = 1; i <= n; i++) if (!ids.has(`${lv}/${k}${i}`)) fail(`${lv}/${k}${i}`, 'missing');
for (const [i, p] of bank.entries()) {
  const lv = p.id.split('/')[0], val = {}, L = C.LEVELS[lv];
  p.answer.forEach(([a, b, t]) => { val[a] = p.tiles[t][0]; val[b] = p.tiles[t][1]; });
  if (Object.keys(val).length !== p.cells.length || new Set(p.answer.map(a => a[2])).size !== p.tiles.length) fail(p, 'answer does not cover the board');
  if (new Set(p.tiles.map(t => [...t].sort().join())).size !== p.tiles.length) fail(p, 'two tiles alike');
  if (!p.holds.every(g => C.met(g.rule, g.cells.map(c => val[c])))) fail(p, 'answer breaks a rule');
  if (i % parts === part - 1) { const s = C.solve(p, val, 3e6); if (s.found || s.capped) fail(p, 'more than one answer'); }
  if (p.grade < L.grade[0] || p.grade > L.grade[1]) fail(p, 'difficulty');
  if (lv === 'calm' ? !C.openers(p) : lv === 'rough' && C.openers(p)) fail(p, 'opening');
  const key = JSON.stringify([p.cells, p.holds, p.tiles]); if (seen[key]) fail(p, 'same board as ' + seen[key]); seen[key] = p.id;
}
/* the page makes a board itself if the file can't load, and it has to be the same one */
for (const id of ['calm/day-1', 'calm/day-200', 'calm/p7', 'choppy/day-9', 'choppy/p30', 'rough/day-6']) {
  const [lv, seed] = id.split('/'), a = bank.find(p => p.id === id), b = C.make(seed, lv); if (!a || JSON.stringify([a.cells, a.holds, a.tiles]) !== JSON.stringify([b.cells, b.holds, b.tiles])) fail(id, 'file and generator disagree');
}
console.log(bad ? bad + ' problems' : bank.length + ' boards, no two alike: all good'); process.exit(bad ? 1 : 0);
