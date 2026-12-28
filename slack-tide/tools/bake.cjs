/* Bakes Cargo puzzles so phones don't have to compute them.
   node tools/bake.cjs <shard> <shards> [done...] > part  (skips boards already in the done files); join the parts with: node tools/bake.cjs join part... > cargo-bank.json
   The bank is only a cache: Cargo.make() gives the same puzzle for the same seed. */
const C = require('../cargo.js'), fs = require('fs'), a = process.argv.slice(2);
if (a[0] === 'join') {
  const rows = a.slice(1).flatMap(f => fs.readFileSync(f, 'utf8').trim().split('\n')).sort((x, y) => JSON.parse(x).id.localeCompare(JSON.parse(y).id, 'en', { numeric: true }));
  console.log('[\n' + rows.join(',\n') + '\n]');
} else {
  const jobs = [];
  for (let d = 1; d <= 366; d++) for (const lv of Object.keys(C.LEVELS)) jobs.push([lv, 'day-' + d]);
  for (let k = 1; k <= 100; k++) for (const lv of Object.keys(C.LEVELS)) jobs.push([lv, 'p' + k]);
  const done = new Set(a.slice(2).flatMap(f => fs.readFileSync(f, 'utf8').trim().split('\n')).map(l => JSON.parse(l).id));
  jobs.filter(([lv, seed]) => !done.has(lv + '/' + seed)).forEach(([lv, seed], i) => {
    if (Math.floor(i * 7 / 3) % a[1] != a[0]) return;
    const { score, ...p } = C.make(seed, lv);
    console.log(JSON.stringify({ id: lv + '/' + seed, ...p }));
  });
}
