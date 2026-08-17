import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Anthropic from "@anthropic-ai/sdk";

/* ============================================================
   SIDELINE — Fantasy Command Center
   Live Sleeper data. Two value layers:
     · weekly value    -> lineup + matchup decisions (real box score once
                           a week is played, projections before that)
     · season value     -> trade, waiver, and roster value
   Plus an AI scout that searches the live web for what changed.
   ============================================================ */

const SLEEPER = "https://api.sleeper.app/v1";
const PROJ = "https://api.sleeper.app/projections/nfl";
// Personal build — defaults straight into your account, no setup screen.
// Change these two lines (or use "Switch user") if you ever want a different account/league.
const DEFAULT_USERNAME = "mattvildibill";
const DEFAULT_LEAGUE = "1389873036362022912"; // SD Fantasy Group
const POS_ORDER = ["QB", "RB", "WR", "TE", "K", "DEF"];
const FLEX_ELIGIBLE = {
  FLEX: ["RB", "WR", "TE"], WRRB_FLEX: ["RB", "WR"], REC_FLEX: ["WR", "TE"],
  SUPER_FLEX: ["QB", "RB", "WR", "TE"], IDP_FLEX: [],
};

// De-duplicated fetch: the byes map and the active week's projections legitimately
// request the same URL close together, so cache in-flight/resolved promises per URL
// for this page session. Cuts redundant network calls and avoids a benign but noisy
// browser-level duplicate-request warning when the two happen to overlap.
const _jgetCache = new Map();
const jget = (url) => {
  if (_jgetCache.has(url)) return _jgetCache.get(url);
  const p = fetch(url).then((r) => {
    if (!r.ok) throw new Error(`Sleeper returned ${r.status}`);
    return r.json();
  }).catch((e) => { _jgetCache.delete(url); throw e; });
  _jgetCache.set(url, p);
  return p;
};

const store = {
  async get(k) { try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : null; } catch { return null; } },
  async set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota full is fine */ } },
};

const projField = (s) => { const r = s?.rec ?? 0; return r >= 0.9 ? "pts_ppr" : r >= 0.4 ? "pts_half_ppr" : "pts_std"; };

/* ---------- optimal lineup solver ---------- */
function buildLineup(ids, slots, pmap, val) {
  const pool = [];
  for (const id of ids) { const p = pmap[id]; if (p) pool.push({ id, pos: p.pos, pts: val[id] ?? 0 }); }
  const used = new Set();
  const out = new Array(slots.length).fill(null);
  const idx = slots.map((s, i) => i).sort((a, b) => (FLEX_ELIGIBLE[slots[a]] ? 1 : 0) - (FLEX_ELIGIBLE[slots[b]] ? 1 : 0));
  for (const i of idx) {
    const elig = FLEX_ELIGIBLE[slots[i]] || [slots[i]];
    let best = null;
    for (const p of pool) {
      if (used.has(p.id) || !elig.includes(p.pos)) continue;
      if (!best || p.pts > best.pts) best = p;
    }
    if (best) { used.add(best.id); out[i] = best; }
  }
  let total = 0; for (const p of out) if (p) total += p.pts;
  return { slotPlayers: out, total };
}
const lineupTotal = (ids, slots, pmap, val) => buildLineup(ids, slots, pmap, val).total;

/* all unique 2-item combinations of an array, order-independent */
function combos2(arr) {
  const out = [];
  for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) out.push([arr[i], arr[j]]);
  return out;
}

