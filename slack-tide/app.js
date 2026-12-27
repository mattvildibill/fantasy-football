{
/* ---------- days ---------- */
const FIRST = [2026, 11, 21];                       // puzzle 1 is 21 December 2026
const dayNo = d => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(...FIRST)) / 864e5) + 1;
const dateOf = n => new Date(FIRST[0], FIRST[1], FIRST[2] + n - 1);
let today = Math.max(1, dayNo(new Date()));
const nice = (n, o = { weekday: 'long', month: 'long', day: 'numeric' }) => dateOf(n).toLocaleDateString(undefined, o);

const $ = (s, r = document) => r.querySelector(s), main = $('#main');
const say = m => { $('#say').textContent = m; };
/* swap the page but keep keyboard focus on the same control */
const paint = html => {
  const a = document.activeElement, d = main.contains(a) && a.dataset;
  const q = d && (a.id ? '#' + a.id : d.w ? `[data-w="${d.w}"]` : d.k ? `[data-k="${d.k}"]` : d.t ? `[data-t="${d.t}"]` : d.c ? '.tray .box' : 0);
  main.innerHTML = html;
  if (q) { const e = [q, '.end strong', '.name', '.tray .box', '#clear', '#how'].map(x => $(x, main)).find(e => e && !e.disabled); e?.focus({ preventScroll: true }); }
};
const LEVELS = ['calm', 'choppy', 'rough'], SEA = ['Easy', 'Medium', 'Hard'], NAMES = { calm: 'Easy', choppy: 'Medium', rough: 'Hard' };
const cap = s => s[0].toUpperCase() + s.slice(1);
const clock = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
let toastT; const toast = (m, ms = 1700) => { const t = $('#toast'); t.textContent = m; t.className = 'on'; clearTimeout(toastT); toastT = setTimeout(() => t.className = '', ms); };

/* ---------- saved games ----------
   recs holds one record per puzzle, by key: signal-4, cargo-4-rough, crews-4. Practice keys start their number with p.
   Kept in this browser at once, and in the person's private rows (one row a month) so other devices see them. */
