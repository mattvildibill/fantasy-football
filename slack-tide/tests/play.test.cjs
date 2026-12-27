/* URL=http://localhost:8123/ SHOTS=dir node slack-tide/tests/play.test.cjs : plays every game in a phone-sized browser. */
const { chromium, devices } = require('playwright'), assert = require('assert');
const Cargo = require('../cargo.js'), Crews = require('../crews.js'), Words = require('../words.js');
const URL_ = process.env.URL || 'http://localhost:8123/', shots = process.env.SHOTS;
(async () => {
  const br = await chromium.launch(), errs = [];
  const ctx = await br.newContext({ ...devices['iPhone 13'], timezoneId: 'America/Los_Angeles' });
  await ctx.addInitScript(() => { if (!localStorage['slack-tide-prefs']) localStorage['slack-tide-prefs'] = JSON.stringify({ 'seen-signal': 1, 'seen-cargo': 1, 'seen-crews': 1 }); });
  const pg = await ctx.newPage(); await pg.clock.install({ time: new Date('2026-12-27T12:00:00-08:00') });
  pg.on('pageerror', e => errs.push(String(e)));
  await pg.route(/googleapis|gstatic/, r => r.abort());
  const snap = async n => { if (shots) await pg.screenshot({ path: `${shots}/${n}.png` }); };
  const fits = async n => assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), n + ' scrolls sideways');
  await pg.goto(URL_); await pg.waitForSelector('.game'); await fits('home'); if (shots) await pg.screenshot({ path: shots + '/home.png', fullPage: true });
  assert(await pg.isVisible('text=December 27'));

  /* Signal */
  const ans = Words.DECK[6];
  await pg.goto(URL_ + '#signal-7'); await pg.waitForSelector('.hoist');
  const type = async w => { for (const c of w) await pg.tap(`.key[data-k="${c}"]`); await pg.tap('.key[data-k=Enter]'); };
  await type('zzzzz'); assert.equal(await pg.textContent('#toast'), 'Not in the word list'); for (let i = 0; i < 5; i++) await pg.tap('.key[data-k=Backspace]');
  await type('raise'); await type('cloud'); await snap('signal');
  await pg.reload(); await pg.waitForSelector('.hoist'); assert.equal(await pg.locator('.flag.hit,.flag.near,.flag.miss').count(), 10, 'progress kept');
  await type(ans); await pg.waitForSelector('.end'); assert((await pg.textContent('.end')).includes(ans.toUpperCase())); await fits('signal');

  /* Cargo: taps, drags, a hint, undo */
  for (const lv of ['calm', 'choppy', 'rough']) {
    await pg.goto(URL_ + `#cargo-7-${lv}`); await pg.waitForSelector('#deck');
    if (lv === 'rough') await snap('cargo-start');
    const p = Cargo.make('day-7', lv), centre = async c => { const b = await pg.locator(`.cell[data-c="${c}"]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    for (const [i, [a, b, t]] of p.answer.entries()) {
      const box = pg.locator(`.box[data-t="${t}"]`);
      if (i === 0) { await pg.click('#hint'); await pg.click('#hint'); continue; }
      const q = [1, p.w, -1, -p.w].indexOf(b - a);
      for (let k = 0; k <= q; k++) await box.click();
      const bb = await box.boundingBox();
      if (i % 2) await pg.click(`.cell[data-c="${a}"]`, { position: { x: 8, y: 8 } });
      else {
        const fx = [.25, .5, .75, .5][q], fy = [.5, .25, .5, .75][q], [x, y] = await centre(a);
        await pg.mouse.move(bb.x + bb.width * fx, bb.y + bb.height * fy); await pg.mouse.down(); await pg.mouse.move(x - 20, y - 20, { steps: 4 }); await pg.mouse.move(x, y, { steps: 4 }); await pg.mouse.up();
      }
      if (i === 1) { await pg.click('#undo'); assert.equal(await pg.locator('#deck .box').count(), 1, 'undo'); await pg.click(`.box[data-t="${t}"]`); await pg.click(`.cell[data-c="${a}"]`, { position: { x: 8, y: 8 } }); }
      if (lv === 'rough' && i === 7) await snap('cargo-mid');
    }
    await pg.waitForSelector('.end', { timeout: 3000 }); await fits('cargo'); if (lv === 'rough') await snap('cargo-end');
  }

  /* Crews */
  const b = Crews[6]; await pg.goto(URL_ + '#crews-7'); await pg.waitForSelector('.pool');
  const pick = async ws => { for (const w of ws) await pg.click(`.name[data-w="${w}"]`); await pg.click('#send'); await pg.clock.runFor(700); };
  await pick([...b[0].w.slice(0, 3), b[1].w[0]]); assert.equal(await pg.textContent('#toast'), 'One away'); await pg.click('#none');
  await pick(b[1].w); await pg.click(`.name[data-w="${b[0].w[0]}"]`); await snap('crews');
  await pg.click('#none'); for (const i of [0, 2, 3]) await pick(b[i].w); await pg.waitForSelector('.end'); await fits('crews'); await snap('crews-end');

  /* a lost game, practice, lists */
  await pg.goto(URL_ + '#crews-6'); const o = Crews[5]; for (let i = 0; i < 4; i++) { await pick([...o[0].w.slice(0, 2), o[1].w[i], o[2].w[i]]); if (i < 3) await pg.click('#none'); }
  await pg.clock.runFor(2000); assert((await pg.textContent('.end')).includes('Out of tries'));
  await pg.goto(URL_ + '#signal-p5'); await pg.waitForSelector('.hoist'); await pg.goto(URL_ + '#cargo-p700-choppy'); await pg.waitForSelector('#deck');
  await pg.goto(URL_ + '#crews-8'); await pg.waitForSelector('.game'); // tomorrow stays closed
  await pg.goto(URL_ + '#earlier'); await pg.waitForSelector('.day'); await fits('earlier'); await snap('earlier');
  await pg.goto(URL_ + '#stats'); await pg.waitForSelector('.stat'); await fits('stats'); if (shots) await pg.screenshot({ path: shots + '/stats.png', fullPage: true });
  await pg.click('#brand'); await pg.waitForSelector('.game'); assert.equal(await pg.locator('.btn.done').count(), 5, 'all solved today');
  for (const w of [360, 1100]) { await pg.setViewportSize({ width: w, height: 760 }); for (const h of ['home', 'signal-5', 'cargo-5-rough', 'crews-5', 'earlier']) { await pg.goto(URL_ + '#' + h); await pg.waitForTimeout(80); await fits(h + ' at ' + w); if (shots && w > 1000) await snap('wide-' + h); } }
  await pg.emulateMedia({ colorScheme: 'dark' }); await pg.setViewportSize({ width: 390, height: 780 });
  for (const h of ['home', 'signal-7', 'cargo-6-choppy', 'crews-7']) { await pg.goto(URL_ + '#' + h); await pg.waitForTimeout(80); await snap('dark-' + h); }
  assert.deepEqual(errs, []); await br.close(); console.log('played everything: all good');
})().catch(e => { console.error(e); process.exit(1); });
