/* URL=... node slack-tide/tests/cargo-ui.test.cjs : touch and undo cases that once went wrong in Cargo. */
const { chromium, devices } = require('playwright'), assert = require('assert'), Cargo = require('../cargo.js');
const U = process.env.URL || 'http://localhost:8123/';
(async () => {
  const br = await chromium.launch(), ctx = await br.newContext({ ...devices['iPhone 13'] }), pg = await ctx.newPage(), errs = [];
  pg.on('pageerror', e => errs.push(String(e))); await pg.route(/googleapis|gstatic/, r => r.abort());
  const pos = () => pg.evaluate(() => JSON.parse(localStorage['slack-tide'])['cargo-1-calm']?.pos || {});
  const p = Cargo.make('day-1', 'calm'), [a, b, t] = p.answer[0];

  /* the clock waits while the first-visit rules are open */
  await pg.goto(U + '#cargo-1-calm'); await pg.waitForSelector('#help[open]'); await pg.waitForTimeout(2300); await pg.tap('#helpclose');
  assert.equal(await pg.textContent('#clock'), '0:00');

  /* tapping the far half of a placed tile turns it once and does not also move it */
  const hint = async () => { await pg.tap('#hint'); await pg.tap('#hint'); };
  await pg.tap('#hint'); assert.equal(await pg.locator('#deck .box').count(), 0, 'one tap on Hint only asks');
  await pg.tap('#hint'); const box = pg.locator('#deck .box'); assert.deepEqual((await pos())[t], [a, b]);
  const q = [1, p.w, -1, -p.w].indexOf(b - a), far = [[.75, .5], [.5, .75], [.25, .5], [.5, .25]][q];
  const tapFar = async () => { const r = await box.first().boundingBox(); await pg.touchscreen.tap(r.x + r.width * far[0], r.y + r.height * far[1]); };
  await tapFar(); assert.deepEqual((await pos())[t], [a, b], 'first tap only selects');
  await tapFar(); const turned = (await pos())[t]; assert.notDeepEqual(turned, [a, b]); assert(turned.includes(a) || turned.includes(b));
  await pg.tap('#undo'); assert.deepEqual((await pos())[t], [a, b], 'one undo takes back one turn');

  /* a second finger during a drag leaves nothing behind */
  const c = await ctx.newCDPSession(pg), touch = (type, pts) => c.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const r = await pg.locator('.tray .box').first().boundingBox(), x = r.x + 10, y = r.y + 10;
  await touch('touchStart', [[x, y]]); await touch('touchMove', [[x, y - 40]]); await touch('touchStart', [[x, y - 40], [40, 300]]); await touch('touchEnd', [[x, y - 40]]); await touch('touchEnd', []);
  await pg.waitForTimeout(100); assert.equal(await pg.locator('.ghost').count(), 0, 'no ghost');

  /* a tile dragged from the tray rides above the finger and lands where it is shown; the rest of the tray stays put */
  const cellAt = async i => { const z = await pg.locator(`.cell[data-c="${i}"]`).boundingBox(); return [z.x + z.width / 2, z.y + z.height / 2, z.width]; };
  const free = p.answer.map(z => z[2]).find(i => i !== t), other = p.answer.map(z => z[2]).filter(i => i !== t && i !== free).pop();
  const from = await pg.locator(`.tray .box[data-t="${free}"]`).boundingBox(), still = await pg.locator(`.tray .box[data-t="${other}"]`).boundingBox();
  const taken = (await pos())[t], spot = p.cells.find(i => i % p.w < p.w - 1 && p.cells.includes(i + 1) && !taken.includes(i) && !taken.includes(i + 1)), [cx, cy, sz] = await cellAt(spot);
  await touch('touchStart', [[from.x + from.width * .25, from.y + from.height / 2]]); await touch('touchMove', [[cx, cy + 90]]); await touch('touchMove', [[cx, cy + sz * .6]]); await touch('touchEnd', []);
  await pg.waitForTimeout(100); assert.deepEqual((await pos())[free], [spot, spot + 1], 'lands where shown');
  assert.deepEqual(await pg.locator(`.tray .box[data-t="${other}"]`).boundingBox(), still, 'tray does not shift');

  /* hints never leave fewer tiles on the board */
  let n = await box.count(); for (let i = 0; i < 12 && await pg.locator('#hint').count(); i++) { await hint(); const m = await box.count(); assert(m >= n, 'hint lost a tile'); n = m; }
  await pg.waitForSelector('.end');
  assert.deepEqual(errs, []); await br.close(); console.log('Cargo touch, undo, hints and clock: all good');
})().catch(e => { console.error(e); process.exit(1); });