const KEY = 'slack-tide';
let recs = {}, prefs = {};
/* anything saved is checked before use: a bad record is dropped, never drawn */
const NAME = /^(signal|crews|cargo)-(p?)([1-9]\d{0,5})(?:-(calm|choppy|rough))?$/;
const named = k => { const m = NAME.exec(k); return m && (m[1] === 'cargo') === !!m[4] && !(m[2] && m[1] === 'crews') ? m : null; };
const sound = (k, r) => {
  const m = named(k), num = x => Number.isFinite(x) && x >= 0; if (!m || !r || typeof r !== 'object' || !num(r.t) || ![undefined, 'won', 'lost'].includes(r.done)) return false;
  if (m[1] === 'signal') return Array.isArray(r.g) && r.g.length <= 6 && r.g.every(w => typeof w === 'string' && /^[a-z]{5}$/.test(w)) && typeof r.cur === 'string' && /^[a-z]{0,5}$/.test(r.cur);
  if (m[1] === 'cargo') return num(r.ms) && Number.isInteger(r.hints) && !!r.pos && Object.entries(r.pos).every(([t, p]) => /^\d+$/.test(t) && Array.isArray(p) && p.length === 2 && p.every(Number.isInteger));
  const ws = Crews[(m[3] - 1) % Crews.length].flatMap(c => c.w);
  return Array.isArray(r.g) && r.g.every(g => Array.isArray(g) && g.length === 4 && g.every(w => ws.includes(w))) && Array.isArray(r.ord) && [...r.ord].sort().join('|') === [...ws].sort().join('|');
};
const clean = o => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, r]) => sound(k, r)));
const read = k => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
let kept = true;                                    // false when this browser won't store anything
const local = () => {
  const other = clean(read(KEY)); for (const k in other) recs[k] = better(recs[k], other[k]); // another tab may have saved since
  Object.keys(recs).filter(isPractice).sort((a, b) => recs[b].t - recs[a].t).slice(12).forEach(x => delete recs[x]);
  try { localStorage.setItem(KEY, JSON.stringify(recs)); localStorage.setItem(KEY + '-prefs', JSON.stringify(prefs)); kept = true; } catch { kept = false; }
};
recs = clean(read(KEY)); prefs = { ...read(KEY + '-prefs') };
const numOf = k => k.split('-')[1], isPractice = k => numOf(k)[0] === 'p';
const month = k => { const d = dateOf(+numOf(k)); return 'm' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const better = (a, b) => !a ? b : !b ? a : !!a.done !== !!b.done ? (a.done ? a : b) : a.done ? (a.t <= b.t ? a : b) : a.g && b.g && a.g.length !== b.g.length ? (a.g.length > b.g.length ? a : b) : a.t >= b.t ? a : b;

let rows = null, syncState = 'local', queue = Promise.resolve();
const waiting = new Map(); let busy = 0;
function save(k, r, quiet) {                          // quiet: nothing was played, so don't outrank another device
  if (!quiet || !r.t) r.t = Date.now(); recs[k] = r;
  local();
  if (rows && !isPractice(k)) later(month(k), r.done ? 0 : 900);
}
function later(m, ms) { clearTimeout(waiting.get(m)); waiting.set(m, setTimeout(() => { waiting.delete(m); busy++; queue = queue.then(() => push(m)).finally(() => busy--).then(() => { if (!busy && !waiting.size) setSync('synced'); }).catch(() => { setSync('trouble'); if (!waiting.has(m)) later(m, 20000); }); }, ms)); }
const limit = (p, ms = 90000) => Promise.race([p, new Promise((_, no) => setTimeout(no, ms, new Error('slow')))]);
const unpack = s => { try { return s.exists ? clean(JSON.parse(s.data().j)) : {}; } catch { return {}; } };
async function push(m) {
  const doc = rows.doc(m), s = await limit(doc.get()); if (s.metadata?.fromCache) throw new Error('offline'); // writing over a cached copy would erase the other device
  const there = unpack(s), out = { ...there };
  for (const k in recs) if (!isPractice(k) && month(k) === m) out[k] = better(there[k], recs[k]);
  if (JSON.stringify(out) !== JSON.stringify(there)) await limit(doc.set({ j: JSON.stringify(out) }));
}
async function pull() {
  const snap = await limit(rows.get()), there = {}, fresh = [];
  snap.docs.forEach(d => Object.assign(there, unpack(d)));
  for (const k in there) { const b = better(recs[k], there[k]); if (b !== recs[k]) { recs[k] = b; fresh.push(k); } }
  local();
  const here = location.hash.slice(1); if (fresh.length && (!here.includes('-') || fresh.includes(here))) route();
  if (snap.metadata?.fromCache || snap.docs.some(d => d.metadata?.fromCache)) return setSync('trouble');
  if (!busy) setSync('synced');
  new Set(Object.keys(recs).filter(k => !isPractice(k) && JSON.stringify(recs[k]) !== JSON.stringify(there[k])).map(month)).forEach(m => later(m, 0));
}
function setSync(s) { syncState = s; const e = $('#sync'); if (e) e.textContent = syncText(); }
const syncText = () => syncState !== 'synced' && !kept ? 'This browser isn’t letting the page save, so progress here may be lost.' : SYNC[syncState];
const SYNC = { local: 'Progress is saved in this browser.', synced: 'Progress is saved to your account, so you can switch devices.', trouble: 'Couldn’t reach your account just now. Progress is safe in this browser.' };
let joining = false;
async function connect() {
  if (joining) return; joining = true;
  try {
    const [db, user] = await Promise.all([window.claude?.use('db'), window.claude?.use('user')]);
    const id = db && user && await user.id(); if (!id) return;
    rows = db.collection('data/users/' + id);
    await pull();
  } catch { setSync('trouble'); } finally { joining = false; }
}

/* ---------- today's puzzles ---------- */
const DAILY = 1400;                                 // later words are kept for practice, so practice never spoils a daily
const deckOfWords = Words.DECK;
const rating = w => SEA[Words.ANSWERS.findIndex(a => a.includes(w))];
const allowed = new Set([...Words.GUESSES, ...deckOfWords]);
const wordFor = n => n[0] === 'p' ? deckOfWords[DAILY + n.slice(1) % (deckOfWords.length - DAILY)] : deckOfWords[(n - 1) % DAILY];
const boardFor = n => Crews[(n - 1) % Crews.length];
let bank = null, loading = null;
const loadBank = () => loading ??= fetch('cargo-bank.json', { signal: AbortSignal.timeout(20000) }).then(r => r.json()).then(a => { bank = new Map(a.map(p => [p.id, p])); }).catch(() => { }).finally(() => loading = null);
loadBank();
const cargoSeed = (n, lv) => n[0] === 'p' ? n : 'day-' + (lv === 'rough' ? (n - 1) % 366 + 1 : n); // hard boards are slow to make, so after a year they come round again
const cargoFor = (n, lv) => bank?.get(lv + '/' + cargoSeed(n, lv)) || Cargo.make(cargoSeed(n, lv), lv);
/* an unfinished practice game comes back before a new one is dealt */
const practice = (g, lv = '') => Object.keys(recs).filter(k => isPractice(k) && k.startsWith(g + '-') && k.endsWith(lv) && !recs[k].done).sort((a, b) => recs[b].t - recs[a].t)[0] || g + '-' + roll(g === 'cargo' ? 100 : 9999) + (lv && '-' + lv);
const roll = m => 'p' + (1 + Math.floor(Math.random() * m));

/* ---------- routes ---------- */
let leave = null;
function go(h) { if (location.hash === '#' + h) route(); else location.hash = h; }
function route() {
  leave?.(); leave = null; $('#toast').className = '';
  today = Math.max(1, dayNo(new Date()));
  const h = location.hash.slice(1), [g, n, lv] = h.split('-'), nm = named(h);
  const good = nm && (nm[2] || +nm[3] <= today);
  document.title = ({ signal: 'Signal', crews: 'Crews', cargo: 'Cargo ' + (NAMES[lv] || '').toLowerCase(), earlier: 'Earlier days', stats: 'Stats' }[g] || 'Today') + ' · Slack Tide';
  if (g === 'signal' && good) signal(n, h);
  else if (g === 'crews' && good) crews(n, h);
  else if (g === 'cargo' && good && LEVELS.includes(lv)) cargo(n, lv, h);
  else if (h === 'earlier') earlier();
  else if (h === 'stats') stats();
  else home();
}
addEventListener('hashchange', () => { if ($('#help').open) $('#help').close(); route(); scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { [...waiting.keys()].forEach(m => later(m, 0)); return; }
  newDay();
  if (rows) pull().catch(() => setSync('trouble')); else connect();
});
const newDay = () => { if (dayNo(new Date()) !== today && !/-/.test(location.hash)) route(); };
setInterval(newDay, 20000);
$('#brand').onclick = () => { if (location.hash.length < 2) route(); };

const status = k => { const r = recs[k]; return !r || (r.g && !r.g.length && !r.cur) ? '' : r.done === 'won' ? 'done' : r.done ? 'lost' : 'on'; };
const word = { '': 'Play', on: 'Continue', done: 'Solved', lost: 'Missed' };
const playBtn = (k, label) => { const s = status(k); return `<a class="btn ${s === 'done' || s === 'lost' ? 'done' : 'solid'}" href="#${k}">${label ? label + (s ? ': ' + word[s].toLowerCase() : '') : word[s]}</a>`; };

/* ---------- home ---------- */
function home() {
  const row = (name, say, play, more) => `<section class="game"><div><h2>${name}</h2><p>${say}</p></div><div class="row">${play}<span class="more">${more}</span></div></section>`;
  main.innerHTML = `<div class="wrap"><h1>${nice(today)}</h1>
${row('Signal', 'Guess the five-letter word in six tries.', playBtn('signal-' + today), `<a href="#${practice('signal')}">Practice</a>`)}
${row('Cargo', 'Place the tiles so every area’s rule is met.', LEVELS.map(l => playBtn(`cargo-${today}-${l}`, NAMES[l])).join(''), 'Practice: ' + LEVELS.map(l => `<a href="#${practice('cargo', l)}">${NAMES[l]}</a>`).join(' '))}
${row('Crews', 'Sort sixteen words into four groups of four.', playBtn('crews-' + today), '<a href="#earlier">Earlier boards</a>')}
<p class="note" id="sync">${syncText()}</p></div>`;
}

/* ---------- pieces shared by the games ---------- */
const HELP = {
  signal: `<h2>Signal</h2><p>Find the hidden five-letter word. You have six tries, and each must be a real word.</p>
<div class="row"><span class="flag hit">A</span><span>Right letter, right place</span></div><div class="row"><span class="flag near">B</span><span>In the word, but somewhere else</span></div><div class="row"><span class="flag miss">C</span><span>Not in the word, or no more of it</span></div>
<p>Letters can repeat. In strict mode, letters you have placed must stay put, and letters you have found must be used again.</p>`,
  cargo: `<h2>Cargo</h2><p>Place every tile on the board. Each half covers one square, and each coloured area has a rule about the dots inside it.</p>
<ul><li><b>12</b>: the dots add up to 12</li><li><b>&lt; 5</b>: they add up to less than 5</li><li><b>&gt; 9</b>: they add up to more than 9</li><li><b>same</b>: every square has the same number</li><li><b>differ</b>: no two squares match</li><li>Areas with no label take anything</li></ul>
<p>Drag a tile into place, or tap it and then tap a square. Tap a chosen tile to turn it. A tile can sit across two areas.</p>`,
  crews: `<h2>Crews</h2><p>Find four groups of four words that share something. Pick four and submit them. Four wrong tries end the game.</p>
<p>Some words look right in two groups, but only one arrangement uses all sixteen. Darker groups are trickier.</p><div class="ramp"><i class="c0"></i><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>`
};
let beforeHelp = null;
function help(g) { beforeHelp?.(); $('#helpbody').innerHTML = HELP[g]; $('#help').showModal(); }
$('#helpclose').onclick = () => $('#help').close();
const title = (g, n, extra = '', tail = '', tool = '') => `<div class="bar"><div><h1>${cap(g)}</h1><p>${n[0] === 'p' ? 'Practice' : nice(+n, { weekday: 'short', month: 'short', day: 'numeric' })}${extra}${tail}</p></div><span style="flex:1"></span>${tool}<button class="icon" id="how" aria-label="How to play">?</button></div>`;
const firstTime = g => { if (!prefs['seen-' + g]) { prefs['seen-' + g] = 1; local(); help(g); } };
const finish = (k, r, how) => { today = Math.max(1, dayNo(new Date())); r.done = how; if (+numOf(k) === today) r.on = 1; save(k, r); };

let late = false;                                   // true for the one draw that ends a game
function ending(g, n, k, head, body, share, again) {
  const next = [`signal-${today}`, ...LEVELS.map(l => `cargo-${today}-${l}`), `crews-${today}`].find(x => x !== k && !recs[x]?.done);
  const label = x => { const [a, , l] = x.split('-'); return cap(a) + (l ? ', ' + NAMES[l].toLowerCase() : ''); };
  return `<div class="end${late ? ' late' : ''}"><strong tabindex="-1">${head}</strong><p>${body}</p><div class="row"><button class="btn solid" id="share">Copy result</button>${n[0] === 'p' ? `<a class="btn" href="#${again}">Another</a>` : next ? `<a class="btn" href="#${next}">Next: ${label(next)}</a>` : `<a class="btn" href="#stats">See stats</a>`}</div><textarea id="sharetext" hidden>${share}</textarea></div>`;
}
async function copy() {
  const t = $('#sharetext');
  try { await navigator.clipboard.writeText(t.value); toast('Copied'); }
  catch { t.hidden = false; t.readOnly = true; t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { } if (ok) t.hidden = true; toast(ok ? 'Copied' : 'Select and copy the text'); }
}

/* ---------- Signal ---------- */
function marks(guess, ans) {
  const out = Array(5).fill('miss'), left = {};
  [...ans].forEach((c, i) => { if (guess[i] === c) out[i] = 'hit'; else left[c] = (left[c] || 0) + 1; });
  [...guess].forEach((c, i) => { if (out[i] !== 'hit' && left[c]) { out[i] = 'near'; left[c]--; } });
  return out;
}
function strictFault(g, past, ans) {
  for (const p of past) {
    const m = marks(p, ans), need = {};
    for (let i = 0; i < 5; i++) { if (m[i] === 'hit' && g[i] !== p[i]) return `Letter ${i + 1} must be ${p[i].toUpperCase()}`; if (m[i] !== 'miss') need[p[i]] = (need[p[i]] || 0) + 1; }
    for (const c in need) if ([...g].filter(x => x === c).length < need[c]) return `Your guess must use ${need[c] > 1 ? ['two', 'three'][need[c] - 2] + ' ' + c.toUpperCase() + 's' : c.toUpperCase()}`;
  }
}
function signal(n, k) {
  const ans = wordFor(n), r = structuredClone(recs[k] || { g: [], cur: '', strict: !!prefs.strict });
  let flip = false, holding = 0, sent = 0;
  const slow = !matchMedia('(prefers-reduced-motion:reduce)').matches;
  function draw() {
    /* the last row turns over before the keys change colour or the result shows */
    clearTimeout(holding); holding = flip && slow ? setTimeout(() => { holding = 0; late = !!r.done; draw(); late = false; if (r.done === 'won') toast(['First try!', 'Two tries. Superb', 'Three tries. Lovely', 'Solved in four', 'Solved in five', 'Just made it'][r.g.length - 1]); }, 1400) : 0;
    const best = {}, rank = { miss: 1, near: 2, hit: 3 };
    (holding ? r.g.slice(0, -1) : r.g).forEach(g => marks(g, ans).forEach((m, i) => { if (rank[m] > (rank[best[g[i]]] || 0)) best[g[i]] = m; }));
    const lines = Array.from({ length: 6 }, (_, y) => {
      const w = r.g[y], m = w && marks(w, ans), t = w || (y === r.g.length && !r.done ? r.cur : '');
      return `<div class="${flip && y === r.g.length - 1 ? 'flip' : ''}" ${w ? `role="img" aria-label="${w}: ${m.map((x, i) => w[i] + ' ' + { hit: 'right place', near: 'elsewhere', miss: 'no' }[x]).join(', ')}"` : ''}>${[0, 1, 2, 3, 4].map(i => `<span class="flag ${m ? m[i] : t[i] ? 'on' : ''}" style="--i:${i}">${t[i] || ''}</span>`).join('')}</div>`;
    }).join('');
    const pic = r.g.map(g => marks(g, ans).map(m => ({ hit: '●', near: '◐', miss: '○' }[m])).join('')).join('\n');
    const end = r.done && !holding && ending('signal', n, k, r.done === 'won' ? `${ans.toUpperCase()}, in ${r.g.length}` : `It was ${ans.toUpperCase()}`, `Word difficulty: ${rating(ans).toLowerCase()}.`, `Slack Tide · Signal ${n[0] === 'p' ? 'practice' : n} · ${r.done === 'won' ? r.g.length : 'X'}/6${r.strict ? ' strict' : ''}\n${pic}`, 'signal-' + roll(9999));
    paint(`<div class="play sig">${title('signal', n, '', r.g.length ? (r.strict ? ', strict' : '') : '', end || r.g.length ? '' : `<label class="check"><input type="checkbox" id="strict" ${r.strict ? 'checked' : ''}>Strict</label>`)}<div class="hoist">${lines}</div>${end || `<div class="keys">${['qwertyuiop', 'asdfghjkl', '+zxcvbnm-'].map(l => `<div>${[...l].map(c => c === '+' ? '<button class="key wide" data-k="Enter">Enter</button>' : c === '-' ? '<button class="key wide" data-k="Backspace">Delete</button>' : `<button class="key ${best[c] || ''}" data-k="${c}" aria-label="${c}${best[c] ? ', ' + { hit: 'right place', near: 'elsewhere', miss: 'not in it' }[best[c]] : ''}">${c}</button>`).join('')}</div>`).join('')}</div>`}</div>`);
    flip = false;
    $('#how').onclick = () => help('signal');
    if (end) $('#share').onclick = copy;
    else if ($('#strict')) $('#strict').onchange = e => { r.strict = prefs.strict = e.target.checked; local(); if (recs[k]) save(k, r); };
  }
  const no = m => { toast(m); const l = $('.hoist').children[r.g.length]; l.classList.remove('shake'); l.offsetWidth; l.classList.add('shake'); };
  function press(c) {
    if (r.done) return;
    if (c === 'Enter') {
      if (!r.cur && Date.now() - sent < 800) return;
      if (r.cur.length < 5) return no('Not enough letters');
      if (!allowed.has(r.cur)) return no('Not in the word list');
      const f = r.strict && strictFault(r.cur, r.g, ans); if (f) return no(f);
      r.g.push(r.cur); const won = r.cur === ans; r.cur = ''; flip = true; sent = Date.now();
      if (won) finish(k, r, 'won'); else if (r.g.length === 6) finish(k, r, 'lost'); else save(k, r);
      const m = marks(r.g.at(-1), ans); say([...r.g.at(-1)].map((c, i) => c + ' ' + { hit: 'right place', near: 'elsewhere', miss: 'not in it' }[m[i]]).join(', ') + (r.done ? `. ${won ? 'Solved' : 'The word was ' + ans}.` : ''));
      return draw();
    }
    if (c === 'Backspace') r.cur = r.cur.slice(0, -1);
    else if (/^[a-z]$/i.test(c) && r.cur.length < 5) r.cur += c.toLowerCase();
    else return;
    [...$('.hoist').children[r.g.length].children].forEach((e, i) => { e.textContent = r.cur[i] || ''; e.classList.toggle('on', !!r.cur[i]); });
    if (r.cur || r.g.length || recs[k]) save(k, r);
  }
  const onKey = e => { if (e.ctrlKey || e.metaKey || e.altKey || $('#help').open || (e.key === 'Enter' && e.target.closest?.('button,a'))) return; press(e.key); };
  const onClick = e => { const b = e.target.closest('.key'); if (b) { press(b.dataset.k); if (e.detail) b.blur(); } };
  addEventListener('keydown', onKey); main.addEventListener('click', onClick);
  leave = () => { clearTimeout(holding); removeEventListener('keydown', onKey); main.removeEventListener('click', onClick); };
  draw(); firstTime('signal');
}

/* ---------- Cargo ---------- */
const DOTS = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 1, 2, 6, 7, 8]];
const face = ([a, b]) => `<i></i><svg viewBox="0 0 80 40" aria-hidden="true">${[a, b].map((v, h) => DOTS[v].map(p => `<circle cx="${h * 40 + 20 + (h ? -1 : 1) + (Math.floor(p / 3) - 1) * 8.4}" cy="${20 + (p % 3 - 1) * 8.4}" r="3.3"/>`).join('')).join('')}</svg>`;
const ruleText = r => ({ sum: r.n, under: '&lt; ' + r.n, over: '&gt; ' + r.n, same: 'same', diff: 'differ' }[r.t]);
const ruleSay = r => ({ sum: 'adds to ' + r.n, under: 'less than ' + r.n, over: 'more than ' + r.n, same: 'all the same', diff: 'all different', free: 'no rule' }[r.t]);