/* ============================================================ */
export default function App() {
  const [phase, setPhase] = useState("boot");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  const [username, setUsername] = useState("");
  const [user, setUser] = useState(null);
  const [leagues, setLeagues] = useState([]);
  const [leagueId, setLeagueId] = useState(null);

  const [pmap, setPmap] = useState(null);
  const [nfl, setNfl] = useState(null);
  const [bundle, setBundle] = useState(null);       // { league, rosters, users, field }
  const [season, setSeason] = useState({});          // playerId -> season pts (rest-of-season value)
  const [adp, setAdp] = useState({});
  const [trend, setTrend] = useState({ add: {}, drop: {} });
  const [byes, setByes] = useState({});               // NFL team -> bye week

  const [activeWeek, setActiveWeek] = useState(null);          // week currently being viewed
  const [weekData, setWeekData] = useState(null);               // { week, played, vals, matchByRoster }
  const [weekBusy, setWeekBusy] = useState(false);
  const weekCache = useRef({});                                 // `${leagueId}:${wk}` -> weekData, this session only

  const [schedule, setSchedule] = useState(null);                // per-week schedule for the Schedule tab
  const scheduleKeyRef = useRef(null);

  const [view, setView] = useState("team");

  const currentWeek = useMemo(() => !nfl ? 1 : (nfl.season_type === "regular" ? (nfl.display_week || nfl.week || 1) : 1), [nfl]);
  const lastRegWeek = useMemo(() => Math.max(1, (bundle?.league?.settings?.playoff_week_start || 15) - 1), [bundle]);

  useEffect(() => {
    (async () => {
      const saved = await store.get("sideline:user");
      const uname = saved?.username || DEFAULT_USERNAME;
      const lid = saved?.leagueId || DEFAULT_LEAGUE;
      setUsername(uname);
      loadUser(uname, lid);
    })();
    // eslint-disable-next-line
  }, []);

  /* ---------- player database (cached ~3 days) ---------- */
  const ensurePlayers = useCallback(async () => {
    const c = await store.get("sideline:players");
    if (c?.v === 4 && Date.now() - c.t < 2.6e8) { setPmap(c.d); return c.d; }
    setNote("Downloading the NFL player database — one time only");
    const raw = await jget(`${SLEEPER}/players/nfl`);
    const slim = {};
    for (const [id, p] of Object.entries(raw)) {
      if (!POS_ORDER.includes(p.position)) continue;
      slim[id] = {
        name: p.position === "DEF" ? `${p.first_name ?? id} D/ST` : `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
        pos: p.position, team: p.team || null, inj: p.injury_status || null, age: p.age ?? null,
      };
    }
    await store.set("sideline:players", { v: 4, t: Date.now(), d: slim });
    setNote(""); setPmap(slim); return slim;
  }, []);

  /* ---------- season-long projections + ADP (once per year/scoring, independent of week) ---------- */
  const loadSeason = useCallback(async (yr, field) => {
    const key = `sideline:season3:${yr}:${field}`;
    const c = await store.get(key);
    if (c && Date.now() - c.t < 2.16e7) { setSeason(c.s); setAdp(c.a); return; }
    setNote("Pulling season-long projections");
    const s = {}, a = {};
    await Promise.all(POS_ORDER.map((pos) =>
      jget(`${PROJ}/${yr}?season_type=regular&position[]=${pos}&order_by=${field}`)
        .then((rows) => { for (const r of rows) {
          const st = r?.stats || {}; const v = st[field];
          if (typeof v === "number") s[String(r.player_id)] = Math.round(v * 10) / 10;
          const ad = st.adp_ppr ?? st.adp_std ?? st.adp_half_ppr;
          if (typeof ad === "number" && ad < 900) a[String(r.player_id)] = ad;
        } })
        .catch(() => {})
    ));
    await store.set(key, { t: Date.now(), s, a });
    setNote(""); setSeason(s); setAdp(a);
  }, []);

  /* ---------- bye schedule: one QB-only fetch per week reveals which teams are off ----------
     On a bye Sleeper returns the player row with null points and a null opponent, so a team
     whose every QB has a null opponent that week is on bye. 18 small calls, cached for days. */
  const loadByes = useCallback(async (yr) => {
    const key = `sideline:byes:${yr}`;
    const c = await store.get(key);
    if (c && Date.now() - c.t < 2.6e8 && Object.keys(c.d || {}).length >= 30) { setByes(c.d); return c.d; }
    setNote("Mapping the bye-week schedule");
    const map = {};
    const weeks = Array.from({ length: 18 }, (_, i) => i + 1);
    for (let i = 0; i < weeks.length; i += 6) {
      await Promise.all(weeks.slice(i, i + 6).map(async (wk) => {
        try {
          const rows = await jget(`${PROJ}/${yr}/${wk}?season_type=regular&position[]=QB&order_by=pts_half_ppr`);
          const byTeam = {};
          for (const r of rows) { const t = r?.player?.team; if (t) (byTeam[t] ||= []).push(r.opponent); }
          for (const [t, ops] of Object.entries(byTeam)) if (ops.length && ops.every((o) => o == null)) map[t] = wk;
        } catch { /* one missing week just means one unmapped bye */ }
      }));
    }
    await store.set(key, { t: Date.now(), d: map });
    setNote(""); setByes(map); return map;
  }, []);

  /* ---------- weekly projections for one specific week (cached) ---------- */
  const loadWeekProj = useCallback(async (yr, wk, field) => {
    const key = `sideline:weekproj2:${yr}:${wk}:${field}`;
    const c = await store.get(key);
    if (c && Date.now() - c.t < 2.16e7) return c.w;
    const w = {};
    await Promise.all(POS_ORDER.map((pos) =>
      jget(`${PROJ}/${yr}/${wk}?season_type=regular&position[]=${pos}&order_by=${field}`)
        .then((rows) => { for (const r of rows) { const v = r?.stats?.[field]; if (typeof v === "number") w[String(r.player_id)] = Math.round(v * 10) / 10; } })
        .catch(() => {})
    ));
    await store.set(key, { t: Date.now(), w });
    return w;
  }, []);

  /* ---------- load one week's data: real box score if played, else projections ---------- */
  const loadWeek = useCallback(async (lid, wk, field, seasonType, yr) => {
    const cacheKey = `${lid}:${wk}`;
    if (weekCache.current[cacheKey]) { setWeekData(weekCache.current[cacheKey]); return; }
    setWeekBusy(true);
    try {
      const matchups = await jget(`${SLEEPER}/league/${lid}/matchups/${wk}`).catch(() => []);
      const played = seasonType === "regular" && matchups.some((m) => (m.points || 0) > 0);
      let vals = {};
      if (played) { for (const m of matchups) Object.assign(vals, m.players_points || {}); }
      else { vals = await loadWeekProj(yr, wk, field); }
      const matchByRoster = Object.fromEntries(matchups.map((m) => [m.roster_id, m]));
      const data = { week: wk, played, vals, matchByRoster };
      weekCache.current[cacheKey] = data;
      setWeekData(data);
    } finally { setWeekBusy(false); }
  }, [loadWeekProj]);

  async function loadUser(name, prefer) {
    setPhase("loading"); setErr("");
    try {
      const u = await jget(`${SLEEPER}/user/${encodeURIComponent(name.trim())}`);
      if (!u) throw new Error(`No Sleeper account named "${name.trim()}". Use your Sleeper username, not your email address.`);
      setUser(u);
      const st = await jget(`${SLEEPER}/state/nfl`); setNfl(st);
      let lgs = await jget(`${SLEEPER}/user/${u.user_id}/leagues/nfl/${st.league_season}`);
      if (!lgs.length) lgs = await jget(`${SLEEPER}/user/${u.user_id}/leagues/nfl/${st.previous_season}`);
      if (!lgs.length) throw new Error("That account isn't in any NFL leagues yet.");
      setLeagues(lgs);
      const pick = lgs.find((l) => l.league_id === prefer)?.league_id || lgs[0].league_id;
      setLeagueId(pick);
      await store.set("sideline:user", { username: u.username, leagueId: pick });
      await ensurePlayers();
    } catch (e) { setErr(e.message); setPhase("setup"); }
  }

  /* ---------- league bundle: rosters, users, trending, season values ---------- */
  useEffect(() => {
    if (!leagueId || !pmap || !nfl) return;
    let alive = true;
    (async () => {
      setPhase("loading"); setErr("");
      try {
        const lg = leagues.find((l) => l.league_id === leagueId);
        const field = projField(lg?.scoring_settings);
        const [rosters, users] = await Promise.all([
          jget(`${SLEEPER}/league/${leagueId}/rosters`),
          jget(`${SLEEPER}/league/${leagueId}/users`),
        ]);
        await loadSeason(nfl.league_season, field);
        await loadByes(nfl.league_season);
        const [ta, td] = await Promise.all([
          jget(`${SLEEPER}/players/nfl/trending/add?lookback_hours=48&limit=75`).catch(() => []),
          jget(`${SLEEPER}/players/nfl/trending/drop?lookback_hours=48&limit=50`).catch(() => []),
        ]);
        if (!alive) return;
        setTrend({
          add: Object.fromEntries(ta.map((x) => [String(x.player_id), x.count])),
          drop: Object.fromEntries(td.map((x) => [String(x.player_id), x.count])),
        });
        setBundle({ league: lg, rosters, users, field });
        weekCache.current = {};
        scheduleKeyRef.current = null;
        setSchedule(null);
        setWeekData(null); // avoid a flash of mismatched-league data before the new week loads
        setActiveWeek(nfl.season_type === "regular" ? (nfl.display_week || nfl.week || 1) : 1);
        setPhase("ready");
        await store.set("sideline:user", { username: user?.username, leagueId });
      } catch (e) { if (alive) { setErr(e.message); setPhase("error"); } }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line
  }, [leagueId, pmap, nfl]);

  /* ---------- load the active week's data whenever it changes ---------- */
  useEffect(() => {
    if (!leagueId || !bundle || activeWeek == null || !nfl) return;
    loadWeek(leagueId, activeWeek, bundle.field, nfl.season_type, nfl.league_season);
  }, [leagueId, bundle, activeWeek, nfl, loadWeek]);

  /* ---------- full-season schedule, lazy-loaded once when the Schedule tab is opened ---------- */
  useEffect(() => {
    if ((view !== "schedule" && view !== "playoffs") || !bundle || !leagueId) return;
    if (scheduleKeyRef.current === leagueId) return;
    scheduleKeyRef.current = leagueId;
    (async () => {
      const weeks = Array.from({ length: lastRegWeek }, (_, i) => i + 1);
      const results = await Promise.all(weeks.map((wk) => jget(`${SLEEPER}/league/${leagueId}/matchups/${wk}`).catch(() => [])));
      setSchedule(weeks.map((wk, i) => ({ week: wk, matchups: results[i] })));
    })();
  }, [view, bundle, leagueId, lastRegWeek]);

  /* ---------- model: everything derived for the active week + season ---------- */
  const model = useMemo(() => {
    if (!bundle || !pmap || !user || !weekData || !Object.keys(season).length) return null;
    const { league, rosters, users } = bundle;
    const slots = (league.roster_positions || []).filter((s) => !["BN", "IR", "TAXI"].includes(s));
    const byId = Object.fromEntries(users.map((u) => [u.user_id, u]));
    const wv = weekData.vals;
    const wk = weekData.week;

    // Fantasy value stops at the championship, not at the NFL's week 18.
    const playoffStart = league.settings?.playoff_week_start || 15;
    const fantasyEnd = Math.min(18, playoffStart + 2);
    const GAMES_IN_SEASON = 17; // 18 weeks minus each team's one bye

    /* Rest-of-season value. Season projections are a full-year figure, so using them
       raw would keep crediting players for weeks already played. Scale each player by
       how many fantasy-relevant games they have LEFT, skipping their bye. In week 1
       this is nearly the full projection; by week 10 it has correctly decayed. */
    const byeWeekOf = (id) => byes[pmap[id]?.team] || null;
    const gamesLeft = (id) => {
      const bw = byeWeekOf(id);
      let n = 0;
      for (let w = wk; w <= fantasyEnd; w++) if (w !== bw) n++;
      return n;
    };
    const ros = {};
    for (const [id, v] of Object.entries(season)) {
      if (!pmap[id]) continue;
      ros[id] = Math.round((v * (gamesLeft(id) / GAMES_IN_SEASON)) * 10) / 10;
    }
    const weeksLeftCount = Math.max(1, fantasyEnd - wk + 1);

    const teams = rosters.map((r) => {
      const u = byId[r.owner_id];
      const ids = r.players || [];
      const byPos = {};
      for (const id of ids) { const p = pmap[id]; if (!p) continue; (byPos[p.pos] ||= []).push({ id, ...p, s: ros[id] ?? 0, w: wv[id] ?? 0, bye: byeWeekOf(id) }); }
      for (const k in byPos) byPos[k].sort((a, b) => b.s - a.s);
      const wm = weekData.matchByRoster[r.roster_id];
      const weekStarters = (wm?.starters?.length ? wm.starters : r.starters) || [];
      const st = r.settings || {};
      return {
        rosterId: r.roster_id, ownerId: r.owner_id,
        name: u?.metadata?.team_name || u?.display_name || `Roster ${r.roster_id}`,
        handle: u?.display_name || "—", isMe: r.owner_id === user.user_id,
        players: ids, weekStarters, settings: st,
        pointsFor: (st.fpts ?? 0) + ((st.fpts_decimal ?? 0) / 100),
        rosLine: buildLineup(ids, slots, pmap, ros),
        weekLine: buildLineup(ids, slots, pmap, wv),
        weekPoints: (weekData.played && typeof wm?.points === "number") ? wm.points : null,
        byPos,
      };
    });

    const me = teams.find((t) => t.isMe) || teams[0];
    const rostered = new Set(rosters.flatMap((r) => r.players || []));

    // starter requirement per position (flex spread across RB/WR/TE)
    const need = { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DEF: 1 };
    for (const s of slots) if (FLEX_ELIGIBLE[s]?.length) { need.RB += 0.34; need.WR += 0.34; need.TE += 0.32; }

    const posStrength = {};
    for (const pos of POS_ORDER) {
      const n = Math.max(1, Math.round(need[pos] || 1));
      const vals = teams.map((t) => (t.byPos[pos] || []).slice(0, n).reduce((a, b) => a + b.s, 0));
      const sorted = [...vals].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] || 0;
      const spread = (sorted[sorted.length - 1] - sorted[0]) || 1;
      const desc = [...vals].sort((a, b) => b - a);
      posStrength[pos] = teams.map((t, i) => ({
        rosterId: t.rosterId, val: vals[i], delta: vals[i] - median,
        pct: Math.max(-1, Math.min(1, (vals[i] - median) / (spread / 2))), rank: desc.indexOf(vals[i]) + 1,
      }));
    }
    const myStrength = Object.fromEntries(POS_ORDER.map((p) => [p, posStrength[p].find((x) => x.rosterId === me.rosterId)]));

    // floor = weakest player I'd actually start at each position (season pts)
    const floors = {};
    for (const pos of POS_ORDER) {
      const n = Math.max(1, Math.round(need[pos] || 1));
      const mine = (me.byPos[pos] || []).slice(0, n);
      floors[pos] = mine.length ? mine[mine.length - 1].s : 0;
    }

    // spread of startable players at each position — used to compare gaps across positions
    const posSigma = {};
    for (const pos of POS_ORDER) {
      const n = Math.max(1, Math.round(need[pos] || 1)) * teams.length;
      const all = [];
      for (const [id, v] of Object.entries(ros)) { if (pmap[id]?.pos === pos) all.push(v); }
      all.sort((a, b) => b - a);
      const top = all.slice(0, n);
      const mean = top.reduce((a, b) => a + b, 0) / (top.length || 1);
      const varc = top.reduce((a, b) => a + (b - mean) ** 2, 0) / (top.length || 1);
      posSigma[pos] = Math.max(1, Math.sqrt(varc));
    }

    const myMatch = weekData.matchByRoster[me.rosterId] || null;
    const oppMatch = myMatch ? Object.values(weekData.matchByRoster).find((m) => m.matchup_id === myMatch.matchup_id && m.roster_id !== me.rosterId) : null;
    const oppTeam = oppMatch ? teams.find((t) => t.rosterId === oppMatch.roster_id) : null;

    // best-effort: Sleeper's documented default (0) is rolling waiver priority, not FAAB.
    // We only claim FAAB when the league is explicitly configured that way (type 2);
    // anything uncertain falls back to priority display so we never invent a budget that isn't real.
    const usesFAAB = league.settings?.waiver_type === 2;

    return {
      league, slots, teams, me, rostered, posStrength, myStrength, floors, posSigma,
      myMatch, oppMatch, oppTeam, usesFAAB, ros, byes, byeWeekOf,
      fantasyEnd, weeksLeftCount, playoffStart, playoffTeams: league.settings?.playoff_teams || 6,
      activeWeek: weekData.week, playedWeek: weekData.played,
    };
  }, [bundle, pmap, user, season, weekData, byes]);

  /* ---------- waivers: season lift + value over my starter ---------- */
  const waivers = useMemo(() => {
    if (!model) return [];
    const { me, slots, rostered, floors, posSigma, ros, byeWeekOf } = model;
    const base = me.rosLine.total;
    const out = [];
    for (const [id, s] of Object.entries(ros)) {
      if (rostered.has(id)) continue;
      const p = pmap[id]; if (!p || !p.team || s < 12) continue;
      const lift = Math.round((lineupTotal([...me.players, id], slots, pmap, ros) - base) * 10) / 10;
      const vorp = Math.round((s - (floors[p.pos] ?? 0)) * 10) / 10;
      out.push({ id, ...p, s, lift, vorp, z: vorp / (posSigma[p.pos] || 1), buzz: trend.add[id] || 0, adp: adp[id], bye: byeWeekOf(id) });
    }
    out.sort((a, b) => (b.lift - a.lift) || (b.buzz - a.buzz) || (b.s - a.s));
    return out;
  }, [model, pmap, trend, adp]);

  /* ---------- trades: multi-player packages, season currency, mutual + balanced ---------- */
  const trades = useMemo(() => {
    if (!model || !pmap) return [];
    const { me, teams, slots, ros, byeWeekOf } = model;
    const myBase = me.rosLine.total;

    const tradePool = (ids) => ids
      .filter((id) => pmap[id] && (ros[id] ?? 0) > 20)
      .sort((a, b) => (ros[b] ?? 0) - (ros[a] ?? 0))
      .slice(0, 8); // top 8 keeps combinations fast while covering every real trade chip

    const rosterCap = (model.league.roster_positions || []).length;
    const mineTop = tradePool(me.players);
    const mineSets = [...mineTop.map((id) => [id]), ...combos2(mineTop)];

    const out = [];
    for (const t of teams) {
      if (t.isMe) continue;
      const theirBase = t.rosLine.total;
      const theirTop = tradePool(t.players);
      const theirSets = [...theirTop.map((id) => [id]), ...combos2(theirTop)];
      const teamRes = [];

      for (const give of mineSets) {
        const sumGive = give.reduce((a, id) => a + (ros[id] ?? 0), 0);
        const giveSet = new Set(give);
        for (const get of theirSets) {
          // an uneven package has to fit: you can't take 2 back for 1 without a spare roster spot
          if (get.length > give.length && me.players.length - give.length + get.length > rosterCap) continue;
          const sumGet = get.reduce((a, id) => a + (ros[id] ?? 0), 0);
          const denom = Math.max(sumGive, sumGet) || 1;
          if (Math.abs(sumGive - sumGet) / denom > 0.3) continue; // must stay roughly balanced
          const getSet = new Set(get);
          const myGain = lineupTotal([...me.players.filter((id) => !giveSet.has(id)), ...get], slots, pmap, ros) - myBase;
          if (myGain <= 1.5) continue;
          const thGain = lineupTotal([...t.players.filter((id) => !getSet.has(id)), ...give], slots, pmap, ros) - theirBase;
          if (thGain <= 1.5) continue;
          teamRes.push({
            team: t,
            give: give.map((id) => ({ id, ...pmap[id], s: ros[id] ?? 0, adp: adp[id], bye: byeWeekOf(id) })),
            get: get.map((id) => ({ id, ...pmap[id], s: ros[id] ?? 0, adp: adp[id], bye: byeWeekOf(id) })),
            myGain: Math.round(myGain * 10) / 10, thGain: Math.round(thGain * 10) / 10,
            sumGive: Math.round(sumGive), sumGet: Math.round(sumGet),
          });
        }
      }
      // Rank by the WEAKER side's gain, not the combined total — a trade where you
      // gain +1.6 and they gain +27.8 is "mutual" on paper but not one either side
      // should actually want. This keeps genuinely two-sided wins at the top.
      const minGain = (c) => Math.min(c.myGain, c.thGain);
      teamRes.sort((a, b) => minGain(b) - minGain(a));
      const seenSig = new Set();
      let kept = 0;
      for (const c of teamRes) {
        const sig = c.give.map((x) => x.id).sort().join(",");
        if (seenSig.has(sig)) continue;
        seenSig.add(sig);
        out.push(c);
        if (++kept >= 3) break; // cap per opposing team so one team can't flood the list
      }
    }
    const minGain = (c) => Math.min(c.myGain, c.thGain);
    out.sort((a, b) => minGain(b) - minGain(a));
    return out.slice(0, 20);
  }, [model, pmap, adp]);

  /* ---------- render ---------- */
  if (phase === "boot") return <Shell><Splash note="Starting up" /></Shell>;
  if (phase === "setup" || (!user && phase !== "loading"))
    return <Shell><Setup username={username} setUsername={setUsername} onGo={() => loadUser(username)} err={err} /></Shell>;
  if (phase === "error") return <Shell><Splash note="" err={err || "Something broke loading this league."} /></Shell>;
  if (phase === "loading" || !model) return <Shell><Splash note={note || "Loading league"} /></Shell>;

  return (
    <Shell>
      <div className="sl-app">
        <Rail view={view} setView={setView} />
        <div className="sl-main">
          <TopBar
            leagues={leagues} leagueId={leagueId} setLeagueId={setLeagueId} model={model} field={bundle.field}
            onSwitchUser={() => { setUser(null); setBundle(null); setWeekData(null); setSchedule(null); setPhase("setup"); }}
            activeWeek={activeWeek} setActiveWeek={setActiveWeek} currentWeek={currentWeek} lastRegWeek={lastRegWeek} weekBusy={weekBusy}
          />
          <div className="sl-scroll">
            {view === "team" && <TeamView model={model} pmap={pmap} weekVals={weekData.vals} trend={trend} />}
            {view === "matchup" && <MatchupView model={model} pmap={pmap} />}
            {view === "schedule" && <ScheduleView schedule={schedule} model={model} currentWeek={currentWeek}
              onJump={(wk) => { setActiveWeek(wk); setView("matchup"); }} />}
            {view === "waivers" && <WaiverView waivers={waivers} model={model} />}
            {view === "trades" && <TradeView trades={trades} model={model} />}
            {view === "league" && <LeagueView model={model} />}
            {view === "playoffs" && <PlayoffView model={model} schedule={schedule} />}
            {view === "scout" && <ScoutView model={model} pmap={pmap} season={season} weekVals={weekData.vals} />}
          </div>
        </div>
      </div>
    </Shell>
  );
}

/* ============================================================ chrome */
const Shell = ({ children }) => (<><style>{CSS}</style><div className="sl-root">{children}</div></>);

const Splash = ({ note, err }) => (
  <div className="sl-splash">
    <div className="sl-mark">SIDELINE</div>
    <div className="sl-hash" aria-hidden="true">{Array.from({ length: 11 }).map((_, i) => <span key={i} style={{ animationDelay: `${i * 90}ms` }} />)}</div>
    <p className={`sl-note ${err ? "isErr" : ""}`}>{err || note}</p>
  </div>
);

const Setup = ({ username, setUsername, onGo, err }) => (
  <div className="sl-splash">
    <div className="sl-mark">SIDELINE</div>
    <p className="sl-sub">Your leagues, read straight from Sleeper.</p>
    <div className="sl-setup">
      <label htmlFor="u" className="sl-label">Sleeper username</label>
      <div className="sl-inputrow">
        <input id="u" className="sl-input" value={username} placeholder="e.g. mattvildibill" autoComplete="off"
          onChange={(e) => setUsername(e.target.value)} onKeyDown={(e) => e.key === "Enter" && username.trim() && onGo()} />
        <button className="sl-btn" onClick={onGo} disabled={!username.trim()}>Load leagues</button>
      </div>
      <p className="sl-hint">Use the username from your Sleeper profile, not your email. This reads Sleeper's public API — there's no login and no password anywhere in this tool.</p>
      {err && <p className="sl-err">{err}</p>}
    </div>
  </div>
);

const NAV = [
  { k: "team", label: "My team", d: "M4 5h16v4H4zM4 11h16v9H4z" },
  { k: "matchup", label: "Matchup", d: "M12 3v18M5 8h4M5 16h4M15 8h4M15 16h4" },
  { k: "schedule", label: "Schedule", d: "M5 4h14v16H5zM5 9h14M9 4v3M15 4v3" },
  { k: "waivers", label: "Waivers", d: "M4 18l5-6 4 4 7-9" },
  { k: "trades", label: "Trades", d: "M7 7h11l-3-3M17 17H6l3 3" },
  { k: "league", label: "League", d: "M4 20V9M10 20V4M16 20v-7M22 20H2" },
  { k: "playoffs", label: "Playoffs", d: "M7 4h10v5a5 5 0 01-10 0zM9 19h6M12 14v5M5 5h2M17 5h2" },
  { k: "scout", label: "Scout", d: "M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4.5-4.5" },
];

const Rail = ({ view, setView }) => (
  <nav className="sl-rail" aria-label="Sections">
    <div className="sl-raillogo">SL</div>
    {NAV.map((n) => (
      <button key={n.k} className={`sl-railbtn ${view === n.k ? "on" : ""}`} onClick={() => setView(n.k)} aria-current={view === n.k ? "page" : undefined}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={n.d} /></svg>
        <span>{n.label}</span>
      </button>
    ))}
  </nav>
);

const TopBar = ({ leagues, leagueId, setLeagueId, model, field, onSwitchUser, activeWeek, setActiveWeek, currentWeek, lastRegWeek, weekBusy }) => {
  const scoring = field === "pts_ppr" ? "Full PPR" : field === "pts_half_ppr" ? "Half PPR" : "Standard";
  return (
    <header className="sl-top">
      <div className="sl-topL">
        <select className="sl-select" value={leagueId} onChange={(e) => setLeagueId(e.target.value)} aria-label="Choose league">
          {leagues.map((l) => <option key={l.league_id} value={l.league_id}>{l.name}</option>)}
        </select>
        <div className="sl-meta"><span>{model.league.total_rosters} teams</span><i /><span>{scoring}</span><i /><span>{model.slots.length} starters</span></div>
      </div>
      <div className="sl-topR">
        <div className="sl-weeknav">
          <button className="sl-weekbtn" onClick={() => setActiveWeek(Math.max(1, activeWeek - 1))} disabled={activeWeek <= 1} aria-label="Previous week">‹</button>
          <select className="sl-weeksel" value={activeWeek} onChange={(e) => setActiveWeek(Number(e.target.value))} aria-label="Choose week">
            {Array.from({ length: lastRegWeek }, (_, i) => i + 1).map((w) => (
              <option key={w} value={w}>Week {w}{w === currentWeek ? " · now" : ""}</option>
            ))}
          </select>
          <button className="sl-weekbtn" onClick={() => setActiveWeek(Math.min(lastRegWeek, activeWeek + 1))} disabled={activeWeek >= lastRegWeek} aria-label="Next week">›</button>
          {weekBusy && <span className="sl-weekdot" aria-hidden="true" />}
        </div>
        <button className="sl-ghost" onClick={onSwitchUser}>Switch user</button>
      </div>
    </header>
  );
};

/* ============================================================ views */
const PlayerRow = ({ p, slot, right, unit = "pts", sub, dim, onBye }) => (
  <div className={`sl-prow ${dim ? "dim" : ""} ${onBye ? "bye" : ""}`} style={{ borderLeftColor: `var(--${(p.pos || "def").toLowerCase()})` }}>
    {slot && <span className="sl-slot">{slot}</span>}
    <span className="sl-pname">{p.name}
      {onBye && <em className="sl-inj bye">BYE</em>}
      {p.inj && <em className={`sl-inj ${["Out", "IR", "PUP", "Sus", "NA"].includes(p.inj) ? "bad" : ""}`}>{p.inj}</em>}</span>
    <span className="sl-pmeta">{p.pos} · {p.team || "FA"}</span>
    {sub}
    <span className="sl-pts">{right}{unit && <i>{unit}</i>}</span>
  </div>
);

function TeamView({ model, pmap, weekVals, trend }) {
  const { me, slots, playedWeek, activeWeek, byeWeekOf } = model;
  const onBye = (id) => byeWeekOf(id) === activeWeek;
  const byeGuys = me.players.filter(onBye).map((id) => ({ id, ...pmap[id] })).filter((p) => p.name);
  const line = me.weekLine;
  const startSet = new Set((me.weekStarters || []).filter((x) => x && x !== "0"));
  const optSet = new Set(line.slotPlayers.filter(Boolean).map((p) => p.id));
  const current = playedWeek && me.weekPoints != null ? me.weekPoints : (me.weekStarters || []).reduce((a, id) => a + (weekVals[id] ?? 0), 0);
  const leak = Math.round((line.total - current) * 10) / 10;
  const swaps = line.slotPlayers.map((p, i) => ({ p, slot: slots[i] })).filter(({ p }) => p && !startSet.has(p.id));
  const bench = me.players.filter((id) => !optSet.has(id)).map((id) => ({ id, ...pmap[id], w: weekVals[id] ?? 0, s: 0 }))
    .filter((p) => p.name);
  // pull season value in for bench sort/label without re-deriving it here
  for (const b of bench) b.s = (me.byPos[b.pos] || []).find((x) => x.id === b.id)?.s ?? 0;
  bench.sort((a, b) => b.s - a.s);
  const hurt = me.players.map((id) => ({ id, ...pmap[id] })).filter((p) => p.inj);

  return (
    <div className="sl-view">
      <SectionHead kicker={`${me.handle} · week ${activeWeek}`} title={me.name} />
      <div className="sl-cards">
        <Stat label="Optimal lineup" value={line.total.toFixed(1)} unit={playedWeek ? "pts, in hindsight" : "proj pts, this week"} />
        <Stat label="As you set it" value={current.toFixed(1)} unit={playedWeek ? "pts, actual result" : "proj pts, this week"} />
        <Stat label="Left on the bench" value={leak > 0.05 ? `+${leak.toFixed(1)}` : "0.0"}
          unit={leak > 0.05 ? (playedWeek ? "points you missed" : "recoverable points") : "lineup is optimal"} tone={leak > 0.05 ? "warn" : "good"} />
      </div>

      {swaps.length > 0 && (
        <div className="sl-alert">
          <strong>{swaps.length} {playedWeek ? "swap" : "change"}{swaps.length === 1 ? "" : "s"} would have scored more{playedWeek ? "" : " this week"}</strong>
          <ul>{swaps.map(({ p, slot }) => <li key={p.id}><span className="sl-tag">{slot}</span>Start {pmap[p.id].name}<span className="sl-mono">{p.pts.toFixed(1)} pts</span></li>)}</ul>
        </div>
      )}

      {byeGuys.length > 0 && (
        <div className="sl-alert warn">
          <strong>{byeGuys.length} player{byeGuys.length === 1 ? " is" : "s are"} on bye in week {activeWeek}</strong>
          <ul>{byeGuys.map((p) => <li key={p.id}><span className="sl-inj bye">BYE</span>{p.name} <span className="sl-mono">{p.pos} · {p.team}</span></li>)}</ul>
          <p className="sl-alertp">They score nothing this week, so the optimal lineup below already leaves them out.</p>
        </div>
      )}

      {hurt.length > 0 && (
        <div className="sl-alert warn">
          <strong>Injury designations on your roster</strong>
          <ul>{hurt.map((p) => <li key={p.id}><span className={`sl-inj ${["Out", "IR", "PUP", "Sus", "NA"].includes(p.inj) ? "bad" : ""}`}>{p.inj}</span>{p.name} <span className="sl-mono">{p.pos}</span></li>)}</ul>
        </div>
      )}

      <SubHead>Optimal lineup <span className="sl-count">{playedWeek ? "actual" : "projected"}</span></SubHead>
      <div className="sl-list">
        {line.slotPlayers.map((p, i) => p
          ? <PlayerRow key={i} p={pmap[p.id]} slot={slots[i]} right={p.pts.toFixed(1)} onBye={onBye(p.id)} sub={!startSet.has(p.id) ? <span className="sl-flag up">bench → start</span> : null} />
          : <div key={i} className="sl-prow empty"><span className="sl-slot">{slots[i]}</span><span className="sl-pname">Nobody rostered fits this slot</span></div>)}
      </div>

      <SubHead>Bench <span className="sl-count">{bench.length}</span></SubHead>
      <p className="sl-cap">Sorted by rest-of-season value — projected points from here to the championship, with byes removed — so your best trade chips sit at the top.</p>
      <div className="sl-list">
        {bench.map((p) => <PlayerRow key={p.id} p={p} right={p.w.toFixed(1)} unit={playedWeek ? "pts, actual" : "proj pts"} onBye={onBye(p.id)}
          sub={<span className="sl-subs"><span className="sl-flag">{p.s.toFixed(0)} ROS pts</span>{byeWeekOf(p.id) ? <span className="sl-flag">bye wk {byeWeekOf(p.id)}</span> : null}{trend.drop[p.id] ? <span className="sl-flag drop">{fmt(trend.drop[p.id])} dropping</span> : null}</span>} />)}
      </div>
    </div>
  );
}

function MatchupView({ model, pmap }) {
  const { me, oppTeam, slots, activeWeek, playedWeek } = model;
  if (!oppTeam) return (<div className="sl-view"><SectionHead kicker={`Week ${activeWeek}`} title="Matchup" />
    <Empty title="No opponent scheduled" body="This league doesn't have a pairing for this week — could be a bye in the schedule, or a playoff week without a bracket set yet." /></div>);

  const mine = me.weekLine, theirs = oppTeam.weekLine;
  const myScore = playedWeek && me.weekPoints != null ? me.weekPoints : mine.total;
  const oppScore = playedWeek && oppTeam.weekPoints != null ? oppTeam.weekPoints : theirs.total;
  const edge = myScore - oppScore;

  return (
    <div className="sl-view">
      <SectionHead kicker={`Week ${activeWeek} · ${playedWeek ? "final" : "projected"}`} title="Head to head" />
      <div className="sl-scoreline">
        <div><span>{me.name}</span><strong>{myScore.toFixed(1)}</strong></div>
        <div className={`sl-edge ${edge >= 0 ? "good" : "bad"}`}>{edge >= 0 ? "+" : ""}{edge.toFixed(1)}</div>
        <div className="r"><span>{oppTeam.name}</span><strong>{oppScore.toFixed(1)}</strong></div>
      </div>
      <p className="sl-cap">{playedWeek
        ? "Final score. The breakdown below shows each side's best possible lineup that week, for comparison — not necessarily what was actually started."
        : "Projected, using each side's best possible lineup — not whatever they've currently got set."}</p>
      <SubHead>Slot by slot <span className="sl-count">{playedWeek ? "actual" : "projected"}</span></SubHead>
      <div className="sl-slots">
        {slots.map((s, i) => {
          const a = mine.slotPlayers[i], b = theirs.slotPlayers[i];
          const av = a?.pts ?? 0, bv = b?.pts ?? 0, max = Math.max(av, bv, 1);
          return (
            <div key={i} className="sl-slotrow">
              <div className="sl-half l">
                <span className="sl-sname">{a ? pmap[a.id].name : "—"}</span><span className="sl-mono">{av.toFixed(1)}</span>
                <div className="sl-bar l"><i style={{ width: `${(av / max) * 100}%`, background: `var(--${(pmap[a?.id]?.pos || "def").toLowerCase()})` }} /></div>
              </div>
              <span className={`sl-slotkey ${av > bv ? "win" : av < bv ? "lose" : ""}`}>{s}</span>
              <div className="sl-half r">
                <div className="sl-bar r"><i style={{ width: `${(bv / max) * 100}%`, background: `var(--${(pmap[b?.id]?.pos || "def").toLowerCase()})` }} /></div>
                <span className="sl-mono">{bv.toFixed(1)}</span><span className="sl-sname">{b ? pmap[b.id].name : "—"}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ScheduleView({ schedule, model, currentWeek, onJump }) {
  if (!schedule) return (<div className="sl-view"><SectionHead kicker={model.league.name} title="Schedule" /><p className="sl-cap">Loading your full-season schedule…</p></div>);

  const denom = model.weeksLeftCount;
  const avgPace = model.me.rosLine.total / denom;
  const rows = schedule.map(({ week, matchups }) => {
    const my = matchups.find((m) => m.roster_id === model.me.rosterId);
    const opp = my ? matchups.find((m) => m.matchup_id === my.matchup_id && m.roster_id !== model.me.rosterId) : null;
    const oppTeam = opp ? model.teams.find((t) => t.rosterId === opp.roster_id) : null;
    const played = (my?.points || 0) > 0 || (opp?.points || 0) > 0;
    return { week, oppTeam, played, myPts: my?.points ?? null, oppPts: opp?.points ?? null };
  });

  const record = rows.reduce((acc, w) => {
    if (!w.played) return acc;
    if (w.myPts > w.oppPts) acc.w++; else if (w.myPts < w.oppPts) acc.l++; else acc.t++;
    return acc;
  }, { w: 0, l: 0, t: 0 });

  return (
    <div className="sl-view">
      <SectionHead kicker={model.league.name} title="Full schedule" />
      <div className="sl-cards">
        <Stat label="Record so far" value={record.w + record.l + record.t > 0 ? `${record.w}-${record.l}${record.t ? `-${record.t}` : ""}` : "0-0"} unit="this season" />
        <Stat label="Season pace" value={avgPace.toFixed(1)} unit="your proj pts / week" />
        <Stat label="Weeks left" value={String(rows.filter((w) => !w.played).length)} unit="before playoffs" />
      </div>
      <p className="sl-cap">Played weeks show the final score. Weeks ahead compare your season-long pace to your opponent's — a rough favorite read, not a week-specific projection. Tap any week to jump to its matchup.</p>
      <div className="sl-list">
        {rows.map((w) => {
          const isNow = w.week === currentWeek;
          let tag = "Upcoming", cls = "", scoreEl = <span className="sl-mono">—</span>;
          if (w.played) {
            const win = w.myPts > w.oppPts, tie = w.myPts === w.oppPts;
            tag = win ? "Win" : tie ? "Tie" : "Loss";
            cls = win ? "good" : tie ? "" : "bad";
            scoreEl = <span className="sl-mono">{w.myPts.toFixed(1)} – {w.oppPts.toFixed(1)}</span>;
          } else if (w.oppTeam) {
            const oppPace = w.oppTeam.rosLine.total / denom;
            const edge = avgPace - oppPace;
            tag = edge >= 0 ? "Favored" : "Underdog";
            cls = edge >= 0 ? "good" : "bad";
            scoreEl = <span className="sl-mono">{edge >= 0 ? "+" : ""}{edge.toFixed(1)}<i>pts/wk</i></span>;
          }
          return (
            <button key={w.week} className={`sl-schedrow ${isNow ? "now" : ""}`} onClick={() => onJump(w.week)}>
              <span className="sl-schedwk">Wk {w.week}{isNow && <em>now</em>}</span>
              <span className="sl-schedopp">{w.oppTeam ? w.oppTeam.name : "No pairing set"}</span>
              <span className={`sl-schedtag ${cls}`}>{tag}</span>
              {scoreEl}
            </button>
          );
        })}
      </div>

      <ByePlanner model={model} />
    </div>
  );
}

/* Which weeks actually hurt: counts how many of your best-lineup starters are off. */
function ByePlanner({ model }) {
  const { me, byeWeekOf, fantasyEnd, activeWeek, playoffStart } = model;
  const starterIds = new Set(me.rosLine.slotPlayers.filter(Boolean).map((p) => p.id));

  // flat id -> player lookup, built once from the position buckets
  const info = {};
  for (const bucket of Object.values(me.byPos)) for (const p of bucket) info[p.id] = p;

  const weeks = [];
  for (let w = 1; w <= fantasyEnd; w++) {
    const out = me.players.filter((id) => byeWeekOf(id) === w).map((id) => info[id]).filter(Boolean);
    if (out.length) weeks.push({ week: w, out, starters: out.filter((p) => starterIds.has(p.id)).length, playoff: w >= playoffStart });
  }
  if (!weeks.length) return null;
  const worst = Math.max(...weeks.map((w) => w.starters));
  const inPlayoffs = weeks.filter((w) => w.playoff);

  return (
    <>
      <SubHead>Bye-week planner <span className="sl-count">{weeks.length} weeks affected</span></SubHead>
      <p className="sl-cap">Only the weeks where your roster actually loses someone. "Starters out" counts players who'd otherwise be in your best lineup — those are the weeks to plan a trade or a streamer around.</p>
      <div className="sl-list">
        {weeks.map((w) => (
          <div key={w.week} className={`sl-byerow ${w.playoff ? "sev" : w.starters >= 3 ? "sev" : w.starters === 2 ? "mid" : ""} ${w.week === activeWeek ? "now" : ""} ${w.week < activeWeek ? "past" : ""}`}>
            <span className="sl-byewk">Wk {w.week}{w.playoff && <em>PO</em>}</span>
            <span className="sl-byechips">
              {w.out.map((p) => (
                <span key={p.id} className={`sl-byechip ${starterIds.has(p.id) ? "start" : ""}`} style={{ borderLeftColor: `var(--${(p.pos || "def").toLowerCase()})` }}>
                  {p.name}<i>{p.pos}</i>
                </span>
              ))}
            </span>
            <span className={`sl-byecount ${w.starters >= 3 ? "bad" : w.starters === 2 ? "warn" : ""}`}>
              {w.starters}<i>starter{w.starters === 1 ? "" : "s"} out</i>
            </span>
          </div>
        ))}
      </div>
      {inPlayoffs.length > 0 && (
        <div className="sl-alert warn" style={{ marginTop: 10 }}>
          <strong>Bye weeks land inside your playoffs</strong>
          <p className="sl-alertp">
            Your league's playoffs start week {playoffStart}, and {inPlayoffs.map((w) => `week ${w.week} (${w.out.map((p) => p.name).join(", ")})`).join("; ")} falls in that window.
            A bye during the playoffs costs far more than one in October — worth weighing before you trade for anyone else on those teams.
          </p>
        </div>
      )}
      {worst >= 2 && <p className="sl-cap sl-foot">Week {weeks.find((w) => w.starters === worst).week} is your tightest regular-season week with {worst} starters off at once — worth building depth before it arrives.</p>}
    </>
  );
}

function WaiverView({ waivers, model }) {
  const [pos, setPos] = useState("ALL");
  const [sort, setSort] = useState("buzz");
  const { usesFAAB, league, me, teams } = model;
  const budget = league?.settings?.waiver_budget ?? 0;
  const left = budget - (me.settings?.waiver_budget_used ?? 0);
  const myPriority = me.settings?.waiver_position;

  const rows = useMemo(() => {
    let r = pos === "ALL" ? waivers.filter((p) => !["K", "DEF"].includes(p.pos)) : waivers.filter((p) => p.pos === pos);
    r = [...r].sort((a, b) => {
      if (a.lift > 0.5 || b.lift > 0.5) return b.lift - a.lift;
      if (sort === "proj") return b.z - a.z;
      return (b.buzz - a.buzz) || (b.z - a.z);
    });
    return r.slice(0, 30);
  }, [waivers, pos, sort]);

  const upgrades = waivers.filter((p) => p.lift > 0.5).length;
  const bid = (l) => Math.max(1, Math.round(left * Math.min(0.4, Math.max(0.02, l / 120))));

  return (
    <div className="sl-view">
      <SectionHead kicker="Free agents" title="Waiver targets" />
      <div className="sl-cards">
        {usesFAAB
          ? <Stat label="FAAB remaining" value={`$${left}`} unit={`of $${budget} budget`} />
          : (myPriority != null && <Stat label="Waiver priority" value={`#${myPriority}`} unit={`of ${teams.length} · lower picks first`} />)}
        <Stat label="Lineup upgrades" value={String(upgrades)} unit={upgrades ? "would start for you" : "nobody cracks your lineup"} tone={upgrades ? "good" : ""} />
        <Stat label="Free agents scanned" value={fmt(waivers.length)} unit="with season projections" />
      </div>

      {!usesFAAB && <p className="sl-cap">This league runs rolling waiver priority, not FAAB — there's no budget to spend. Win a claim and you drop to the back of the order; everyone else moves up one.</p>}

      {upgrades === 0 && <div className="sl-alert"><strong>Nobody on waivers beats a current starter.</strong>
        <p className="sl-alertp">Expected in a fully drafted {teams.length}-teamer. So this list is sorted by what the rest of the league is adding right now — the sharpest early signal that news broke on someone. The grey number shows how far each player sits behind the starter you'd replace.</p></div>}

      <div className="sl-tabs">
        {["ALL", ...POS_ORDER].map((p) => <button key={p} className={pos === p ? "on" : ""} onClick={() => setPos(p)}>{p}</button>)}
      </div>
      <div className="sl-tabs sl-sorts">
        <span className="sl-sortlab">Sort</span>
        <button className={sort === "buzz" ? "on" : ""} onClick={() => setSort("buzz")}>Trending adds</button>
        <button className={sort === "proj" ? "on" : ""} onClick={() => setSort("proj")}>Closest to your starter</button>
      </div>

      <div className="sl-list">
        {rows.map((p) => (
          <PlayerRow key={p.id} p={p} right={p.s.toFixed(0)} unit="ROS pts"
            sub={<span className="sl-subs">
              {p.lift > 0.5
                ? <span className="sl-lift">+{p.lift.toFixed(1)} pts to lineup</span>
                : <span className={`sl-vorp ${p.vorp >= 0 ? "up" : ""}`}>{p.vorp >= 0 ? "+" : ""}{p.vorp.toFixed(0)} pts vs your {p.pos}{["RB", "WR"].includes(p.pos) ? "2" : "1"}</span>}
              {p.bye && <span className="sl-flag">bye wk {p.bye}</span>}
              {p.buzz > 0 && <span className="sl-flag hot">{fmt(p.buzz)} adds</span>}
              {p.lift > 0.5 && usesFAAB && <span className="sl-bid">bid ~${bid(p.lift)}</span>}
            </span>} />
        ))}
        {rows.length === 0 && <Empty title="No one available here" body="Every projected player at this position is already rostered somewhere in the league." />}
      </div>
      <p className="sl-cap sl-foot">Right-hand number is ROS — projected points from this week to the championship, byes excluded. Kickers and defences are hidden from ALL — they're streaming positions, so use their own tabs when you need one.</p>
    </div>
  );
}

function TradeView({ trades, model }) {
  const { myStrength, teams } = model;
  return (
    <div className="sl-view">
      <SectionHead kicker="Trade radar" title="Your surplus, your holes" />
      <div className="sl-radar">
        {POS_ORDER.map((pos) => {
          const s = myStrength[pos]; if (!s) return null;
          const pct = s.pct * 50;
          return (
            <div key={pos} className="sl-radarrow">
              <span className="sl-rpos" style={{ color: `var(--${pos.toLowerCase()})` }}>{pos}</span>
              <div className="sl-track"><span className="sl-mid" />
                <i style={{ width: `${Math.abs(pct)}%`, left: pct >= 0 ? "50%" : `${50 + pct}%`, background: `var(--${pos.toLowerCase()})` }} /></div>
              <span className="sl-rrank">#{s.rank}<em>/{teams.length}</em></span>
              <span className={`sl-rdelta ${s.delta >= 0 ? "good" : "bad"}`}>{s.delta >= 0 ? "+" : ""}{s.delta.toFixed(0)} ROS</span>
            </div>
          );
        })}
      </div>
      <p className="sl-cap">Distance from the league median at each position, in rest-of-season points from the starters you'd actually play. Bars right of centre are surplus worth trading from. Bars left are what to shop for.</p>

      <SubHead>Balanced trades <span className="sl-count">{trades.length}</span></SubHead>
      <p className="sl-cap">Includes multi-player packages, not just 1-for-1. Every trade here keeps the value sent within about 30% of the value received, and is sorted by <strong>whichever side gains less</strong> — so a trade that barely helps you won't outrank one that clearly helps both teams, even if the other side profits more overall. Uneven packages are only offered when you have the roster spot for them.</p>
      <div className="sl-trades">
        {trades.map((t, i) => (
          <div key={i} className="sl-trade">
            <div className="sl-tteam">{t.team.name}<em>{t.team.handle}</em><span className="sl-pkgtag">{t.give.length}-for-{t.get.length}</span></div>
            <div className="sl-tbody">
              <div className="sl-tside">
                <span className="sl-tlab">You send · {t.sumGive} ROS pts</span>
                {t.give.map((g) => <span key={g.id} className="sl-tp" style={{ borderLeftColor: `var(--${g.pos.toLowerCase()})` }}>{g.name}<em>{g.pos} · {g.s.toFixed(0)} ROS{g.bye ? ` · bye ${g.bye}` : ""}</em></span>)}
              </div>
              <svg className="sl-swap" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M7 7h11l-3-3M17 17H6l3 3" /></svg>
              <div className="sl-tside">
                <span className="sl-tlab">You get · {t.sumGet} ROS pts</span>
                {t.get.map((g) => <span key={g.id} className="sl-tp" style={{ borderLeftColor: `var(--${g.pos.toLowerCase()})` }}>{g.name}<em>{g.pos} · {g.s.toFixed(0)} ROS{g.bye ? ` · bye ${g.bye}` : ""}</em></span>)}
              </div>
            </div>
            <div className="sl-tgains"><span className="good">You +{t.myGain.toFixed(1)} pts</span><span className="mute">Them +{t.thGain.toFixed(1)} pts</span></div>
          </div>
        ))}
        {trades.length === 0 && <Empty title="No balanced upgrade found" body="No package currently improves both sides' projected lineup while staying roughly fair on value. Your roster is well balanced against this league. Check again after an injury or a bye-week crunch changes someone's need." />}
      </div>
    </div>
  );
}

function LeagueView({ model }) {
  const { weeksLeftCount, activeWeek, playedWeek } = model;
  const rows = model.teams
    .map((t) => ({ ...t, pace: t.rosLine.total / weeksLeftCount, now: t.weekLine.total }))
    .sort((a, b) => b.pace - a.pace);
  const max = rows[0]?.pace || 1, min = rows[rows.length - 1]?.pace || 0;

  return (
    <div className="sl-view">
      <SectionHead kicker={model.league.name} title="Power rankings" />
      <p className="sl-cap">Ranked by <strong>season pace</strong> — rest-of-season projected points divided by the {weeksLeftCount} scoring weeks left. That's roster quality, not record.</p>
      <div className="sl-alert">
        <strong>Why the two numbers differ</strong>
        <p className="sl-alertp">Season pace runs a little below the week column because season-long projections discount for missed games and injury risk, while a single week's projection assumes everyone suits up. Pace is the fairer read on a roster; the week column is what you'd actually expect on the scoreboard.</p>
      </div>
      <div className="sl-lhead">
        <span className="sl-lrank" />
        <span className="sl-lname">Team</span>
        <span className="sl-lrec">W–L</span>
        <span className="sl-lcol">pace</span>
        <span className="sl-lcol">wk {activeWeek}</span>
      </div>
      <div className="sl-list">
        {rows.map((t, i) => (
          <div key={t.rosterId} className={`sl-lrow ${t.isMe ? "me" : ""}`}>
            <span className="sl-lrank">{i + 1}</span>
            <span className="sl-lname">{t.name}{t.isMe && <em>you</em>}<i>{t.handle}</i></span>
            <span className="sl-lrec">{t.settings.wins ?? 0}–{t.settings.losses ?? 0}</span>
            <div className="sl-lbar"><i style={{ width: `${8 + ((t.pace - min) / ((max - min) || 1)) * 92}%` }} /></div>
            <span className="sl-lcol strong">{t.pace.toFixed(1)}</span>
            <span className="sl-lcol dimmed">{t.now.toFixed(1)}</span>
          </div>
        ))}
      </div>
      <p className="sl-cap sl-foot">Both columns are points per week. "Pace" spans the rest of the season; "wk {activeWeek}" is that single week{playedWeek ? ", already played" : ", projected"}.</p>
    </div>
  );
}

function PlayoffView({ model, schedule }) {
  const { teams, me, playoffStart, playoffTeams, weeksLeftCount, activeWeek } = model;

  const sos = useMemo(() => {
    if (!schedule) return null;
    const paceOf = Object.fromEntries(teams.map((t) => [t.rosterId, t.rosLine.total / weeksLeftCount]));
    const out = {};
    for (const t of teams) {
      const opps = [];
      for (const { week, matchups } of schedule) {
        if (week < activeWeek) continue; // only what's still ahead
        const mine = matchups.find((m) => m.roster_id === t.rosterId);
        if (!mine) continue;
        const opp = matchups.find((m) => m.matchup_id === mine.matchup_id && m.roster_id !== t.rosterId);
        if (opp && paceOf[opp.roster_id] != null) opps.push(paceOf[opp.roster_id]);
      }
      out[t.rosterId] = opps.length ? opps.reduce((a, b) => a + b, 0) / opps.length : null;
    }
    return out;
  }, [schedule, teams, weeksLeftCount, activeWeek]);

  const anyPlayed = teams.some((t) => (t.settings.wins ?? 0) + (t.settings.losses ?? 0) > 0);
  const rows = [...teams]
    .map((t) => ({ ...t, pace: t.rosLine.total / weeksLeftCount, sos: sos?.[t.rosterId] ?? null }))
    .sort((a, b) => anyPlayed
      ? ((b.settings.wins ?? 0) - (a.settings.wins ?? 0)) || (b.pointsFor - a.pointsFor)
      : (b.pace - a.pace) - 0);

  // net = how much stronger you are than your average remaining opponent
  const withNet = rows.map((t) => ({ ...t, net: t.sos == null ? null : t.pace - t.sos }));
  const myRow = withNet.find((t) => t.isMe);
  const mySeed = withNet.findIndex((t) => t.isMe) + 1;

  return (
    <div className="sl-view">
      <SectionHead kicker={`Top ${playoffTeams} of ${teams.length} advance · playoffs start week ${playoffStart}`} title="Playoff race" />
      <div className="sl-cards">
        <Stat label={anyPlayed ? "Current seed" : "Projected seed"} value={`#${mySeed}`} unit={mySeed <= playoffTeams ? "in the field" : "outside the cut"} tone={mySeed <= playoffTeams ? "good" : "warn"} />
        <Stat label="Your pace" value={myRow ? myRow.pace.toFixed(1) : "—"} unit="proj pts / week" />
        <Stat label="Remaining schedule" value={myRow?.net == null ? "—" : `${myRow.net >= 0 ? "+" : ""}${myRow.net.toFixed(1)}`}
          unit={myRow?.net == null ? "loading" : myRow.net >= 0 ? "pts/wk better than your opponents" : "pts/wk worse than your opponents"}
          tone={myRow?.net == null ? "" : myRow.net >= 0 ? "good" : "warn"} />
      </div>
      <p className="sl-cap">{anyPlayed
        ? `Seeded by record, then points for. The line after #${playoffTeams} is the playoff cut.`
        : `Nobody has played yet, so this is seeded by roster strength — a projection of where teams should finish, not a standing. The line after #${playoffTeams} is the playoff cut.`}</p>

      <div className="sl-lhead">
        <span className="sl-lrank" />
        <span className="sl-lname">Team</span>
        <span className="sl-lrec">W–L</span>
        <span className="sl-lcol">pace</span>
        <span className="sl-lcol">opp</span>
        <span className="sl-lcol">net</span>
      </div>
      <div className="sl-list">
        {withNet.map((t, i) => (
          <React.Fragment key={t.rosterId}>
            <div className={`sl-lrow ${t.isMe ? "me" : ""}`}>
              <span className="sl-lrank">{i + 1}</span>
              <span className="sl-lname">{t.name}{t.isMe && <em>you</em>}<i>{t.handle}</i></span>
              <span className="sl-lrec">{t.settings.wins ?? 0}–{t.settings.losses ?? 0}</span>
              <span className="sl-lcol strong">{t.pace.toFixed(1)}</span>
              <span className="sl-lcol dimmed">{t.sos == null ? "—" : t.sos.toFixed(1)}</span>
              <span className={`sl-lcol ${t.net == null ? "" : t.net >= 0 ? "up" : "down"}`}>{t.net == null ? "—" : `${t.net >= 0 ? "+" : ""}${t.net.toFixed(1)}`}</span>
            </div>
            {i + 1 === playoffTeams && <div className="sl-cutline"><span>playoff cut</span></div>}
          </React.Fragment>
        ))}
      </div>
      <p className="sl-cap sl-foot">"pace" is your projected points per week from here on. "opp" is the average pace of the opponents you still have to play. "net" is the gap — positive means your remaining schedule is softer than you are.</p>
    </div>
  );
}

/* ---------- Scout: live web research through the Claude API ----------
   Runs entirely in the browser against the user's own key. Three things the
   naive single-shot version got wrong and this one handles:
     · server tools pause the turn after ~10 search iterations (stop_reason
       "pause_turn") — resend to resume, or the answer arrives truncated
     · follow-up questions need the prior turns, so the whole thread is sent
     · assistant turns are stored as raw content blocks, not text, so thinking
       blocks replay unchanged on the next request
   ------------------------------------------------------------------------ */
const SCOUT_MODEL = "claude-opus-5";
const MAX_RESUMES = 5;

function ScoutView({ model, pmap, season, weekVals }) {
  const [q, setQ] = useState(""); const [log, setLog] = useState([]); const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(() => localStorage.getItem("sideline:key") || "");
  const [showKey, setShowKey] = useState(false);
  const [live, setLive] = useState("");            // text streaming in for the turn in flight
  const endRef = useRef(null);
  const histRef = useRef([]);                       // full message history sent to the API
  const saveKey = (v) => { setKey(v); localStorage.setItem("sideline:key", v); };
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [log, busy, live]);

  const sys = useMemo(() => {
    const line = (id) => { const p = pmap[id]; return p ? `${p.name} (${p.pos} ${p.team || "FA"}${p.inj ? `, ${p.inj}` : ""}, ${(season[id] ?? 0).toFixed(0)} season / ${(weekVals[id] ?? 0).toFixed(1)} this wk)` : null; };
    const mine = model.me.players.map(line).filter(Boolean).join("; ");
    const others = model.teams.filter((t) => !t.isMe).map((t) => `${t.name} — ${t.players.map((id) => pmap[id]?.name).filter(Boolean).join(", ")}`).join("\n");
    const weak = POS_ORDER.filter((p) => (model.myStrength[p]?.delta ?? 0) < 0).join("/") || "none";
    const strong = POS_ORDER.filter((p) => (model.myStrength[p]?.delta ?? 0) > 0).join("/") || "none";
    return `You are a sharp, decisive fantasy football analyst for one manager. Search the web before answering — beat reports, injury wires, depth charts, practice participation. The projections in the context below are stale by design; your job is to say what changed and what to do about it.

Answer in under 200 words. Name specific players, say what you found, give a clear recommendation. No preamble, no hedging disclaimers.

It is week ${model.activeWeek} of the ${model.league.season || ""} season.
LEAGUE: ${model.league.name} · ${model.league.total_rosters} teams · starters ${model.slots.join("/")}
MY ROSTER: ${mine}
MY SURPLUS POSITIONS: ${strong}. MY WEAK POSITIONS: ${weak}.
OTHER TEAMS:
${others}`;
  }, [model, pmap, season, weekVals]);

  const PRESETS = ["What's the latest on my injured players?", "Who on my bench could break out?", "Which of my guys should I sell high?", "Any news that changes my lineup this week?"];

  async function ask(text) {
    const question = (text ?? q).trim(); if (!question || busy) return;
    if (!key) { setShowKey(true); return; }
    setQ(""); setBusy(true); setLive("");
    setLog((l) => [...l, { role: "user", text: question }]);

    const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
    let msgs = [...histRef.current, { role: "user", content: question }];
    let acc = "";

    try {
      for (let i = 0; ; i++) {
        const stream = client.messages.stream({
          model: SCOUT_MODEL,
          max_tokens: 8000,
          system: sys,
          messages: msgs,
          tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 8 }],
        });
        stream.on("text", (d) => { acc += d; setLive(acc); });
        const final = await stream.finalMessage();
        msgs = [...msgs, { role: "assistant", content: final.content }];

        // A server-tool turn that hits its search-iteration ceiling stops with
        // "pause_turn"; resending the paused turn lets the server pick up where
        // it left off. No extra user message — the API resumes on its own.
        if (final.stop_reason === "pause_turn" && i < MAX_RESUMES) continue;

        if (final.stop_reason === "refusal") {
          acc = acc.trim() || "Claude declined to answer that one. Try rephrasing it.";
        } else if (!acc.trim()) {
          // Search can fail on its own without throwing: the result block comes
          // back with an error code instead of a list of hits.
          const searchErr = final.content.find((b) => b.type === "web_search_tool_result" && !Array.isArray(b.content));
          acc = searchErr
            ? `Web search failed (${searchErr.content?.error_code || "unknown error"}). Try again in a moment.`
            : "Nothing came back. Try rephrasing.";
        }
        break;
      }
      histRef.current = msgs;
      setLog((l) => [...l, { role: "ai", text: acc.trim() }]);
    } catch (e) {
      setLog((l) => [...l, { role: "ai", text: `${scoutError(e)}` }]);
    }
    setLive(""); setBusy(false);
  }

  function reset() { histRef.current = []; setLog([]); setLive(""); }

  return (
    <div className="sl-view sl-scoutview">
      <SectionHead kicker="Outside sources" title="Scout" />
      <p className="sl-cap">Searches the live web with your whole roster as context. The other tabs give you the math; this tells you what changed this morning.</p>

      {(showKey || !key) && (
        <div className="sl-alert warn">
          <strong>Scout needs your own Anthropic API key</strong>
          <p className="sl-alertp">Everything else here is free. Scout calls Claude with web search, so it bills to your account. Get a key at console.anthropic.com — it stays in this browser only, and is sent only to Anthropic.</p>
          <div className="sl-inputrow" style={{ marginTop: 10 }}>
            <input className="sl-input" type="password" placeholder="sk-ant-..." value={key} autoComplete="off" onChange={(e) => saveKey(e.target.value.trim())} />
            <button className="sl-btn" onClick={() => setShowKey(false)} disabled={!key}>Save</button>
          </div>
        </div>
      )}
      {key && !showKey && (
        <div className="sl-inputrow" style={{ marginBottom: 12, gap: 8 }}>
          <button className="sl-ghost" onClick={() => setShowKey(true)}>Change API key</button>
          {log.length > 0 && <button className="sl-ghost" onClick={reset}>New conversation</button>}
        </div>
      )}

      {log.length === 0 && <div className="sl-presets">{PRESETS.map((p) => <button key={p} onClick={() => ask(p)}>{p}</button>)}</div>}
      <div className="sl-chat">
        {log.map((m, i) => <div key={i} className={`sl-msg ${m.role}`}>{m.text.split("\n").filter(Boolean).map((l, j) => <p key={j}>{l}</p>)}</div>)}
        {busy && (live
          ? <div className="sl-msg ai">{live.split("\n").filter(Boolean).map((l, j) => <p key={j}>{l}</p>)}</div>
          : <div className="sl-msg ai busy"><span /><span /><span /></div>)}
        <div ref={endRef} />
      </div>
      <div className="sl-ask">
        <input className="sl-input" value={q} placeholder="Ask about a player, a trade, a start/sit…" disabled={busy}
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()} />
        <button className="sl-btn" onClick={() => ask()} disabled={busy || !q.trim()}>Ask</button>
      </div>
    </div>
  );
}

// The SDK throws typed errors; a bare e.message for a 401 reads like a network
// blip, which sends people looking in the wrong place.
function scoutError(e) {
  if (e instanceof Anthropic.AuthenticationError) return "That API key was rejected. Check it under \"Change API key\" — it should start with sk-ant-.";
  if (e instanceof Anthropic.PermissionDeniedError) return "That key isn't allowed to use this model. Check the key's workspace permissions at console.anthropic.com.";
  if (e instanceof Anthropic.RateLimitError) return "Rate limited by the API. Wait a moment and ask again.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach the API — looks like a network problem. Check your connection and retry.";
  if (e instanceof Anthropic.APIError) return `The API returned an error${e.status ? ` (${e.status})` : ""}: ${e.message}`;
  return `Couldn't reach the analyst: ${e.message}`;
}

/* ---------- atoms ---------- */
const fmt = (n) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
const SectionHead = ({ kicker, title }) => (<div className="sl-head"><span className="sl-kicker">{kicker}</span><h1>{title}</h1></div>);
const SubHead = ({ children }) => <h2 className="sl-sub2">{children}</h2>;
const Stat = ({ label, value, unit, tone }) => (<div className={`sl-stat ${tone || ""}`}><span className="sl-statlab">{label}</span><strong>{value}</strong><em>{unit}</em></div>);
const Empty = ({ title, body }) => (<div className="sl-empty"><strong>{title}</strong><p>{body}</p></div>);

/* ============================================================ styles */
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@500;600;700&family=Barlow:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500;600&display=swap');
.sl-root{
  --pitch:#0D1418;--raise:#141F25;--raise2:#1B2831;--line:#24343E;
  --chalk:#EAF0F3;--mute:#7E939F;--leather:#E4813A;
  --good:#3FBF7F;--bad:#E0614F;--warn:#E4B03A;
  --qb:#E85D75;--rb:#3FBF7F;--wr:#4CA6E8;--te:#E8A33C;--k:#A78BE8;--def:#6E8794;
  --disp:'Barlow Condensed',system-ui,sans-serif;--body:'Barlow',system-ui,sans-serif;--mono:'IBM Plex Mono',ui-monospace,monospace;
  background:var(--pitch);color:var(--chalk);font-family:var(--body);min-height:100vh;width:100%;-webkit-font-smoothing:antialiased;
}
.sl-root *{box-sizing:border-box}
.sl-root button:focus-visible,.sl-root input:focus-visible,.sl-root select:focus-visible{outline:2px solid var(--leather);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.sl-root *{animation:none!important;transition:none!important}}

.sl-splash{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:32px;text-align:center}
.sl-mark{font-family:var(--disp);font-weight:700;font-size:44px;letter-spacing:.26em;text-indent:.26em}
.sl-sub{color:var(--mute);font-size:14px;margin:-6px 0 8px}
.sl-hash{display:flex;gap:7px;height:16px}
.sl-hash span{width:2px;background:var(--line);animation:pulse 1.1s ease-in-out infinite}
@keyframes pulse{0%,100%{background:var(--line);transform:scaleY(.5)}50%{background:var(--leather);transform:scaleY(1)}}
.sl-note{color:var(--mute);font-size:13px;max-width:440px;line-height:1.6}
.sl-note.isErr{color:var(--bad)}
.sl-setup{width:min(440px,100%);text-align:left;margin-top:10px}
.sl-label{font-family:var(--disp);font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--mute);display:block;margin-bottom:8px}
.sl-inputrow{display:flex;gap:8px}
.sl-input{flex:1;min-width:0;background:var(--raise);border:1px solid var(--line);color:var(--chalk);padding:11px 13px;border-radius:6px;font-family:var(--body);font-size:15px}
.sl-input::placeholder{color:#54666F}
.sl-btn{background:var(--leather);color:#11181C;border:0;padding:11px 18px;border-radius:6px;font-family:var(--disp);font-weight:700;font-size:15px;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;white-space:nowrap}
.sl-btn:disabled{opacity:.4;cursor:not-allowed}
.sl-hint{color:var(--mute);font-size:12.5px;line-height:1.55;margin-top:12px}
.sl-err{color:var(--bad);font-size:13px;margin-top:10px}

.sl-app{display:flex;min-height:100vh}
.sl-rail{width:172px;flex-shrink:0;background:var(--raise);border-right:1px solid var(--line);padding:18px 10px;display:flex;flex-direction:column;gap:2px}
.sl-raillogo{font-family:var(--disp);font-weight:700;letter-spacing:.2em;font-size:15px;color:var(--leather);padding:0 10px 18px}
.sl-railbtn{display:flex;align-items:center;gap:10px;background:none;border:0;color:var(--mute);padding:9px 10px;border-radius:6px;cursor:pointer;font-family:var(--body);font-size:14px;text-align:left;width:100%}
.sl-railbtn:hover{background:var(--raise2);color:var(--chalk)}
.sl-railbtn.on{background:var(--raise2);color:var(--chalk)}
.sl-railbtn.on svg{color:var(--leather)}
.sl-main{flex:1;min-width:0;display:flex;flex-direction:column}
.sl-top{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 22px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.sl-topL{display:flex;flex-direction:column;gap:5px;min-width:0}
.sl-select{background:transparent;border:0;color:var(--chalk);font-family:var(--disp);font-weight:600;font-size:21px;cursor:pointer;max-width:100%}
.sl-select option{background:var(--raise2);color:var(--chalk);font-size:14px}
.sl-meta{display:flex;align-items:center;gap:9px;color:var(--mute);font-size:12.5px}
.sl-meta i{width:3px;height:3px;border-radius:50%;background:var(--line)}
.sl-topR{display:flex;align-items:center;gap:14px}
.sl-weeknav{display:flex;align-items:center;gap:2px;position:relative}
.sl-weekbtn{background:var(--raise);border:1px solid var(--line);color:var(--chalk);width:26px;height:26px;border-radius:5px;cursor:pointer;font-size:15px;line-height:1;display:flex;align-items:center;justify-content:center}
.sl-weekbtn:disabled{opacity:.3;cursor:not-allowed}
.sl-weekbtn:hover:not(:disabled){border-color:var(--mute)}
.sl-weeksel{background:var(--raise);border:1px solid var(--line);color:var(--chalk);font-family:var(--disp);font-weight:600;font-size:14px;padding:5px 8px;border-radius:5px;cursor:pointer}
.sl-weeksel option{background:var(--raise2);font-size:13px}
.sl-weekdot{position:absolute;top:-3px;right:-3px;width:6px;height:6px;border-radius:50%;background:var(--leather);animation:blink 1s infinite}
.sl-ghost{background:none;border:1px solid var(--line);color:var(--mute);padding:6px 11px;border-radius:5px;font-size:12.5px;cursor:pointer;font-family:var(--body)}
.sl-ghost:hover{color:var(--chalk);border-color:var(--mute)}
.sl-scroll{flex:1;overflow-y:auto}
.sl-view{padding:24px 22px 60px;max-width:920px}

.sl-head{margin-bottom:20px}
.sl-kicker{font-family:var(--disp);font-size:11.5px;letter-spacing:.2em;text-transform:uppercase;color:var(--leather)}
.sl-head h1{font-family:var(--disp);font-weight:700;font-size:32px;margin:2px 0 0;line-height:1.1}
.sl-sub2{font-family:var(--disp);font-size:13px;letter-spacing:.16em;text-transform:uppercase;color:var(--mute);margin:26px 0 10px;font-weight:600;display:flex;align-items:center;gap:8px}
.sl-count{font-family:var(--mono);font-size:11px;color:var(--leather);letter-spacing:0;text-transform:none}
.sl-cap{color:var(--mute);font-size:13.5px;line-height:1.6;margin:0 0 14px;max-width:72ch}
.sl-cap strong{color:var(--chalk);font-weight:600}
.sl-foot{margin-top:16px;font-size:12.5px}

.sl-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(158px,1fr));gap:10px;margin-bottom:18px}
.sl-stat{background:var(--raise);border:1px solid var(--line);border-radius:8px;padding:13px 15px}
.sl-stat.warn{border-color:#4A3D1E}.sl-stat.good{border-color:#1E4433}
.sl-statlab{display:block;font-size:11px;letter-spacing:.13em;text-transform:uppercase;color:var(--mute);margin-bottom:6px}
.sl-stat strong{font-family:var(--mono);font-weight:600;font-size:25px;display:block;line-height:1}
.sl-stat em{font-style:normal;font-size:12px;color:var(--mute);display:block;margin-top:5px;line-height:1.4}
.sl-stat.warn strong{color:var(--warn)}.sl-stat.good strong{color:var(--good)}

.sl-alert{background:#16211B;border:1px solid #2C4034;border-radius:8px;padding:13px 15px;margin-bottom:10px}
.sl-alert.warn{background:#211D14;border-color:#40381E}
.sl-alert strong{font-size:14px;display:block;margin-bottom:7px}
.sl-alert ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}
.sl-alert li{font-size:13.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sl-alertp{color:var(--mute);font-size:13px;line-height:1.6;margin:0}
.sl-tag{font-family:var(--disp);font-size:10.5px;letter-spacing:.1em;background:var(--raise2);padding:2px 6px;border-radius:3px;color:var(--mute)}

.sl-list{display:flex;flex-direction:column;gap:3px}
.sl-prow{display:flex;align-items:center;gap:11px;background:var(--raise);border-left:3px solid var(--line);border-radius:0 6px 6px 0;padding:10px 14px;flex-wrap:wrap}
.sl-prow.dim{opacity:.5}
.sl-prow.empty{color:var(--mute);font-size:13.5px}
.sl-slot{font-family:var(--disp);font-weight:600;font-size:12px;letter-spacing:.08em;color:var(--mute);width:38px;flex-shrink:0}
.sl-pname{font-size:14.5px;font-weight:500;display:flex;align-items:center;gap:7px;min-width:0}
.sl-inj{font-style:normal;font-family:var(--disp);font-size:10px;letter-spacing:.09em;text-transform:uppercase;background:#3A2E1A;color:var(--warn);padding:2px 5px;border-radius:3px}
.sl-inj.bad{background:#3A1F1B;color:var(--bad)}
.sl-pmeta{font-size:12px;color:var(--mute);white-space:nowrap}
.sl-pts{margin-left:auto;font-family:var(--mono);font-size:14.5px;font-weight:500;white-space:nowrap}
.sl-pts i{font-style:normal;font-size:10px;color:var(--mute);margin-left:4px;font-weight:400}
.sl-subs{display:flex;gap:6px;flex-wrap:wrap}
.sl-flag{font-size:11px;color:var(--mute);background:var(--raise2);padding:2px 7px;border-radius:20px;white-space:nowrap}
.sl-flag.drop{color:var(--bad)}.sl-flag.up{color:var(--good)}
.sl-lift{font-family:var(--mono);font-size:11px;color:var(--good);background:#163024;padding:2px 7px;border-radius:20px;white-space:nowrap}
.sl-vorp{font-family:var(--mono);font-size:11px;color:var(--mute);background:var(--raise2);padding:2px 7px;border-radius:20px;white-space:nowrap}
.sl-vorp.up{color:var(--good)}
.sl-bid{font-family:var(--mono);font-size:11px;color:var(--leather);background:#33261A;padding:2px 7px;border-radius:20px}

.sl-tabs{display:flex;gap:4px;margin:14px 0 12px;flex-wrap:wrap}
.sl-tabs button{background:var(--raise);border:1px solid var(--line);color:var(--mute);padding:6px 13px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:var(--body)}
.sl-tabs button.on{background:var(--raise2);color:var(--chalk);border-color:var(--mute)}
.sl-sorts{margin-top:-4px;align-items:center}
.sl-sortlab{font-family:var(--disp);font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--mute);margin-right:4px}
.sl-flag.hot{color:var(--leather);background:#2C2119}

.sl-scoreline{display:flex;align-items:center;gap:16px;background:var(--raise);border:1px solid var(--line);border-radius:10px;padding:16px 18px}
.sl-scoreline>div{flex:1;min-width:0}
.sl-scoreline>div.r{text-align:right}
.sl-scoreline span{display:block;font-size:12.5px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-scoreline strong{font-family:var(--mono);font-size:30px;font-weight:600}
.sl-edge{flex:0 0 auto!important;font-family:var(--disp);font-weight:700;font-size:17px;padding:5px 11px;border-radius:20px}
.sl-edge.good{background:#163024;color:var(--good)}.sl-edge.bad{background:#331E1B;color:var(--bad)}
.sl-slots{display:flex;flex-direction:column;gap:4px}
.sl-slotrow{display:flex;align-items:center;gap:10px;background:var(--raise);border-radius:6px;padding:9px 12px}
.sl-half{flex:1;display:flex;align-items:center;gap:9px;min-width:0}
.sl-half.r{justify-content:flex-end}
.sl-sname{font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-bar{flex:1;height:5px;background:var(--raise2);border-radius:3px;overflow:hidden;display:flex;min-width:24px}
.sl-bar.l{justify-content:flex-end}
.sl-bar i{height:100%;border-radius:3px;display:block}
.sl-slotkey{font-family:var(--disp);font-size:11.5px;letter-spacing:.1em;color:var(--mute);width:44px;text-align:center;flex-shrink:0;padding:2px 0;border-radius:3px}
.sl-slotkey.win{color:var(--good);background:#14261D}
.sl-slotkey.lose{color:var(--bad);background:#281916}
.sl-mono{font-family:var(--mono);font-size:13px;flex-shrink:0}
.sl-mono i{font-style:normal;font-size:9.5px;color:var(--mute);margin-left:3px;letter-spacing:.02em;font-weight:400}

.sl-radar{display:flex;flex-direction:column;gap:6px;background:var(--raise);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin-bottom:14px}
.sl-radarrow{display:flex;align-items:center;gap:12px}
.sl-rpos{font-family:var(--disp);font-weight:700;font-size:14px;width:34px;flex-shrink:0}
.sl-track{flex:1;height:14px;background:var(--pitch);border-radius:3px;position:relative;overflow:hidden}
.sl-mid{position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--line)}
.sl-track i{position:absolute;top:3px;bottom:3px;border-radius:2px;opacity:.85}
.sl-rrank{font-family:var(--mono);font-size:13px;width:56px;text-align:right;flex-shrink:0}
.sl-rrank em{font-style:normal;color:var(--mute);font-size:10.5px}
.sl-rdelta{font-family:var(--mono);font-size:12.5px;width:64px;text-align:right;flex-shrink:0}
.sl-rdelta.good{color:var(--good)}.sl-rdelta.bad{color:var(--bad)}

.sl-trades{display:flex;flex-direction:column;gap:8px}
.sl-trade{background:var(--raise);border:1px solid var(--line);border-radius:9px;padding:13px 15px}
.sl-tteam{font-family:var(--disp);font-weight:600;font-size:15px;margin-bottom:10px;display:flex;align-items:center;gap:8px}
.sl-tteam em{font-style:normal;color:var(--mute);font-size:12px;font-family:var(--body)}
.sl-pkgtag{margin-left:auto;font-family:var(--mono);font-size:10.5px;color:var(--mute);background:var(--raise2);padding:2px 7px;border-radius:4px}
.sl-tbody{display:flex;align-items:flex-start;gap:12px}
.sl-tside{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.sl-tlab{display:block;font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;color:var(--mute);margin-bottom:1px}
.sl-tp{display:block;background:var(--raise2);border-left:3px solid var(--line);border-radius:0 5px 5px 0;padding:7px 10px;font-size:13.5px;font-weight:500}
.sl-tp em{display:block;font-style:normal;font-family:var(--mono);font-size:11px;color:var(--mute);margin-top:2px}
.sl-swap{color:var(--mute);flex-shrink:0;margin-top:22px}
.sl-tgains{display:flex;gap:14px;margin-top:10px;font-family:var(--mono);font-size:12px}
.sl-tgains .good{color:var(--good)}.sl-tgains .mute{color:var(--mute)}

.sl-lhead{display:flex;align-items:center;gap:12px;padding:0 14px 6px;font-family:var(--disp);font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--mute)}
.sl-lhead .sl-lname{font-weight:600}
.sl-lcol{font-family:var(--mono);font-size:13px;width:56px;text-align:right;flex-shrink:0}
.sl-lhead .sl-lcol{font-family:var(--disp);font-size:10.5px}
.sl-lcol.strong{color:var(--chalk);font-weight:600}
.sl-lcol.dimmed{color:var(--mute)}
.sl-lcol.up{color:var(--good)}.sl-lcol.down{color:var(--bad)}
.sl-cutline{display:flex;align-items:center;gap:10px;margin:5px 0;color:var(--leather);font-family:var(--disp);font-size:10.5px;letter-spacing:.18em;text-transform:uppercase}
.sl-cutline:before,.sl-cutline:after{content:"";flex:1;height:1px;background:var(--leather);opacity:.45}
.sl-lrow{display:flex;align-items:center;gap:12px;background:var(--raise);border-radius:6px;padding:10px 14px}
.sl-lrow.me{background:var(--raise2);box-shadow:inset 3px 0 0 var(--leather)}
.sl-lrank{font-family:var(--mono);font-size:12px;color:var(--mute);width:20px;flex-shrink:0}
.sl-lname{font-size:14px;font-weight:500;flex:1;min-width:0;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.sl-lname em{font-style:normal;font-family:var(--disp);font-size:10px;letter-spacing:.1em;text-transform:uppercase;background:var(--leather);color:#11181C;padding:1px 5px;border-radius:3px}
.sl-lname i{font-style:normal;font-size:11.5px;color:var(--mute)}
.sl-lrec{font-family:var(--mono);font-size:12px;color:var(--mute);width:42px;text-align:right;flex-shrink:0}
.sl-lbar{width:110px;height:5px;background:var(--pitch);border-radius:3px;overflow:hidden;flex-shrink:0}
.sl-lbar i{display:block;height:100%;background:var(--leather);border-radius:3px}

.sl-byerow{display:flex;align-items:center;gap:12px;background:var(--raise);border-left:3px solid var(--line);border-radius:0 6px 6px 0;padding:10px 14px}
.sl-byerow.mid{border-left-color:var(--warn)}
.sl-byerow.sev{border-left-color:var(--bad);background:#1E1614}
.sl-byerow.now{box-shadow:inset 0 0 0 1px var(--leather)}
.sl-byerow.past{opacity:.45}
.sl-byewk{font-family:var(--disp);font-weight:600;font-size:13px;width:58px;flex-shrink:0;display:flex;align-items:center;gap:5px}
.sl-byewk em{font-style:normal;font-size:8.5px;letter-spacing:.08em;background:var(--bad);color:#11181C;padding:1px 4px;border-radius:3px}
.sl-byechips{flex:1;display:flex;flex-wrap:wrap;gap:5px;min-width:0}
.sl-byechip{font-size:12px;background:var(--raise2);border-left:3px solid var(--line);border-radius:0 4px 4px 0;padding:3px 8px;color:var(--mute);white-space:nowrap}
.sl-byechip.start{color:var(--chalk);font-weight:500}
.sl-byechip i{font-style:normal;font-size:10px;color:var(--mute);margin-left:5px}
.sl-byecount{font-family:var(--mono);font-size:15px;font-weight:600;text-align:right;flex-shrink:0;width:74px}
.sl-byecount i{display:block;font-style:normal;font-size:9.5px;color:var(--mute);font-weight:400;letter-spacing:.02em}
.sl-byecount.warn{color:var(--warn)}.sl-byecount.bad{color:var(--bad)}
.sl-inj.bye{background:#1D2C33;color:#7FC4E8}
.sl-prow.bye{opacity:.6}
.sl-schedrow{display:flex;align-items:center;gap:12px;background:var(--raise);border:1px solid transparent;border-radius:6px;padding:10px 14px;width:100%;cursor:pointer;font-family:var(--body);color:var(--chalk);text-align:left}
.sl-schedrow:hover{border-color:var(--mute)}
.sl-schedrow.now{box-shadow:inset 3px 0 0 var(--leather)}
.sl-schedwk{font-family:var(--disp);font-weight:600;font-size:13px;width:56px;flex-shrink:0;display:flex;align-items:center;gap:6px}
.sl-schedwk em{font-style:normal;font-family:var(--disp);font-size:9px;letter-spacing:.08em;text-transform:uppercase;background:var(--leather);color:#11181C;padding:1px 5px;border-radius:3px}
.sl-schedopp{font-size:13.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sl-schedtag{font-family:var(--disp);font-size:11px;letter-spacing:.06em;color:var(--mute);width:70px;flex-shrink:0}
.sl-schedtag.good{color:var(--good)}.sl-schedtag.bad{color:var(--bad)}

.sl-scoutview{display:flex;flex-direction:column;min-height:calc(100vh - 70px)}
.sl-presets{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px}
.sl-presets button{background:var(--raise);border:1px solid var(--line);color:var(--mute);padding:8px 13px;border-radius:20px;font-size:13px;cursor:pointer;text-align:left;font-family:var(--body)}
.sl-presets button:hover{color:var(--chalk);border-color:var(--mute)}
.sl-chat{flex:1;display:flex;flex-direction:column;gap:10px;margin-bottom:14px}
.sl-msg{max-width:88%;border-radius:10px;padding:11px 14px;font-size:14px;line-height:1.6}
.sl-msg p{margin:0 0 8px}.sl-msg p:last-child{margin:0}
.sl-msg.user{align-self:flex-end;background:var(--raise2);border:1px solid var(--line)}
.sl-msg.ai{align-self:flex-start;background:var(--raise);border-left:3px solid var(--leather)}
.sl-msg.busy{display:flex;gap:5px;align-items:center;padding:15px}
.sl-msg.busy span{width:6px;height:6px;border-radius:50%;background:var(--mute);animation:blink 1.2s infinite}
.sl-msg.busy span:nth-child(2){animation-delay:.2s}.sl-msg.busy span:nth-child(3){animation-delay:.4s}
@keyframes blink{0%,100%{opacity:.25}50%{opacity:1}}
.sl-ask{display:flex;gap:8px;position:sticky;bottom:0;background:var(--pitch);padding:10px 0 0}

.sl-empty{background:var(--raise);border:1px dashed var(--line);border-radius:9px;padding:22px;text-align:center}
.sl-empty strong{display:block;font-family:var(--disp);font-size:17px;margin-bottom:6px}
.sl-empty p{color:var(--mute);font-size:13.5px;margin:0 auto;line-height:1.6;max-width:54ch}

@media(max-width:720px){
  .sl-app{flex-direction:column}
  .sl-rail{width:100%;flex-direction:row;overflow-x:auto;padding:8px;gap:4px;border-right:0;border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
  .sl-raillogo{display:none}
  .sl-railbtn{flex-direction:column;gap:4px;font-size:11px;padding:7px 11px;white-space:nowrap;width:auto}
  .sl-view{padding:18px 14px 50px}
  .sl-head h1{font-size:26px}
  .sl-select{font-size:18px}
  .sl-lbar{display:none}
  .sl-scoreline strong{font-size:22px}
  .sl-tbody{flex-direction:column;align-items:stretch;gap:8px}
  .sl-swap{transform:rotate(90deg);align-self:center;margin-top:0}
  .sl-half .sl-sname{max-width:82px}
  .sl-msg{max-width:96%}
  .sl-top{gap:10px}
  .sl-topR{width:100%;justify-content:space-between}
  .sl-schedopp{max-width:120px}
  .sl-lhead{display:none}
  .sl-lcol{width:46px;font-size:12px}
  .sl-byerow{flex-wrap:wrap}
  .sl-byechips{order:3;width:100%;flex-basis:100%}
  .sl-byecount{margin-left:auto}
}
`;
