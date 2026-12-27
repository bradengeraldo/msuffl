// ===================== SEASON STATS SYNC FROM ESPN (commissioner) =====================
// In-browser port of tools/espn_sync.py: rebuilds historyData.js (archive, all-time, H2H,
// Fun Stats, bench) from the Data/ season files on the site + the current season fresh
// from ESPN, previews the changes, and commits the files to GitHub when the commissioner
// clicks Save. The core build is pure (no DOM, no network) so it can be checked against
// the Python script in Node.
(function (root) {
  'use strict';
  const LEAGUE_ID = 177640, FIRST_YEAR = 2011, PUBLIC_FROM = 2023;
  const API = y => `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${y}/segments/0/leagues/${LEAGUE_ID}`;
  const RAW_VIEWS = ['mTeam', 'mMatchupScore', 'mSettings', 'mStandings', 'mStatus'];
  const SLOT_BE = 20, SLOT_IR = 21;

  // Python's round(): correctly rounded, exact halves go to the even digit.
  function pyRound(x, nd) {
    if (typeof x !== 'number' || !isFinite(x)) return x;
    if (Number.isInteger(x)) return x;
    const p = Math.pow(10, nd);
    if (Number.isInteger(x * 1024)) {          // only dyadic values can be exact ties
      const m = x * p, f = Math.floor(m);
      if (m - f === 0.5) return (f % 2 === 0 ? f : f + 1) / p;
    }
    return Number(x.toFixed(nd));
  }
  const ownersOf = t => [t.owner].concat(t.coOwners || []);
  const resOf = (win, side) => win === 'TIE' ? 't' : (win === side ? 'w' : 'l');
  const byKey = (key, rev) => (a, b) => rev ? b[key] - a[key] : a[key] - b[key];
  const top = (rows, key, rev = true, n = 10) => rows.slice().sort(byKey(key, rev)).slice(0, n);
  const tupleCmp = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };

  // ---------------------------------------------------------------- season build
  function teamName(t) { return t.name ? t.name.trim() : `${t.location || ''} ${t.nickname || ''}`.trim(); }
  function games(raw, tier) {
    const periods = (raw.settings.scheduleSettings || {}).matchupPeriods || {};
    const out = [];
    (raw.schedule || []).forEach(m => {
      if ((m.playoffTierType || 'NONE') !== tier || !m.away || !m.home) return;
      if (m.winner == null || m.winner === 'UNDECIDED') return;
      if (tier !== 'NONE' && (periods[String(m.matchupPeriodId)] || [1]).length > 1) return;
      out.push([m.matchupPeriodId, m.home.teamId, m.home.totalPoints || 0, m.away.teamId, m.away.totalPoints || 0, m.winner]);
    });
    return out;
  }
  const regGames = raw => games(raw, 'NONE');
  const playoffGames = raw => games(raw, 'WINNERS_BRACKET');

  function buildSeason(year, raw, owners) {
    const ss = raw.settings.scheduleSettings;
    const complete = raw.teams.every(t => (t.rankCalculatedFinal || 0) > 0);
    const pcount = ss.playoffTeamCount != null ? ss.playoffTeamCount : (year >= 2015 ? 6 : 4);
    const rec = {}; const R = id => rec[id] || (rec[id] = {w: 0, l: 0, t: 0, pf: 0, pa: 0});
    const gl = regGames(raw);
    gl.forEach(([wk, h, hp, a, ap, win]) => {
      R(h).pf += hp; R(h).pa += ap; R(a).pf += ap; R(a).pa += hp;
      if (win === 'HOME') { R(h).w++; R(a).l++; } else if (win === 'AWAY') { R(a).w++; R(h).l++; } else { R(h).t++; R(a).t++; }
    });
    const teams = raw.teams.slice().sort((a, b) => a.id - b.id).map(t => {
      const o = owners[String(year)][String(t.id)]; const r = R(t.id);
      const row = {tid: t.id, name: teamName(t), abbrev: t.abbrev || '', w: r.w, l: r.l, t: r.t,
        pf: pyRound(r.pf, 2), pa: pyRound(r.pa, 2), finalRank: t.rankCalculatedFinal || 0, seed: t.playoffSeed || 0,
        owner: o.owner, madePlayoffs: complete && 0 < (t.playoffSeed || 99) && (t.playoffSeed || 99) <= pcount,
        division: t.divisionId != null ? t.divisionId : 0};
      if (o.coOwners && o.coOwners.length) row.coOwners = o.coOwners;
      return row;
    });
    const season = {teams, leagueName: raw.settings.name || 'MSU Fantasy Football League',
      divisions: Object.fromEntries((ss.divisions || []).map(d => [String(d.id), d.name])), complete, regWeeks: ss.matchupPeriodCount};
    if (!complete) season.throughWeek = gl.reduce((m, g) => Math.max(m, g[0]), 0);
    return [season, gl];
  }

  function divisionWinners(season) {
    const by = new Map();
    season.teams.forEach(t => { if (!by.has(t.division)) by.set(t.division, []); by.get(t.division).push(t); });
    const key = t => [(t.w + 0.5 * t.t) / Math.max(1, t.w + t.l + t.t), t.pf];
    return [...by.values()].map(ts => ts.reduce((best, t) => tupleCmp(key(t), key(best)) > 0 ? t : best));
  }

  // ---------------------------------------------------------------- aggregates
  function buildHistory(seasons, gamesBy) {
    const years = Object.keys(seasons).map(Number).sort((a, b) => a - b);
    const ostats = {}; const h2h = {}; const divYears = {};
    years.forEach(y => {
      const s = seasons[y]; const byid = Object.fromEntries(s.teams.map(t => [t.tid, t]));
      s.teams.forEach(t => ownersOf(t).forEach(o => {
        const st = ostats[o] || (ostats[o] = {titles: 0, playoffs: 0, w: 0, l: 0, t: 0, pf: 0, pa: 0, seasons_played: 0, best_finish: 99});
        st.w += t.w; st.l += t.l; st.t += t.t; st.pf += t.pf; st.pa += t.pa; st.seasons_played++;
        if (s.complete) { st.titles += t.finalRank === 1 ? 1 : 0; st.playoffs += t.madePlayoffs ? 1 : 0; st.best_finish = Math.min(st.best_finish, t.finalRank); }
      }));
      if (s.complete) divisionWinners(s).forEach(t => ownersOf(t).forEach(o => (divYears[o] = divYears[o] || []).push(y)));
      gamesBy[y].forEach(([wk, h, hp, a, ap, win]) => {
        [[h, hp, a, ap, resOf(win, 'HOME')], [a, ap, h, hp, resOf(win, 'AWAY')]].forEach(([me, mp, opp, op, res]) => {
          ownersOf(byid[me]).forEach(o1 => ownersOf(byid[opp]).forEach(o2 => {
            if (o1 === o2) return;
            const r = ((h2h[o1] = h2h[o1] || {})[o2] = h2h[o1][o2] || {w: 0, l: 0, t: 0, pf: 0, pa: 0});
            r[res]++; r.pf += mp; r.pa += op;
          }));
        });
      });
    });
    Object.values(ostats).forEach(st => {
      const g = st.w + st.l + st.t;
      st.wpct = g ? pyRound((st.w + 0.5 * st.t) / g, 3) : 0;
      st.pf = pyRound(st.pf, 1); st.pa = pyRound(st.pa, 1);
      if (st.best_finish === 99) st.best_finish = null;
    });
    Object.values(h2h).forEach(opps => Object.values(opps).forEach(r => { r.pf = pyRound(r.pf, 2); r.pa = pyRound(r.pa, 2); }));
    const latest = seasons[years[years.length - 1]];
    const current = [...new Set(latest.teams.flatMap(ownersOf))].sort();
    const dty = {}; Object.keys(divYears).sort().forEach(o => { dty[o] = divYears[o]; });
    return {years, currentOwners: current, seasons: Object.fromEntries(years.map(y => [String(y), seasons[y]])),
      ownerStats: ostats, h2h, divisionTitleYears: dty};
  }

  // ---------------------------------------------------------------- fun stats
  function funStats(seasons, gamesBy, playoffsBy, bench) {
    const years = Object.keys(gamesBy).map(Number).sort((a, b) => a - b);
    const label = (y, tid) => { const t = seasons[y].teams.find(t => t.tid === tid); return {year: y, team: t.name, owner: ownersOf(t).join(' & ')}; };
    const luckSeasons = [];
    years.forEach(y => {
      const weeks = new Map();
      gamesBy[y].forEach(([wk, h, hp, a, ap]) => { if (!weeks.has(wk)) weeks.set(wk, new Map()); weeks.get(wk).set(h, hp); weeks.get(wk).set(a, ap); });
      const ap = {};
      weeks.forEach(sc => sc.forEach((pts, tid) => sc.forEach((opts, oid) => {
        if (oid === tid) return; const r = ap[tid] || (ap[tid] = [0, 0, 0]);
        r[pts > opts ? 0 : pts < opts ? 1 : 2]++;
      })));
      seasons[y].teams.forEach(t => {
        const [w, l, tt] = ap[t.tid] || [0, 0, 0]; const n = w + l + tt; if (!n) return;
        const g = t.w + t.l + t.t; const exp = (w + 0.5 * tt) / n * g;
        luckSeasons.push({...label(y, t.tid), owners: ownersOf(t), w: t.w, l: t.l, t: t.t, apW: w, apL: l, apT: tt,
          apPct: pyRound((w + 0.5 * tt) / n, 3), expW: pyRound(exp, 2), luck: pyRound(t.w + 0.5 * t.t - exp, 2), complete: seasons[y].complete});
      });
    });
    const career = {};
    luckSeasons.forEach(r => r.owners.forEach(o => {
      const c = career[o] || (career[o] = {owner: o, w: 0, l: 0, t: 0, apW: 0, apL: 0, apT: 0, expW: 0, luck: 0});
      ['w', 'l', 't', 'apW', 'apL', 'apT'].forEach(k => { c[k] += r[k]; }); c.expW += r.expW; c.luck += r.luck;
    }));
    Object.values(career).forEach(c => { const n = c.apW + c.apL + c.apT; c.apPct = pyRound((c.apW + 0.5 * c.apT) / n, 3); c.expW = pyRound(c.expW, 1); c.luck = pyRound(c.luck, 1); });

    const teamGames = [], gm = [];
    years.forEach(y => [['reg', gamesBy[y]], ['playoff', playoffsBy[y] || []]].forEach(([kind, gl]) => gl.forEach(([wk, h, hp, a, ap, win]) => {
      [[h, hp, a, ap, resOf(win, 'HOME')], [a, ap, h, hp, resOf(win, 'AWAY')]].forEach(([me, mp, opp, op, res]) =>
        teamGames.push({...label(y, me), week: wk, kind, pts: pyRound(mp, 2), oppPts: pyRound(op, 2), opp: label(y, opp).owner, res: res.toUpperCase()}));
      if (win === 'HOME' || win === 'AWAY') {
        const [wt, lt, wp, lp] = win === 'HOME' ? [h, a, hp, ap] : [a, h, ap, hp];
        gm.push({year: y, week: wk, kind, winner: label(y, wt).owner, winPts: pyRound(wp, 2), loser: label(y, lt).owner, losePts: pyRound(lp, 2), margin: pyRound(wp - lp, 2)});
      }
    })));
    const records = {highScore: top(teamGames, 'pts'), lowScore: top(teamGames.filter(g => g.pts > 0), 'pts', false),
      blowouts: top(gm, 'margin'), closest: top(gm.filter(g => g.margin > 0), 'margin', false),
      highLoss: top(teamGames.filter(g => g.res === 'L'), 'pts'), lowWin: top(teamGames.filter(g => g.res === 'W'), 'pts', false)};

    const done = [];
    Object.keys(seasons).map(Number).sort((a, b) => a - b).forEach(y => {
      const s = seasons[y]; if (!s.complete) return;
      s.teams.forEach(t => { const g = t.w + t.l + t.t; if (g) done.push({...label(y, t.tid), ppg: pyRound(t.pf / g, 2), pf: t.pf, w: t.w, l: t.l, t: t.t}); });
    });

    const byOwner = {};
    years.forEach(y => {
      const byid = Object.fromEntries(seasons[y].teams.map(t => [t.tid, t]));
      gamesBy[y].slice().sort(tupleCmp).forEach(([wk, h, hp, a, ap, win]) =>
        [[h, 'HOME'], [a, 'AWAY']].forEach(([me, side]) => ownersOf(byid[me]).forEach(o => (byOwner[o] = byOwner[o] || []).push([y, wk, resOf(win, side).toUpperCase()]))));
    });
    const streaks = {W: [], L: []}; let active = [];
    Object.entries(byOwner).forEach(([o, seq]) => {
      const best = {W: [0, null, null], L: [0, null, null]}; let i = 0;
      while (i < seq.length) {
        let j = i; while (j + 1 < seq.length && seq[j + 1][2] === seq[i][2]) j++;
        const res = seq[i][2], len = j - i + 1;
        if (best[res] && len > best[res][0]) best[res] = [len, seq[i].slice(0, 2), seq[j].slice(0, 2)];
        if (j === seq.length - 1 && (res === 'W' || res === 'L')) active.push({owner: o, res, len});
        i = j + 1;
      }
      ['W', 'L'].forEach(res => { const [n, s, e] = best[res]; if (n) streaks[res].push({owner: o, len: n, from: s, to: e}); });
    });
    const latest = seasons[Math.max(...Object.keys(seasons).map(Number))];
    const cur = new Set(latest.teams.flatMap(ownersOf));
    active = active.filter(a => cur.has(a.owner));
    return {luckSeasons: luckSeasons.map(({owners, ...r}) => r),
      luckCareer: Object.values(career).sort((a, b) => b.luck - a.luck), games: records,
      seasons: {bestPpg: top(done, 'ppg', true, 5), worstPpg: top(done, 'ppg', false, 5)},
      streaks: {win: streaks.W.sort((a, b) => b.len - a.len).slice(0, 10), loss: streaks.L.sort((a, b) => b.len - a.len).slice(0, 10),
        active: active.sort((a, b) => b.len - a.len)}, bench};
  }

  // ---------------------------------------------------------------- bench
  function summarizeBench(benchRaw, seasons) {
    const per = new Map(); const weeksOut = [];
    const P = k => { if (!per.has(k)) per.set(k, {left: 0, actual: 0, optimal: 0, weeks: 0, flips: 0}); return per.get(k); };
    Object.keys(benchRaw).map(Number).sort((a, b) => a - b).forEach(y => {
      const byid = Object.fromEntries(seasons[y].teams.map(t => [t.tid, t]));
      Object.keys(benchRaw[y]).sort((a, b) => a - b).forEach(wk => {
        if (+wk > (seasons[y].regWeeks || 99)) return;
        benchRaw[y][wk].forEach(r => {
          const t = byid[r.tid]; const left = r.optimal - r.actual; const cost = r.score < r.opp && r.opp < r.optimal;
          ownersOf(t).forEach(o => [String(y) + '|' + o, 'all|' + o].forEach(k => {
            const p = P(k); p.left += left; p.actual += r.actual; p.optimal += r.optimal; p.weeks++; p.flips += cost ? 1 : 0;
          }));
          weeksOut.push({year: y, week: +wk, owner: ownersOf(t).join(' & '), team: t.name, left: pyRound(left, 2), score: r.score, opp: r.opp,
            optimal: r.optimal, cost, topBench: r.topBench});
        });
      });
    });
    const byYear = {};
    per.forEach((p, k) => { const [y, o] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
      (byYear[y] = byYear[y] || []).push({owner: o, left: pyRound(p.left, 1), perWeek: pyRound(p.left / p.weeks, 2),
        eff: p.optimal ? pyRound(p.actual / p.optimal, 4) : null, flips: p.flips, weeks: p.weeks}); });
    Object.values(byYear).forEach(rows => rows.sort((a, b) => (b.eff || 0) - (a.eff || 0)));
    return {years: Object.keys(benchRaw).map(Number).sort((a, b) => a - b), byYear,
      worstWeeks: weeksOut.slice().sort((a, b) => b.left - a.left).slice(0, 10),
      costly: weeksOut.filter(w => w.cost).sort((a, b) => b.left - a.left).slice(0, 10)};
  }

  // Best possible lineup: fill the most restrictive slots first, then flex (same as the Python script).
  function optimalPoints(lineup, slotCounts) {
    const players = lineup.filter(p => p.slot !== SLOT_IR);
    const slots = Object.keys(slotCounts).map(Number).filter(s => slotCounts[s] && s !== SLOT_BE && s !== SLOT_IR);
    slots.sort((a, b) => players.filter(p => p.elig.includes(a)).length - players.filter(p => p.elig.includes(b)).length);
    const used = new Set(); let total = 0;
    slots.forEach(slot => { for (let k = 0; k < slotCounts[slot]; k++) {
      const c = players.filter(p => !used.has(p) && p.elig.includes(slot)); if (!c.length) break;
      const best = c.reduce((b, p) => (p.pts > b.pts ? p : b)); used.add(best); total += best.pts;
    } });
    return total;
  }

  // ---------------------------------------------------------------- full build (pure)
  function buildAll({raws, owners, benchRaw}) {
    const warnings = []; let ownersChanged = false;
    owners = JSON.parse(JSON.stringify(owners));
    const years = Object.keys(raws).map(Number).sort((a, b) => a - b);
    years.forEach(y => {
      if (!owners[String(y)]) {
        const prev = owners[String(y - 1)]; if (!prev) throw new Error(`No owners for ${y} in tools/owners.json`);
        owners[String(y)] = JSON.parse(JSON.stringify(prev)); ownersChanged = true;
        warnings.push(`Copied ${y - 1} owners forward to ${y}: check tools/owners.json for ownership changes.`);
      }
      raws[y].teams.forEach(t => { if (!owners[String(y)][String(t.id)]) throw new Error(`Team ${t.id} missing from tools/owners.json for ${y}`); });
    });
    const seasons = {}, gamesBy = {}, playoffsBy = {};
    years.forEach(y => { const [s, g] = buildSeason(y, raws[y], owners); seasons[y] = s; gamesBy[y] = g; playoffsBy[y] = playoffGames(raws[y]); });
    const hist = buildHistory(seasons, gamesBy);
    const bRaw = {}; Object.keys(benchRaw || {}).forEach(y => { if (seasons[y]) bRaw[y] = benchRaw[y]; });
    const bench = Object.keys(bRaw).length ? summarizeBench(bRaw, seasons) : null;
    const fun = funStats(seasons, gamesBy, playoffsBy, bench);
    return {hist, fun, owners, ownersChanged, warnings, base: makeBase(seasons, gamesBy, playoffsBy, bRaw, owners),
      gamesCount: Object.values(gamesBy).reduce((n, g) => n + g.length, 0)};
  }

  // ---------------------------------------------------------------- static base + live season
  // historyBase.json = every FINISHED season, already built (standings, games, playoff games,
  // lineup weeks). The page fetches only the newer season(s) from ESPN and rebuilds on top.
  function makeBase(seasons, gamesBy, playoffsBy, benchRaw, owners) {
    const ys = Object.keys(seasons).map(Number).sort((a, b) => a - b);
    const done = [];
    for (const y of ys) { if (!seasons[y].complete) break; done.push(y); }   // finished seasons, oldest first, no gaps
    const maxYear = done.length ? done[done.length - 1] : 0;
    const pick = (o, list) => Object.fromEntries(list.filter(y => o && o[y] != null).map(y => [String(y), o[y]]));
    const later = ys.filter(y => y > maxYear);
    return {maxYear, seasons: pick(seasons, done), games: pick(gamesBy, done), playoffs: pick(playoffsBy, done),
      bench: pick(benchRaw, done), benchSeed: pick(benchRaw, later),
      owners: Object.fromEntries(Object.entries(owners).filter(([y, m]) => /^\d+$/.test(y) && +y >= maxYear && m && typeof m === 'object'))};
  }

  function buildFromBase(base, liveRaws, liveBench) {
    const owners = JSON.parse(JSON.stringify(base.owners || {}));
    const seasons = {}, gamesBy = {}, playoffsBy = {};
    Object.keys(base.seasons).forEach(y => { seasons[y] = base.seasons[y]; gamesBy[y] = base.games[y]; playoffsBy[y] = (base.playoffs || {})[y] || []; });
    Object.keys(liveRaws || {}).map(Number).sort((a, b) => a - b).forEach(y => {
      if (!owners[String(y)]) {
        const prev = owners[String(y - 1)]; if (!prev) throw new Error(`No owners for ${y}`);
        owners[String(y)] = JSON.parse(JSON.stringify(prev));
      }
      liveRaws[y].teams.forEach(t => { if (!owners[String(y)][String(t.id)]) throw new Error(`Team ${t.id} has no owner for ${y}`); });
      const [s, g] = buildSeason(y, liveRaws[y], owners); seasons[y] = s; gamesBy[y] = g; playoffsBy[y] = playoffGames(liveRaws[y]);
    });
    const bRaw = Object.assign({}, base.bench || {});
    Object.entries(liveBench || {}).forEach(([y, c]) => { if (seasons[y] && Object.keys(c).length) bRaw[y] = c; });
    const hist = buildHistory(seasons, gamesBy);
    const bench = Object.keys(bRaw).length ? summarizeBench(bRaw, seasons) : null;
    return {hist, fun: funStats(seasons, gamesBy, playoffsBy, bench)};
  }

  function renderFile(hist, fun, stamp) {
    return `// GENERATED by the site's "Sync from ESPN" button on ${stamp} from ESPN league ${LEAGUE_ID}. Do not edit by hand:\n` +
      `// fix ownership in tools/owners.json and sync again (or run tools/espn_sync.py).\n` +
      `const HISTORY_SYNCED_AT = ${JSON.stringify(stamp)};\n` +
      `const HISTORY_DATA = ${JSON.stringify(hist)};\n` +
      `const FUN_STATS = ${JSON.stringify(fun)};\n`;
  }

  // ---------------------------------------------------------------- network (browser or Node 18+)
  const getJSON = async (url, opts) => { const r = await fetch(url, opts); if (!r.ok) throw new Error(`${r.status} for ${url.split('?')[0]}`); return r.json(); };

  async function fetchSeason(year) {
    const raw = await getJSON(API(year) + '?' + RAW_VIEWS.map(v => 'view=' + v).join('&'));
    return Array.isArray(raw) ? raw[0] : raw;
  }

  async function fetchBenchWeek(year, wk, slotCounts) {
    const headers = {'x-fantasy-filter': JSON.stringify({schedule: {filterMatchupPeriodIds: {value: [wk]}}})};
    const j = await getJSON(API(year) + `?view=mMatchupScore&view=mScoreboard&scoringPeriodId=${wk}`, {headers});
    const rows = [];
    (j.schedule || []).filter(m => m.matchupPeriodId === wk && m.home && m.away).forEach(m => {
      const side = (me, op) => {
        const ro = me.rosterForCurrentScoringPeriod || me.rosterForMatchupPeriod || {entries: []};
        const lineup = (ro.entries || []).map(e => {
          const pl = e.playerPoolEntry.player;
          const st = (pl.stats || []).find(s => s.scoringPeriodId === wk && s.statSourceId === 0);
          return {name: pl.fullName, slot: e.lineupSlotId, elig: pl.eligibleSlots || [],
            pts: st ? (st.appliedTotal || 0) : 0};   // same as espn-api: that week's actual stats, else 0
        });
        const actual = lineup.filter(p => p.slot !== SLOT_BE && p.slot !== SLOT_IR).reduce((s, p) => s + p.pts, 0);
        const opt = Math.max(optimalPoints(lineup, slotCounts), actual);
        const bench = lineup.filter(p => p.slot === SLOT_BE);
        const tb = bench.length ? bench.reduce((b, p) => (p.pts > b.pts ? p : b)) : null;
        const total = x => pyRound(x.totalPointsLive != null ? x.totalPointsLive : (x.totalPoints || 0), 2);
        rows.push({tid: me.teamId, actual: pyRound(actual, 2), optimal: pyRound(opt, 2), score: total(me),
          opp: total(op), topBench: tb ? {name: tb.name, pts: pyRound(tb.pts, 2)} : null});
      };
      side(m.home, m.away); side(m.away, m.home);
    });
    return rows;
  }

  function currentSeason(d = new Date()) { return d.getMonth() + 1 >= 8 ? d.getFullYear() : d.getFullYear() - 1; }

  // Gather everything and build. `local(path)` reads a site file (Data/..., tools/owners.json) or returns null.
  async function gather(local, log = () => {}) {
    const cur = currentSeason(); const raws = {}; const changedFiles = {};
    for (let y = FIRST_YEAR; y <= cur; y++) {
      let raw = null;
      if (y === cur) {
        try { raw = await fetchSeason(y); changedFiles[`Data/msuffl_${y}.json`] = JSON.stringify(raw); log(`Fetched ${y} from ESPN`); }
        catch (e) { log(`Could not fetch ${y} from ESPN (${e.message}); using the saved copy`); }
      }
      if (!raw) { const r = await local(`Data/msuffl_${y}.json`); raw = Array.isArray(r) ? r[0] : r; }
      if (!raw || !raw.schedule) continue;
      if (!regGames(raw).length) { log(`${y}: no completed games yet, left off`); delete changedFiles[`Data/msuffl_${y}.json`]; continue; }
      raws[y] = raw;
    }
    const owners = await local('tools/owners.json');
    if (!owners) throw new Error('tools/owners.json is missing on the site. Upload the tools folder.');
    // Bench: saved weeks from Data/, plus any new completed weeks of public seasons from ESPN.
    const benchRaw = {};
    for (const y of Object.keys(raws).map(Number).filter(y => y >= 2019)) {
      const cache = (await local(`Data/bench_${y}.json`)) || {};
      if (y >= PUBLIC_FROM) {
        const ss = raws[y].settings.scheduleSettings; const complete = raws[y].teams.every(t => (t.rankCalculatedFinal || 0) > 0);
        const thru = complete ? ss.matchupPeriodCount : regGames(raws[y]).reduce((m, g) => Math.max(m, g[0]), 0);
        const missing = []; for (let wk = 1; wk <= thru; wk++) if (!cache[String(wk)]) missing.push(wk);
        if (missing.length) {
          const slotCounts = raws[y].settings.rosterSettings.lineupSlotCounts;
          for (const wk of missing) { cache[String(wk)] = await fetchBenchWeek(y, wk, slotCounts); log(`Lineups ${y} week ${wk}`); }
          changedFiles[`Data/bench_${y}.json`] = JSON.stringify(cache);
        }
      }
      if (Object.keys(cache).length) benchRaw[y] = cache;
    }
    const built = buildAll({raws, owners, benchRaw});
    if (built.ownersChanged) changedFiles['tools/owners.json'] = JSON.stringify(built.owners, null, 1);
    return {...built, changedFiles, season: cur};
  }

  // Lineup weeks for a season newer than the base: saved weeks are reused only when every
  // team's score in them matches the final score in the ESPN schedule (so a week saved
  // mid-Monday-night is fetched again); fully decided weeks go to `keep` for caching.
  async function liveBenchFor(y, raw, seed, fetchWeek) {
    const complete = raw.teams.every(t => (t.rankCalculatedFinal || 0) > 0);
    const gl = regGames(raw), ss = raw.settings.scheduleSettings;
    const thru = complete ? ss.matchupPeriodCount : gl.reduce((m, g) => Math.max(m, g[0]), 0);
    const score = {}, decided = {};
    gl.forEach(([wk, h, hp, a, ap]) => { score[wk + ':' + h] = hp; score[wk + ':' + a] = ap; decided[wk] = (decided[wk] || 0) + 1; });
    const full = wk => decided[wk] * 2 >= raw.teams.length;
    const ok = (wk, rows) => full(wk) && Array.isArray(rows) && rows.length >= raw.teams.length &&
      rows.every(r => score[wk + ':' + r.tid] != null && Math.abs(score[wk + ':' + r.tid] - r.score) < 0.011);
    const cache = {}, keep = {};
    for (let wk = 1; wk <= thru; wk++) {
      const have = (seed || {})[String(wk)];
      if (ok(wk, have)) { cache[String(wk)] = have; keep[String(wk)] = have; continue; }
      const rows = await fetchWeek(y, wk, raw.settings.rosterSettings.lineupSlotCounts);
      cache[String(wk)] = rows; if (ok(wk, rows)) keep[String(wk)] = rows;
    }
    return {cache, keep};
  }

  const api = {pyRound, buildSeason, buildHistory, funStats, summarizeBench, optimalPoints, buildAll, renderFile,
    makeBase, buildFromBase, liveBenchFor,
    fetchSeason, fetchBenchWeek, gather, currentSeason, regGames};
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ================================================================ browser UI
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const siteFile = async path => { try { const r = await fetch(path + '?t=' + Date.now()); return r.ok ? r.json() : null; } catch (e) { return null; } };
  const stampNow = () => new Date().toLocaleString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'});

  function whatsNew(oldF, newF, oldH, newH, season) {
    const items = [];
    const key = g => [g.year, g.week, g.kind, g.owner || g.winner, g.pts != null ? g.pts : g.margin].join('|');
    const names = {highScore: 'Highest single-week scores', lowScore: 'Lowest single-week scores', blowouts: 'Biggest blowouts',
      closest: 'Closest games', highLoss: 'Highest score in a loss', lowWin: 'Lowest score in a win'};
    Object.keys(names).forEach(k => {
      const had = new Set(((oldF && oldF.games && oldF.games[k]) || []).map(key));
      (newF.games[k] || []).forEach((g, i) => { if (!had.has(key(g))) items.push(`${names[k]} #${i + 1}: ${g.owner || g.winner} ${g.pts != null ? g.pts : g.margin} (${g.year} wk ${g.week})`); });
    });
    const s0 = oldH && oldH.seasons[String(season)], s1 = newH.seasons[String(season)];
    if (s1 && s1.complete && !(s0 && s0.complete)) {
      const ch = s1.teams.find(t => t.finalRank === 1); if (ch) items.unshift(`${season} is final: ${ch.name} (${ownersOf(ch).join(' & ')}) won the title`);
    }
    return items;
  }

  // League history preview: returns HTML for the stats part of the combined window.
  function statsPreview(G) {
    // compare against what's SAVED on the site, not the live numbers already on screen
    const saved = root.__HISTORY_SAVED;
    const oldH = saved ? saved.hist : typeof HISTORY_DATA !== 'undefined' ? HISTORY_DATA : null;
    const oldF = saved ? saved.fun : typeof FUN_STATS !== 'undefined' ? FUN_STATS : null;
    const s1 = G.hist.seasons[String(G.season)], s0 = oldH && oldH.seasons[String(G.season)];
    const thru = s => !s ? 0 : (s.complete ? s.regWeeks : s.throughWeek);
    const oldGames = oldH ? Object.values(oldH.seasons).reduce((n, s) => n + s.teams.reduce((m, t) => m + t.w + t.l + t.t, 0), 0) / 2 : 0;
    const news = whatsNew(oldF, G.fun, oldH, G.hist, G.season);
    const wk = f => f && f.bench ? (f.bench.byYear.all || []).reduce((n, r) => n + r.weeks, 0) : 0;
    G.unchanged = !!oldH && JSON.stringify(oldH) === JSON.stringify(G.hist) && JSON.stringify(oldF) === JSON.stringify(G.fun);
    // Safety: never publish a build that would drop seasons the site already shows
    // (e.g. the Data/ folder missing or incomplete on the site).
    const lost = oldH ? oldH.years.filter(y => !G.hist.years.includes(y)) : [];
    G.blocked = lost.length ? `This would remove ${lost.length} season${lost.length > 1 ? 's' : ''} from League History (${lost.join(', ')}): their files in the Data folder aren't on the site. Upload the Data folder to GitHub, then sync again. League history will not be saved.` : '';
    const standings = s1 ? s1.teams.slice().sort((a, b) => (b.w + 0.5 * b.t) - (a.w + 0.5 * a.t) || b.pf - a.pf) : [];
    const prev = s0 ? Object.fromEntries(s0.teams.map(t => [t.tid, t])) : {};
    return `
      <p class="rs-muted">${G.season}: ${s1 ? (s1.complete ? 'final' : `regular season through week ${thru(s1)}`) : 'no games yet'} (the site shows ${s0 ? (s0.complete ? 'final' : `through week ${thru(s0)}`) : 'no games yet'}).
        Updates By Year, All-Time, Head-to-Head, division titles, Legacy and Fun Stats.</p>
      <div class="rs-stats">
        <div><b>+${Math.max(0, G.gamesCount - oldGames)}</b><span>new games</span></div>
        <div><b>+${Math.max(0, wk(G.fun) - wk(oldF))}</b><span>new lineup weeks</span></div>
        <div><b>${news.length}</b><span>new record entries</span></div>
      </div>
      ${G.blocked ? `<div class="rs-issues" style="border-color:var(--red)"><b>Not safe to save</b><p class="rs-muted">${esc(G.blocked)}</p></div>` : ''}
      ${G.warnings.length ? `<div class="rs-issues"><b>Check</b><ul>${G.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      ${G.unchanged ? `<p class="rs-muted"><b>No new results since the last stats sync.</b></p>` : ''}
      <details ${news.length ? 'open' : ''}><summary>What's new (${news.length})</summary>${news.length ? `<ul>${news.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '<p class="rs-muted">No new entries in the record lists.</p>'}</details>
      ${s1 ? `<div class="rs-teamhead" style="margin-top:12px"><b>${G.season} standings</b><span>regular season</span></div>
      <div class="table-scroll"><table class="roster-table rs-table"><thead><tr><th>Team</th><th>Owner</th><th>W-L</th><th>PF</th><th>PA</th><th class="rs-hide-s">Change</th></tr></thead><tbody>
        ${standings.map(t => { const p = prev[t.tid]; const dw = p ? t.w - p.w : t.w, dl = p ? t.l - p.l : t.l;
          return `<tr><td class="player-name">${esc(t.name)}</td><td class="rs-how">${esc(ownersOf(t).join(' & '))}</td><td class="val-mono">${t.w}-${t.l}${t.t ? '-' + t.t : ''}</td>
          <td class="val-mono">${t.pf.toFixed(1)}</td><td class="val-mono">${t.pa.toFixed(1)}</td><td class="rs-how rs-hide-s">${dw || dl ? `+${dw}-${dl}` : '—'}</td></tr>`; }).join('')}
      </tbody></table></div>` : ''}`;
  }

  // The window carries its own styling, so it always opens as a pop-up above everything,
  // even if a stale styles.css is cached or deployed.
  function ensureStyles() {
    if (document.getElementById('espn-sync-styles')) return;
    const st = document.createElement('style'); st.id = 'espn-sync-styles';
    st.textContent = `.rs-overlay{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.7);display:flex;align-items:flex-start;justify-content:center;padding:4vh 12px;overflow-y:auto}
.rs-modal{width:min(1000px,100%);background:var(--surface,#111614);border:1px solid var(--border-bright,rgba(0,201,107,.4));border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.5);color:var(--text,#e8efe9)}
.rs-body{padding:20px 22px}
.rs-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
.rs-head h2,.rs-body>h2{font-family:'Bebas Neue',sans-serif;font-weight:400;font-size:2rem;letter-spacing:.04em;margin:0}
.rs-close{background:none;border:1px solid var(--border,rgba(0,201,107,.15));color:var(--muted,#7a8c7d);border-radius:8px;width:36px;height:36px;cursor:pointer;flex:none}
.rs-muted{color:var(--muted,#7a8c7d);font-size:.85rem}
.rs-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin:14px 0}
.rs-stats div{background:var(--surface2,#181e1b);border:1px solid var(--border,rgba(0,201,107,.15));border-radius:10px;padding:8px 12px}
.rs-stats b{display:block;font-family:'DM Mono',monospace;font-size:1.3rem;color:var(--green,#00C96B)}
.rs-stats span{color:var(--muted,#7a8c7d);font-size:.75rem}
.rs-issues{border:1px solid var(--yellow,#ffd84d);border-radius:10px;padding:10px 14px;margin-bottom:10px}
.rs-body details{border-top:1px solid var(--border,rgba(0,201,107,.15));padding:8px 0;font-size:.9rem}
.rs-body summary{cursor:pointer;font-weight:600}
.rs-body ul{margin:6px 0 0;padding-left:20px}
.rs-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0 10px}
.rs-tab{background:var(--surface2,#181e1b);border:1px solid var(--border,rgba(0,201,107,.15));color:var(--muted,#7a8c7d);border-radius:7px;padding:6px 10px;font:600 .8rem 'DM Sans',sans-serif;cursor:pointer}
.rs-tab.on{color:var(--green,#00C96B);border-color:var(--green,#00C96B);background:var(--green-glow,rgba(0,201,107,.18))}
.rs-teamhead{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;margin-bottom:8px}
.rs-teamhead span{color:var(--muted,#7a8c7d);font-size:.85rem}
.rs-table .rs-how{color:var(--muted,#7a8c7d);font-size:.8rem}
.rs-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:16px;position:sticky;bottom:0;background:var(--surface,#111614);padding:12px 0 4px;z-index:1}
.comm-toolbar,.comm-toolbar.visible{display:none!important}
@media (max-width:640px){.rs-hide-s{display:none}.rs-body{padding:16px 14px}}`;
    document.head.appendChild(st);
  }

  // Combined commissioner window: rosters + ESPN-derived league history, one Save.
  // Touches only LEAGUE_DATA.rosters (+ its sync stamp), historyData.js and the ESPN cache files in Data/.
  async function open() {
    if (document.querySelector('.rs-overlay')) return;
    ensureStyles();
    const ov = document.createElement('div'); ov.className = 'rs-overlay';
    ov.innerHTML = `<div class="rs-modal" role="dialog" aria-label="Sync from ESPN"><div class="rs-body"><h2>Sync from ESPN</h2><p class="rs-muted" id="es-log">Loading rosters, transactions and results from ESPN…</p></div></div>`;
    document.body.appendChild(ov);
    const body = ov.querySelector('.rs-body'); const close = () => ov.remove();
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    const [R, H] = await Promise.allSettled([
      window.RosterSync ? window.RosterSync.compute() : Promise.reject(new Error('Roster sync not loaded')),
      gather(siteFile, m => { const el = body.querySelector('#es-log'); if (el) el.textContent = m + '…'; })]);
    const P = R.status === 'fulfilled' ? R.value : null, G = H.status === 'fulfilled' ? H.value : null;
    const rp = P ? window.RosterSync.preview(P) : null;
    const fail = (what, r) => `<div class="rs-issues"><b>${what} couldn't be loaded</b><p class="rs-muted">${esc(r.reason && r.reason.message || r.reason)}</p></div>`;
    body.innerHTML = `
      <div class="rs-head"><div><h2>Sync from ESPN</h2>
        <p class="rs-muted">Updates rosters and the ESPN-derived league history only. Keepers, budgets, trades, drafts, write-ups and rules are not touched. Nothing is saved until you click Save.</p></div>
        <button class="rs-close" id="es-x" aria-label="Close">✕</button></div>
      <div class="rs-tabs" id="es-tabs"><button class="rs-tab on" data-p="r">Rosters</button><button class="rs-tab" data-p="h">League history stats</button></div>
      <div id="es-r">${rp ? rp.html : fail('Rosters', R)}</div>
      <div id="es-h" hidden>${G ? statsPreview(G) : fail('League history stats', H)}</div>
      <div class="rs-actions">
        <button class="comm-btn-save" id="es-save" ${P || G ? '' : 'disabled'}>💾 Save</button>
        <button class="comm-btn-cancel" id="es-cancel">Cancel</button>
        <span class="rs-muted" id="es-status"></span>
      </div>`;
    if (rp) rp.wire(body.querySelector('#es-r'));
    body.querySelector('#es-tabs').addEventListener('click', e => {
      const b = e.target.closest('.rs-tab'); if (!b) return;
      body.querySelectorAll('#es-tabs .rs-tab').forEach(x => x.classList.toggle('on', x === b));
      body.querySelector('#es-r').hidden = b.dataset.p !== 'r'; body.querySelector('#es-h').hidden = b.dataset.p !== 'h';
    });
    body.querySelector('#es-x').onclick = close; body.querySelector('#es-cancel').onclick = close;
    body.querySelector('#es-save').onclick = async () => {
      const btn = body.querySelector('#es-save'), status = body.querySelector('#es-status');
      btn.disabled = true; btn.textContent = 'Saving…';
      const done = [];
      const rOk = P ? await window.RosterSync.save(P, m => { status.textContent = m; }) : null;
      if (rOk === false) { btn.disabled = false; btn.textContent = '💾 Save'; return; }   // nothing saved; message shown
      if (rOk) done.push('Rosters saved: live now.');
      const hOk = G ? await save(G, m => { status.textContent = m; }) : null;
      if (hOk) done.push('League history saved: live in about a minute, once GitHub publishes it.');
      if (hOk === false) { done.push(`League history NOT saved: ${status.textContent.replace(/^Not saved: /, '')}`); }
      body.querySelector('.rs-actions').innerHTML = `<div style="flex:1 1 100%">${done.map(d => `<div>${/NOT/.test(d) ? '⚠' : '<span style="color:var(--green)">✓</span>'} ${esc(d)}</div>`).join('')}</div>
        <button class="comm-btn-save" id="es-reload">Reload page</button><button class="comm-btn-cancel" id="es-done">Close</button>`;
      body.querySelector('#es-reload').onclick = () => location.reload();
      body.querySelector('#es-done').onclick = close;
    };
  }

  async function save(G, report) {
    if (G.blocked) { report('Not saved: ' + G.blocked); return false; }
    const token = window.commMode && window.commMode.getToken && window.commMode.getToken();
    if (!token || !window.commSave || !window.commSave.commitFile) {
      report('Saving needs your GitHub token. Log out (🔓), log back in, and paste it when asked.'); return false;
    }
    const files = Object.assign({}, G.changedFiles, {'historyData.js': renderFile(G.hist, G.fun, stampNow())});
    if (G.base) files['historyBase.json'] = JSON.stringify(G.base);
    const order = Object.keys(files).sort((a, b) => (a === 'historyData.js') - (b === 'historyData.js'));   // data files first
    try {
      for (const path of order) {
        report(`Saving ${path}…`);
        const meta = await fetch(`https://api.github.com/repos/Bradengeraldo/msuffl/contents/${path}`, {
          headers: {'Authorization': `token ${token}`, 'Accept': 'application/vnd.github.v3+json'}});
        if (meta.status === 401) throw new Error('401 Bad credentials');
        const sha = meta.ok ? (await meta.json()).sha : undefined;
        await window.commSave.commitFile(path, files[path], sha, `Commissioner: sync ${G.season} season stats from ESPN (${path})`);
      }
      report('');
      if (window.commSave.showToast) window.commSave.showToast('✓ Season stats saved. Live in about a minute.');
      return true;
    } catch (err) {
      let msg = err.message || String(err);
      if (/401|Bad credentials/.test(msg)) { if (window.commMode.forgetToken) window.commMode.forgetToken(); msg = 'GitHub token invalid or expired. It has been cleared: log out, log back in, and paste a fresh token.'; }
      else if (/403/.test(msg)) msg = 'GitHub token lacks write access to the msuffl repo (needs Contents: Read & write).';
      else if (/409|422/.test(msg)) msg = 'GitHub reported a conflict. Reload the page and try again.';
      report('Not saved: ' + msg);
      if (window.commSave.showToast) window.commSave.showToast('Season stats NOT saved', 'error');
      return false;
    }
  }

  root.injectHistorySyncBar = function () {
    const page = document.getElementById('page-history');
    if (!page || page.querySelector('.hs-editbar')) return;
    const bar = document.createElement('div');
    bar.className = 'comm-page-editbar hs-editbar';
    bar.innerHTML = `<span class="comm-page-editlabel">⚡ Stats</span>
      <button class="comm-btn-save" id="hs-open">⟳ Sync from ESPN</button>
      <span class="rs-muted">Rosters + league history stats · stats last synced: ${esc(typeof HISTORY_SYNCED_AT !== 'undefined' ? HISTORY_SYNCED_AT : 'never')}</span>`;
    const hero = page.querySelector('.history-hero');
    hero ? hero.after(bar) : page.insertBefore(bar, page.firstChild);
    bar.querySelector('#hs-open').addEventListener('click', open);
  };
  // ---------------------------------------------------------------- live season for every visitor
  // Runs once after the page has drawn from the saved historyData.js. Fetches the season(s)
  // newer than historyBase.json from ESPN, rebuilds every League History number, and redraws.
  // Nothing is saved; if anything fails the saved numbers simply stay on screen.
  const LIVE_KEY = 'msuffl_hist_live_v1';
  const lsGet = () => { try { return JSON.parse(localStorage.getItem(LIVE_KEY)) || {}; } catch (e) { return {}; } };
  const lsSet = v => { try { localStorage.setItem(LIVE_KEY, JSON.stringify(v)); } catch (e) { /* full or private */ } };
  const swap = (target, src) => { Object.keys(target).forEach(k => delete target[k]); Object.assign(target, src); };
  let liveRun = null;
  function startLive() {
    if (liveRun || typeof HISTORY_DATA === 'undefined' || typeof FUN_STATS === 'undefined') return liveRun;
    liveRun = (async () => {
      const r = await fetch('historyBase.json', {cache: 'no-cache'});
      if (!r.ok) return {skipped: 'no historyBase.json on the site'};
      const base = await r.json(), cur = currentSeason(), store = lsGet();
      const liveRaws = {}, liveBench = {};
      for (let y = base.maxYear + 1; y <= cur; y++) {
        let raw;
        try { raw = await fetchSeason(y); } catch (e) { if (y === cur && /^40\d/.test(e.message)) break; throw e; }   // new season not on ESPN yet
        if (!raw || !raw.schedule || !regGames(raw).length) continue;
        liveRaws[y] = raw;
        if (y >= 2019 && y >= PUBLIC_FROM) {
          const seed = Object.assign({}, (base.benchSeed || {})[y], store[y] || {});
          const {cache, keep} = await liveBenchFor(y, raw, seed, fetchBenchWeek);
          liveBench[y] = cache; store[y] = keep;
        } else if ((base.benchSeed || {})[y]) liveBench[y] = base.benchSeed[y];
      }
      Object.keys(store).forEach(y => { if (+y <= base.maxYear) delete store[y]; }); lsSet(store);
      const {hist, fun} = buildFromBase(base, liveRaws, liveBench);
      const lost = HISTORY_DATA.years.filter(y => !hist.years.includes(y));
      if (lost.length) return {skipped: 'live build is missing ' + lost.join(', ')};
      root.HISTORY_LIVE_AT = new Date().toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
      const changed = JSON.stringify(hist) !== JSON.stringify(HISTORY_DATA) || JSON.stringify(fun) !== JSON.stringify(FUN_STATS);
      if (changed) {
        if (!root.__HISTORY_SAVED) root.__HISTORY_SAVED = {hist: JSON.parse(JSON.stringify(HISTORY_DATA)), fun: JSON.parse(JSON.stringify(FUN_STATS))};
        swap(HISTORY_DATA, hist); swap(FUN_STATS, fun);
        ['buildHistory', 'buildLegacy', 'buildHome'].forEach(fn => { try { if (typeof root[fn] === 'function') root[fn](); } catch (e) { console.warn(fn, e); } });
      }
      try { if (typeof root.buildFunStats === 'function') root.buildFunStats(); } catch (e) { console.warn('buildFunStats', e); }
      return {changed, seasons: Object.keys(liveRaws)};
    })().catch(e => { console.warn('Live league history update failed; showing the saved numbers.', e); return {error: String(e)}; });
    return liveRun;
  }

  root.HistorySync = Object.assign(api, {open, save, statsPreview, startLive});
  root.EspnSync = {open};
})(typeof window !== 'undefined' ? window : globalThis);