async function cargo(n, lv, k) {
  let gone = false; leave = () => gone = true;
  const wait = '<p class="wait">Loading</p>', baked = () => bank?.has(lv + '/' + cargoSeed(n, lv));
  if (!bank) { main.innerHTML = wait; await loadBank(); if (gone) return; }
  if (!baked()) {
    /* easy and medium boards can be made on the spot; hard ones take too long on a phone */
    if (lv === 'rough') { main.innerHTML = '<div class="wait"><p>Couldn’t load this board. Check your connection.</p><p><button class="btn" id="again" style="margin-top:12px">Try again</button></p></div>'; $('#again').onclick = route; return; }
    main.innerHTML = wait; await new Promise(f => setTimeout(f, 40)); if (gone) return;
  }
  const p = cargoFor(n, lv), { w, h, holds, tiles } = p, at = new Set(p.cells), where = {};
  holds.forEach((g, i) => g.cells.forEach(c => where[c] = i));
  const r = structuredClone(recs[k] || { pos: {}, ms: 0, hints: 0 });
  const rot = tiles.map(() => 0), undo = []; let sel = null, mark = Date.now(), drag = null, press = null, S = 48;
  const sig = tiles.join('') + p.cells.join(); if (r.sig !== sig) { r.pos = {}; r.sig = sig; } // a different board: start afresh
  const step = [1, w, -1, -w];
  const side = (c, q) => { const x = c % w, d = c + step[q]; return (q === 0 && x === w - 1) || (q === 2 && x === 0) || !at.has(d) ? null : d; };
  const turnOf = ([a, b]) => step.indexOf(b - a, w === 1 && Math.abs(b - a) === 1 ? 1 : 0);
  for (const t in r.pos) rot[t] = turnOf(r.pos[t]);
  const holder = () => { const m = {}; for (const t in r.pos) r.pos[t].forEach((c, i) => m[c] = [+t, i]); return m; };

  /* neighbouring holds get different tints */
  const tint = []; holds.forEach((g, i) => {
    if (g.rule.t === 'free') return tint[i] = 'var(--soft)';
    const near = new Set(g.cells.flatMap(c => [0, 1, 2, 3].map(q => side(c, q))).filter(d => d !== null).map(d => tint[where[d]]));
    const pick = [0, 1, 2, 3, 4].map(x => (x + i) % 5).find(x => !near.has(`var(--h${x})`)) ?? i % 5; tint[i] = `var(--h${pick})`;
  });

  const paused = () => document.hidden || $('#help').open;
  const time = () => r.ms + (r.done || paused() ? 0 : Date.now() - mark);
  const bank2 = () => { r.ms = time(); mark = Date.now(); };
  const boxHTML = (t, style, cls = '') => `<button class="box ${cls} ${sel === t ? 'sel' : ''}" data-t="${t}" style="${style};transform:rotate(${rot[t] * 90}deg)" aria-label="Tile ${tiles[t].join(' and ')}" aria-pressed="${sel === t}">${face(tiles[t])}</button>`;

  function draw() {
    const on = holder(), wide = Math.min(main.clientWidth - 44, 500), room = Math.min(main.clientWidth, 560) - 36;
    const TS = innerHeight < 700 && tiles.length > 10 ? 28 : 34, slotH = Math.max(40, TS * 1.3), rows = Math.ceil(tiles.length / Math.floor(room / (TS * 2 + 4)));
    S = Math.floor(Math.max(36, Math.min(58, wide / w, (innerHeight - (innerHeight < 700 ? 226 : 252) - rows * (slotH + 4)) / h)));
    const cells = p.cells.map(c => {
      const x = c % w, y = Math.floor(c / w), i = where[c], edge = q => { const d = side(c, q); return d === null || where[d] !== i; };
      const b = q => edge(q) ? '1.5px solid var(--dim)' : '0', e = [0, 1, 2, 3].map(q => side(c, q) === null);
      return `<button class="cell" data-c="${c}" style="left:${x * S}px;top:${y * S}px;--c:${tint[i]};border-right:${b(0)};border-bottom:${b(1)};border-left:${b(2)};border-top:${b(3)};border-radius:${e[2] && e[3] ? 6 : 0}px ${e[0] && e[3] ? 6 : 0}px ${e[0] && e[1] ? 6 : 0}px ${e[1] && e[2] ? 6 : 0}px" aria-label="Row ${y + 1}, column ${x + 1}, ${ruleSay(holds[i].rule)}${on[c] ? ', holds ' + tiles[on[c][0]][on[c][1]] : ', empty'}" ${on[c] ? 'tabindex="-1"' : ''}></button>`;
    }).join('');
    const rules = holds.map(g => {
      if (g.rule.t === 'free') return '';
      const c = Math.max(...g.cells), vs = g.cells.filter(x => on[x]).map(x => tiles[on[x][0]][on[x][1]]), full = vs.length === g.cells.length;
      return `<span aria-hidden="true" class="rule ${full ? Cargo.met(g.rule, vs) ? 'met' : 'bad' : ''}" style="left:${(c % w + 1) * S - 3}px;--c:${tint[where[c]]};top:${(Math.floor(c / w) + 1) * S + 9}px">${ruleText(g.rule)}</span>`;
    }).join('');
    const laid = Object.keys(r.pos).map(t => { const c = r.pos[t][0]; return boxHTML(+t, `left:${c % w * S}px;top:${Math.floor(c / w) * S}px`, where[c] !== where[r.pos[t][1]] ? 'split' : ''); }).join('');
    const tray = tiles.map((_, t) => `<div class="slot ${rot[t] % 2 ? 'v' : ''}">${r.pos[t] ? '' : boxHTML(t, '')}</div>`).join('');
    const end = r.done && ending('cargo', n, k, `Solved in ${clock(r.ms)}`, `${NAMES[lv]}, ${tiles.length} tiles${r.hints ? `, ${r.hints} ${r.hints === 1 ? 'hint' : 'hints'}` : ', no hints'}.`, `Slack Tide · Cargo ${n[0] === 'p' ? 'practice' : n} · ${NAMES[lv].toLowerCase()}\n${clock(r.ms)}${r.hints ? `, ${r.hints} hint${r.hints === 1 ? '' : 's'}` : ', no hints'}`, `cargo-${roll(100)}-${lv}`);
    paint(`<div class="play">${title('cargo', n, `, ${NAMES[lv].toLowerCase()}, <span id="clock">${clock(time())}</span>`)}<div id="deck" style="--s:${S}px;width:${w * S}px;height:${h * S}px">${cells}${laid}${rules}</div>${end || `<div class="tray" style="--s:${TS}px;min-height:${rows * (slotH + 4) + 12}px">${Object.keys(r.pos).length < tiles.length ? tray : '<p>All placed, but the outlined rules aren’t met.</p>'}</div><div class="row"><button class="btn" id="undo" ${undo.length ? '' : 'disabled'}>Undo</button><button class="btn" id="clear" ${Object.keys(r.pos).length ? '' : 'disabled'}>Clear</button><button class="btn" id="hint">Hint</button></div>`}</div>`);
    $('#how').onclick = () => help('cargo');
    if (end) { $('#share').onclick = copy; return; }
    $('#undo').onclick = () => { r.pos = undo.pop(); for (const t in r.pos) rot[t] = turnOf(r.pos[t]); sel = null; done(false); };
    $('#clear').onclick = () => { keep(); r.pos = {}; sel = null; done(false); };
    $('#hint').onclick = e => { const b = e.currentTarget; if (b.dataset.sure) return hint(); b.dataset.sure = 1; b.textContent = 'Place a tile?'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'Hint'; }, 3000); };
  }
  const keep = () => undo.push(structuredClone(r.pos));
  function done(check = true) {
    const on = holder();
    bank2();
    const was = r.done; if (check && Object.keys(r.pos).length === tiles.length && holds.every(g => Cargo.met(g.rule, g.cells.map(c => tiles[on[c][0]][on[c][1]])))) { sel = null; finish(k, r, 'won'); }
    else save(k, r);
    const f = document.activeElement?.id, t = document.activeElement?.dataset?.c; late = !was && !!r.done; draw(); late = false;
    (r.done ? $('#share') : f && $('#' + f) && !$('#' + f).disabled ? $('#' + f) : t ? $('.tray .box') || main.querySelector(`.cell[data-c="${t}"]`) : null)?.focus({ preventScroll: true });
    say(r.done ? 'Solved' : `${holds.filter(g => g.rule.t !== 'free' && g.cells.every(c => holder()[c]) && Cargo.met(g.rule, g.cells.map(c => tiles[holder()[c][0]][holder()[c][1]]))).length} of ${holds.filter(g => g.rule.t !== 'free').length} rules met`);
  }
  /* put half `half` of container t on square c, facing its current way; bump back anything underneath */
  function spot(t, c, half, q = rot[t]) { const d = side(c, half ? (q + 2) % 4 : q); return !at.has(c) || d === null ? null : half ? [d, c] : [c, d]; }
  function put(t, pair) { if (r.pos[t]?.join() === pair.join()) return draw(); keep(); const on = holder(); pair.forEach(c => { if (on[c] && on[c][0] !== t) delete r.pos[on[c][0]]; }); r.pos[t] = pair; rot[t] = turnOf(pair); done(); }
  function turn(t) {
    if (!r.pos[t]) { rot[t] = (rot[t] + 1) % 4; return draw(); }
    const on = holder(), [a, b] = r.pos[t];
    for (let i = 1; i < 4; i++) for (const [c, half] of [[a, 0], [b, 1]]) {
      const s = spot(t, c, half, (rot[t] + i) % 4);
      if (s && s.every(x => !on[x] || on[x][0] === t)) return put(t, s);
    }
    toast('No room to turn here');
  }
  function tapBox(t) { if (r.done) return; if (sel === t) turn(t); else { sel = t; draw(); } main.querySelector(`.box[data-t="${t}"]`)?.focus({ preventScroll: true }); }
  function tapCell(c) {
    if (r.done || sel === null) { if (!r.done) toast('Pick a tile first'); return; }
    const on = holder(), free = s => s && s.every(x => !on[x] || on[x][0] === sel);
    for (let i = 0; i < 4; i++) for (const half of [0, 1]) { const s = spot(sel, c, half, (rot[sel] + i) % 4); if (free(s)) return put(sel, s); }
    toast('No room there');
  }
  function hint() {
    /* judge by dots, not by which tile supplies them, and mend the emptiest spot first */
    const on = holder(), good = ([a, b, t]) => [a, b].filter((c, i) => on[c] && tiles[on[c][0]][on[c][1]] === tiles[t][i]).length;
    const [a, b, t] = p.answer.filter(z => good(z) < 2).sort((x, y) => good(x) - good(y))[0] || []; if (a === undefined) return;
    r.hints++; sel = null; put(t, [a, b]); if (!r.done) toast('One tile placed');
  }

  /* dragging */
  const target = e => {
    const b = $('#deck').getBoundingClientRect(), x = Math.floor((e.clientX - b.left) / S), y = Math.floor((e.clientY - drag.lift - b.top) / S);
    return x < 0 || y < 0 || x >= w || y >= h ? null : spot(drag.t, y * w + x, drag.half);
  };
  const down = e => {
    if (drag) return;
    press = e.target.closest('.cell')?.dataset.c ?? null;
    const b = e.target.closest('.box'); if (!b || r.done || e.button) return;
    const t = +b.dataset.t, q = b.getBoundingClientRect(), fx = (e.clientX - q.left) / q.width, fy = (e.clientY - q.top) / q.height;
    drag = { id: e.pointerId, t, b, x: e.clientX, y: e.clientY, half: +[fx > .5, fy > .5, fx < .5, fy < .5][rot[t]], lift: e.pointerType === 'touch' && !r.pos[t] ? S * .6 : 0, on: false }; // from the tray, a tile rides above the finger so it stays in view
    b.setPointerCapture(e.pointerId);
  };
  const move = e => {
    if (e.pointerId !== drag?.id) return;
    if (!drag.on) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
      drag.on = true; drag.b.classList.add('away');
      const g = drag.ghost = document.createElement('div'); g.className = 'box ghost'; g.style.setProperty('--s', S + 'px'); g.innerHTML = face(tiles[drag.t]); document.body.append(g);
    }
    const q = rot[drag.t], dx = [1, 0, -1, 0][q] * S * drag.half, dy = [0, 1, 0, -1][q] * S * drag.half;
    drag.ghost.style.cssText += `;left:${e.clientX - S / 2 - dx}px;top:${e.clientY - drag.lift - S / 2 - dy}px;transform:rotate(${q * 90}deg)`;
    const s = target(e); main.querySelectorAll('.cell').forEach(c => c.classList.toggle('aim', !!s && s.includes(+c.dataset.c)));
  };
  const up = e => {
    if (e.pointerId !== drag?.id) return; const d = drag; const s = d.on && e.type === 'pointerup' ? target(e) : null; drag = null; d.ghost?.remove();
    if (!d.on) { if (e.type === 'pointerup') tapBox(d.t); return; }
    sel = null;
    if (s) put(d.t, s);
    else if (r.pos[d.t] && e.type === 'pointerup') {
      const b = $('#deck').getBoundingClientRect(), off = e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom;
      if (off) { keep(); delete r.pos[d.t]; done(false); } else draw();
    } else draw();
  };
  const onKey = e => { const t = document.activeElement?.dataset?.t; if (!r.done && r.pos[t] && /^(Delete|Backspace)$/.test(e.key)) { e.preventDefault(); keep(); delete r.pos[t]; sel = null; done(false); $(`.box[data-t="${t}"]`).focus(); } };
  const click = e => { const b = e.target.closest('.box'), c = e.target.closest('.cell'); if (b && !e.detail) tapBox(+b.dataset.t); else if (c && (!e.detail || press === c.dataset.c)) tapCell(+c.dataset.c); };
  const vis = () => { if (r.done) return; if (document.hidden) { if (!$('#help').open) r.ms += Date.now() - mark; mark = Date.now(); if (recs[k] && recs[k].t === r.t) save(k, r, true); } else mark = Date.now(); };
  const resume = () => mark = Date.now(); beforeHelp = bank2;
  let wide = innerWidth; const size = () => { if (!drag && innerWidth !== wide) { wide = innerWidth; draw(); } };
  const ev = [[main, 'pointerdown', down], [main, 'pointermove', move], [main, 'pointerup', up], [main, 'pointercancel', up], [main, 'click', click], [main, 'keydown', onKey], [document, 'visibilitychange', vis], [$('#help'), 'close', resume], [window, 'resize', size]];
  ev.forEach(([o, t, f]) => o.addEventListener(t, f));
  const tick = setInterval(() => { const c = $('#clock'); if (c && !r.done) c.textContent = clock(time()); }, 1000);
  leave = () => { ev.forEach(([o, t, f]) => o.removeEventListener(t, f)); clearInterval(tick); beforeHelp = null; drag?.ghost?.remove(); if (!r.done && recs[k] && recs[k].t === r.t) { bank2(); recs[k] = { ...r, t: recs[k].t }; local(); } };
  draw(); firstTime('cargo');
}

