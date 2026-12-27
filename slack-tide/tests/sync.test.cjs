/* URL=... node slack-tide/tests/sync.test.cjs : two devices sharing one account, with a stand-in for the page's database. */
const { chromium, devices } = require('playwright'), assert = require('assert');
const U = process.env.URL || 'http://localhost:8123/';
(async () => {
  const br = await chromium.launch(), store = {}, errs = [];
  const device = async () => {
    const c = await br.newContext({ ...devices['iPhone 13'] }), p = await c.newPage(); p.on('pageerror', e => errs.push(String(e)));
    await p.route(/googleapis|gstatic/, r => r.abort());
    await p.exposeFunction('_get', k => store[k] ?? null); await p.exposeFunction('_all', () => Object.entries(store)); await p.exposeFunction('_set', (k, v) => { store[k] = v; });
    await p.addInitScript(() => {
      localStorage['slack-tide-prefs'] ||= JSON.stringify({ 'seen-signal': 1, 'seen-crews': 1, 'seen-cargo': 1 });
      const snap = (id, v) => ({ id, exists: v !== null, data: () => Object.freeze(v), metadata: { fromCache: !!window._cached } });
      const col = path => ({ get: async () => (await new Promise(f => setTimeout(f, window._slow || 0)), { docs: (await _all()).filter(([k]) => k.startsWith(path + '/')).map(([k, v]) => snap(k, v)) }), doc: id => ({ get: async () => snap(id, await _get(path + '/' + id)), set: v => _set(path + '/' + id, v) }) });
      window.claude = { use: async n => n === 'db' ? { collection: col } : n === 'user' ? { id: async () => 'me' } : null };
    });
    return p;
  };
  const a = await device(), b = await device();
  const type = async (p, w) => { for (const c of [...w, 'Enter']) await p.tap(`.key[data-k="${c}"]`); };
  await a.goto(U + '#signal-1'); await a.waitForSelector('.hoist'); await type(a, 'raise'); await a.waitForTimeout(1500);
  assert.equal(Object.keys(store).join(), 'data/users/me/m2026-12');
  await b.goto(U + '#signal-1'); await b.waitForFunction(() => document.querySelectorAll('.flag.hit,.flag.near,.flag.miss').length === 5, null, { timeout: 4000 });
  await type(b, 'cloud'); await b.goto(U + '#signal-2'); await b.waitForSelector('.hoist'); await type(b, 'money'); await b.waitForTimeout(1500);
  await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await a.waitForFunction(() => document.querySelectorAll('.flag.hit,.flag.near,.flag.miss').length === 10, null, { timeout: 4000 });
  await a.goto(U + '#home'); await a.waitForSelector('#sync'); assert((await a.textContent('#sync')).includes('your account'));

  /* opening a board before the account answers must not hide the other device's progress */
  const Cargo = require('../cargo.js'), p = Cargo.make('day-3', 'calm'), pos = Object.fromEntries(p.answer.slice(0, 3).map(([x, y, t]) => [t, [x, y]]));
  const sig = p.tiles.join('') + p.cells.join(), month = 'data/users/me/m2026-12', put = o => { store[month] = { j: JSON.stringify({ ...JSON.parse(store[month].j), ...o }) }; };
  put({ 'cargo-3-calm': { pos, ms: 5000, hints: 0, sig, t: Date.now() } });
  const c = await device(); await c.addInitScript(() => { window._slow = 1200; });
  await c.goto(U + '#cargo-3-calm'); await c.waitForSelector('#deck'); assert.equal(await c.locator('#deck .box').count(), 0);
  await c.waitForFunction(() => document.querySelectorAll('#deck .box').length === 3, null, { timeout: 5000 });

  /* news about another game leaves the open one alone */
  await c.goto(U + '#crews-2'); await c.waitForSelector('.name'); await c.locator('.name').nth(0).tap(); await c.locator('.name').nth(5).tap();
  put({ 'signal-3': { g: ['raise'], cur: '', t: Date.now() } });
  await c.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await c.waitForTimeout(1600); assert.equal(await c.locator('.name.on').count(), 2);

  /* a cached, empty copy of the account must never be written back over the real one */
  const d = await device(), before = store[month].j; await d.addInitScript(() => { window._cached = true; const k = window.claude.use; window.claude.use = async n => n === 'db' ? { collection: x => { const real = 0; return { get: async () => ({ docs: [], metadata: { fromCache: true } }), doc: id => ({ get: async () => ({ exists: false, metadata: { fromCache: true } }), set: v => _set(x + '/' + id, v) }) }; } } : k(n); });
  await d.goto(U + '#signal-4'); await d.waitForSelector('.hoist'); await type(d, 'money'); await d.waitForTimeout(1500); assert.equal(store[month].j, before);

  /* damaged or hostile saved data is dropped, not drawn */
  put({ 'signal-1': { g: ['<img src=x onerror=window.bad=1>'], cur: '', t: 1 }, 'crews-1': null, 'signal-2': {} });
  const e = await device(); await e.goto(U + '#signal-1'); await e.waitForSelector('.hoist'); await e.waitForTimeout(400); assert.equal(await e.evaluate(() => window.bad), undefined); assert.equal(await e.locator('.flag.hit,.flag.near,.flag.miss').count(), 0);
  assert.deepEqual(errs, []); await br.close(); console.log('devices stay in step, and bad data does no harm: all good');
})().catch(e => { console.error(e); process.exit(1); });