/* ---------- Crews ---------- */
function crews(n, k) {
  const b = boardFor(+n), words = b.flatMap(c => c.w), who = w => b.findIndex(c => c.w.includes(w));
  const r = structuredClone(recs[k] || { g: [], ord: Cargo.rng('crews/' + n).shuffle(words) });
  let sel = [], sent = 0, busy = false, gone = false, fresh = 0;
  const solved = () => r.g.filter(g => g.every(w => who(w) === who(g[0]))).map(g => who(g[0]));
  const wrong = () => r.g.length - solved().length;
  function draw() {
    const got = solved(), rest = r.ord.filter(w => !got.includes(who(w)));
    const bars = [...got, ...(r.done === 'lost' ? [0, 1, 2, 3].filter(i => !got.includes(i)) : [])].map((i, x, all) => `<div class="crew c${i}${fresh && x === got.length - 1 ? ' pop' : late && r.done === 'lost' && x >= got.length ? ' pop' : ''}" style="--i:${late && r.done === 'lost' ? x - got.length : 0}"><b>${b[i].t}</b><span>${b[i].w.join(', ')}</span></div>`).join('');
    const pic = r.g.map(g => g.map(w => '○◔◑●'[who(w)]).join('')).join('\n');
    const m = wrong(), end = r.done && ending('crews', n, k, r.done === 'won' ? ['Solved with no mistakes', 'Solved with one mistake', 'Solved with two mistakes', 'Solved on the last try'][m] : 'Out of tries', r.done === 'won' ? 'A new board comes at midnight.' : 'The full answer is above. A new board comes at midnight.', `Slack Tide · Crews ${n}\n${pic}`);
    paint(`<div class="play">${title('crews', n)}<div class="pool">${bars}${r.done ? '' : rest.map(w => `<button class="name ${Math.max(...w.split(' ').map(x => x.length)) > 8 ? 'long' : ''} ${sel.includes(w) ? 'on' : ''}" aria-pressed="${sel.includes(w)}" data-w="${w}">${w}</button>`).join('')}</div>${end || `<div class="lives" role="img" aria-label="${4 - m} tries left">Tries left ${[0, 1, 2, 3].map(i => `<i class="${i < 4 - m ? '' : 'gone'}"></i>`).join('')}</div><div class="row"><button class="btn" id="mix">Shuffle</button><button class="btn" id="none" ${sel.length ? '' : 'disabled'}>Clear</button><button class="btn solid" id="send" ${sel.length === 4 ? '' : 'disabled'}>Submit</button></div>`}</div>`);
    $('#how').onclick = () => help('crews');
    if (end) { $('#share').onclick = copy; return; }
    $('#mix').onclick = () => { if (busy) return; for (let i = 15; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r.ord[i], r.ord[j]] = [r.ord[j], r.ord[i]]; } if (recs[k]) save(k, r, true); draw(); };
    $('#none').onclick = () => { if (busy) return; sel = []; draw(); };
    $('#send').onclick = send;
  }
  function send() {
    if (busy) return; const id = a => [...a].sort().join(); if (r.g.some(g => id(g) === id(sel))) { if (Date.now() - sent > 1500) toast('You already tried that four'); return; }
    sent = Date.now();
    r.g.push([...sel]);
    const c = [0, 1, 2, 3].map(i => sel.filter(w => who(w) === i).length), top = Math.max(...c);
    const picked = [...sel];
    if (top === 4) sel = [];
    if (solved().length === 4) finish(k, r, 'won'); else if (wrong() === 4) finish(k, r, 'lost'); else save(k, r);
    const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
    busy = true;
    if (!calm) picked.forEach((w, i) => { const e = $(`[data-w="${w}"]`); e.style.setProperty('--i', i); e.classList.add('hop'); });
    setTimeout(() => {
      if (gone) return; busy = false;
      if (top !== 4) { toast(top === 3 ? 'One away' : 'Not a group', r.done ? 1100 : 1700); [...document.querySelectorAll('.lives i')].forEach((e, i) => e.classList.toggle('gone', i >= 4 - wrong())); if (!calm) picked.forEach(w => { const e = $(`[data-w="${w}"]`); e.classList.remove('hop'); e.classList.add('shake'); }); }
      const show = () => { if (gone) return; late = !!r.done; fresh = top === 4 ? 1 : 0; draw(); late = false; fresh = 0; if (top === 4) say(`${b[who(picked[0])].t}: ${picked.join(', ')}`); if (r.done) say(r.done === 'won' ? 'Solved' : 'Out of tries. ' + b.map(c => c.t + ': ' + c.w.join(', ')).join('. ')); };
      if (r.done === 'lost' && !calm) setTimeout(show, 1200); else { show(); }
      if (top !== 4 && !r.done && !calm) picked.forEach(w => $(`[data-w="${w}"]`).classList.add('shake'));
    }, calm ? 0 : 620);
  }
  const click = e => {
    const x = e.target.closest('.name'); if (!x || busy) return; const w = x.dataset.w;
    if (sel.includes(w)) sel = sel.filter(y => y !== w); else if (sel.length < 4) sel.push(w); else return toast('Four at a time');
    x.classList.toggle('on', sel.includes(w)); x.setAttribute('aria-pressed', sel.includes(w)); $('#none').disabled = !sel.length; $('#send').disabled = sel.length !== 4;
  };
  main.addEventListener('click', click); leave = () => { gone = true; main.removeEventListener('click', click); };
  draw(); firstTime('crews');
}

/* ---------- earlier days ---------- */
let shown = 14;
function earlier() {
  const list = Array.from({ length: Math.min(shown, today) }, (_, i) => today - i);
  main.innerHTML = `<div class="wrap"><h1 style="margin-bottom:16px">Earlier days</h1>${list.map(n => `<div class="day"><b>${nice(n)}</b><div class="row">${playBtn('signal-' + n, 'Signal')}${LEVELS.map(l => playBtn(`cargo-${n}-${l}`, 'Cargo ' + NAMES[l].toLowerCase())).join('')}${playBtn('crews-' + n, 'Crews')}</div></div>`).join('')}${today > shown ? '<button class="btn" id="more">Show more</button>' : ''}</div>`;
  if ($('#more')) $('#more').onclick = () => { shown += 30; earlier(); };
}

/* ---------- stats ---------- */
function stats() {
  const of = g => Object.keys(recs).filter(k => k.startsWith(g + '-') && !isPractice(k) && recs[k].done).map(k => ({ n: +numOf(k), lv: k.split('-')[2], ...recs[k] }));
  /* a streak is days in a row solved on the day itself */
  const streak = a => { const d = [...new Set(a.filter(r => r.done === 'won' && r.on).map(r => r.n))].sort((x, y) => x - y); let best = 0, run = 0, last = -9; for (const n of d) { run = n === last + 1 ? run + 1 : 1; last = n; best = Math.max(best, run); } return [last >= today - 1 && !a.some(r => r.n === today && r.done === 'lost') ? run : 0, best]; };
  const nums = a => { const w = a.filter(r => r.done === 'won').length, [c, m] = streak(a); return `<div class="nums"><div><b>${a.length}</b>played</div><div><b>${a.length ? Math.round(100 * w / a.length) : 0}%</b>solved</div><div><b>${c}</b>day streak</div><div><b>${m}</b>best streak</div></div>`; };
  const dist = rows => { const top = Math.max(1, ...rows.map(r => r[1])); return `<div class="dist">${rows.map(([l, v]) => `<b>${l}</b><div><span class="${v ? '' : 'zero'}" style="width:${v / top * 100}%">${v}</span></div>`).join('')}</div>`; };
  const s = of('signal'), c = of('cargo'), w = of('crews'), miss = r => r.g.filter(g => !boardFor(r.n).some(b => g.every(x => b.w.includes(x)))).length;
  main.innerHTML = `<div class="wrap"><h1 style="margin-bottom:16px">Stats</h1><div class="games">
<section class="stat"><h2>Signal</h2>${nums(s)}<p class="note" style="margin-bottom:8px">Solved in this many tries</p>${dist([1, 2, 3, 4, 5, 6].map(i => [i, s.filter(r => r.done === 'won' && r.g.length === i).length]))}</section>
<section class="stat"><h2>Cargo</h2>${nums(c)}<p class="note" style="margin-bottom:8px">Times without hints</p>${LEVELS.map(l => { const t = c.filter(r => r.lv === l && !r.hints).map(r => r.ms); return `<div class="day"><b>${NAMES[l]}</b><span>${t.length ? `best ${clock(Math.min(...t))}, average ${clock(t.reduce((a, b) => a + b) / t.length)}` : 'none yet'}</span></div>`; }).join('')}</section>
<section class="stat"><h2>Crews</h2>${nums(w)}<p class="note" style="margin-bottom:8px">Solved with this many mistakes</p>${dist([0, 1, 2, 3].map(i => [i, w.filter(r => r.done === 'won' && miss(r) === i).length]))}</section>
</div><p class="note" id="sync">${syncText()}</p></div>`;
}

/* ---------- start ---------- */
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ recs, prefs }));
const start = d => { if (d?.recs) { const old = clean(d.recs); for (const k in old) recs[k] = better(recs[k], old[k]); prefs = { ...d.prefs, ...prefs }; } try { route(); } catch { home(); } connect(); };
if (hot?.ready) hot.ready(start); else start(hot?.data);
}
