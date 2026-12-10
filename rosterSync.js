// ===================== ROSTER SYNC FROM ESPN (commissioner) =====================
// Rebuilds LEAGUE_DATA.rosters from ESPN's current rosters + transaction log.
// Read-only until the commissioner clicks Save in the preview.
//
// Value rules (agreed Dec 2026):
//  2026 value  Picked up in-season -> his latest pickup price (FAAB bid); a drop + re-add resets it.
//              Otherwise his draft-weekend value: keeper price, auction price, or rookie $1.
//              Trades carry the value over.
//  2025 value  Only if kept from 2025 into 2026 and never dropped since (even if traded); else N/A.
//  2027 value  2026 + max($4, 20% rounded). TBD (restricted FA) for R2 rookies, and for anyone
//              picked up after the last regular-season week's games.
//  Rookie deal A drop voids it: a re-added rookie is a regular free agent ('N').
(function () {
  const LEAGUE_ID = 177640;
  const API = y => `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${y}/segments/0/leagues/${LEAGUE_ID}`;
  const POS = {1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'D/ST'};
  // ESPN team id -> site team key. Used only if roster overlap can't decide.
  const TEAM_FALLBACK = {1: "Lets Cook", 2: "Benches Don't Score Points I Do", 3: "Windy City Waterboys", 4: "The Benchwarmers",
    5: "Show Me Your TDs", 6: "Quarter Chubb", 7: "There's a YOU Sheriff in Town", 8: "I've Fallen and I Can't Get Up",
    9: "Half Chubb", 10: "The Nixon Administration", 11: "Drunkin Pollacks", 12: "The Mixon Administration"};
  const DST = {Cardinals: 'Arizona Cardinals', Falcons: 'Atlanta Falcons', Ravens: 'Baltimore Ravens', Bills: 'Buffalo Bills',
    Panthers: 'Carolina Panthers', Bears: 'Chicago Bears', Bengals: 'Cincinnati Bengals', Browns: 'Cleveland Browns',
    Cowboys: 'Dallas Cowboys', Broncos: 'Denver Broncos', Lions: 'Detroit Lions', Packers: 'Green Bay Packers',
    Texans: 'Houston Texans', Colts: 'Indianapolis Colts', Jaguars: 'Jacksonville Jaguars', Chiefs: 'Kansas City Chiefs',
    Raiders: 'Las Vegas Raiders', Chargers: 'Los Angeles Chargers', Rams: 'Los Angeles Rams', Dolphins: 'Miami Dolphins',
    Vikings: 'Minnesota Vikings', Patriots: 'New England Patriots', Saints: 'New Orleans Saints', Giants: 'New York Giants',
    Jets: 'New York Jets', Eagles: 'Philadelphia Eagles', Steelers: 'Pittsburgh Steelers', '49ers': 'San Francisco 49ers',
    Seahawks: 'Seattle Seahawks', Buccaneers: 'Tampa Bay Buccaneers', Titans: 'Tennessee Titans', Commanders: 'Washington Commanders'};

  const norm = s => String(s || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
  const isNum = v => /^\d+$/.test(String(v));
  const bump = v => v + Math.max(4, Math.floor(v * 0.2 + 0.5));
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const getJSON = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`ESPN ${r.status}`); return r.json(); };

  // ---------------------------------------------------------------- compute
  async function compute(season) {
    const D = window.LEAGUE_DATA || LEAGUE_DATA;
    const year = String(season || (D.auctionDrafts && Object.keys(D.auctionDrafts).sort().pop()) || new Date().getFullYear());
    const settings = await getJSON(API(year) + '?view=mSettings');
    const regWeeks = settings.settings.scheduleSettings.matchupPeriodCount;
    const curPeriod = settings.scoringPeriodId || 1;
    const R = await getJSON(API(year) + '?view=mRoster&view=mTeam');

    // Transactions: one request per scoring period (ESPN only returns a period at a time).
    const txById = {};
    const periods = [...Array(curPeriod + 2).keys()];
    const pages = await Promise.all(periods.map(sp => getJSON(API(year) + '?view=mTransactions2&scoringPeriodId=' + sp).catch(() => ({}))));
    pages.forEach(j => (j.transactions || []).forEach(t => { txById[t.id] = t; }));
    const adds = {};   // playerId -> latest executed pickup
    Object.values(txById).forEach(t => {
      if (t.status !== 'EXECUTED' || (t.type !== 'WAIVER' && t.type !== 'FREEAGENT')) return;
      const when = t.processDate || t.proposedDate || 0;
      (t.items || []).forEach(it => {
        if (it.type !== 'ADD') return;
        const prev = adds[it.playerId];
        if (!prev || when > prev.when) adds[it.playerId] = {when, bid: t.bidAmount || 0, toTeam: it.toTeamId, wk: t.scoringPeriodId};
      });
    });

    // Site records: draft-weekend values, keepers, rookies, prior roster entries.
    // origin = the team that acquired the player on draft weekend (stable across syncs, so
    // "traded from" survives re-runs even after LEAGUE_DATA.rosters already matches ESPN).
    const kept = {}, origin = {};   // norm -> 2026 keeper price / draft-weekend team
    Object.entries(D['keepers' + year] || {}).forEach(([tm, ks]) => (ks || []).forEach(k => {
      const v = parseInt(k.value, 10); origin[norm(k.player)] = tm;
      if (Number.isFinite(v)) kept[norm(k.player)] = v;   // a non-numeric keeper price falls through to other records
    }));
    const rookies = new Set();
    ((D.drafts || {})[year] || []).forEach(p => { const k = norm(p.player); rookies.add(k); if (p.team && !origin[k]) origin[k] = p.team; });
    const auction = {};  // norm -> bid
    (((D.auctionDrafts || {})[year] || {}).picks || []).forEach(p => { const k = norm(p.player); auction[k] = parseInt(p.bid, 10); origin[k] = p.team; });
    const site = {};     // norm -> current site roster entry (rookie tag, 2025 value)
    Object.entries(D.rosters || {}).forEach(([tm, ps]) => (ps || []).forEach(p => { if (p && p.player) site[norm(p.player)] = {...p, team: tm}; }));
    const prior = {};    // last season's full rosters: fallback for a keeper's 2025 value
    Object.values(D.rostersFull || {}).forEach(ps => (ps || []).forEach(p => { if (p && p.player) prior[norm(p.player)] = p; }));
    const siteTeamOf = {}; Object.entries(D.rosters || {}).forEach(([tm, ps]) => (ps || []).forEach(p => { siteTeamOf[norm(p.player)] = tm; }));

    // ESPN team -> site team by roster overlap, with the fixed map as a tiebreak/fallback.
    const espnName = e => {
      const pl = e.playerPoolEntry.player; const pos = POS[pl.defaultPositionId] || '';
      return pos === 'D/ST' ? (DST[pl.fullName.replace(' D/ST', '')] || pl.fullName) : pl.fullName;
    };
    // Pair ESPN teams with site teams by shared players, strongest overlaps first, each used
    // once; anything left over uses the fixed ESPN-id list.
    const teamMap = {}; const used = new Set(); const pairs = [];
    R.teams.forEach(t => {
      const tally = {};
      t.roster.entries.forEach(e => { const tm = siteTeamOf[norm(espnName(e))]; if (tm) tally[tm] = (tally[tm] || 0) + 1; });
      Object.entries(tally).forEach(([tm, n]) => pairs.push([t.id, tm, n + (TEAM_FALLBACK[t.id] === tm ? 0.5 : 0)]));
    });
    pairs.sort((a, b) => b[2] - a[2]).forEach(([id, tm, n]) => {
      if (n >= 3 && teamMap[id] == null && !used.has(tm)) { teamMap[id] = tm; used.add(tm); }
    });
    R.teams.forEach(t => { if (teamMap[t.id] == null && !used.has(TEAM_FALLBACK[t.id])) { teamMap[t.id] = TEAM_FALLBACK[t.id]; used.add(TEAM_FALLBACK[t.id]); } });
    const teamIds = R.teams.map(t => String(t.id));
    if (new Set(Object.values(teamMap)).size !== teamIds.length || Object.values(teamMap).some(tm => !(D.rosters || {})[tm])) {
      throw new Error('Could not match ESPN teams to site teams: ' + JSON.stringify(teamMap));
    }

    const rosters = {}; const issues = []; const notes = {resets: [], voided: [], tbd: [], traded: []};
    R.teams.forEach(t => {
      const tm = teamMap[t.id]; rosters[tm] = [];
      t.roster.entries.forEach(e => {
        const pl = e.playerPoolEntry.player; const pos = POS[pl.defaultPositionId] || '';
        const name = espnName(e); const key = norm(name);
        const s = site[key]; const add = adds[e.playerId];
        let v25 = 'N/A', v26, rd = (s && s.rookieDeal) || 'N', how, rfa = false;
        if (add) {
          v26 = add.bid; rfa = add.wk > regWeeks;
          how = `Picked up wk ${add.wk} ($${add.bid})` + (teamMap[add.toTeam] && teamMap[add.toTeam] !== tm ? ` by ${teamMap[add.toTeam]}` : '');
          const before = kept[key] != null ? kept[key] : auction[key] != null ? auction[key] : rookies.has(key) ? 1 : null;
          if (before != null && before !== v26) notes.resets.push({player: name, team: tm, from: before, to: v26});
          if (rd !== 'N' && rd !== 'Restricted FA') notes.voided.push({player: name, team: tm, deal: rd});
          rd = 'N';
        } else if (rookies.has(key)) {
          v26 = kept[key] != null ? kept[key] : 1; how = `${year} rookie draft`; if (rd === 'N') rd = 'R';
        } else if (kept[key] != null) {
          v26 = kept[key]; how = `Kept from ${+year - 1}`;
          v25 = s && isNum(s.val2025) ? s.val2025 : prior[key] && isNum(prior[key].val2025) ? prior[key].val2025 : '0';
        } else if (auction[key] != null) {
          v26 = auction[key]; how = `${year} auction`;
        } else if (s && isNum(s.val2026)) {
          v26 = parseInt(s.val2026, 10); how = 'Draft weekend';
        } else {
          v26 = 0; how = 'Unknown';
          issues.push(`${tm}: ${name} (${pos}) is on ESPN but has no pickup and no site record; set to $0. Check it.`);
        }
        const fromTeam = origin[key] || siteTeamOf[key];
        if (!add && fromTeam && fromTeam !== tm) { how += ` → traded from ${fromTeam}`; notes.traded.push({player: name, team: tm, from: fromTeam}); }
        if (!Number.isFinite(v26)) { issues.push(`${tm}: ${name} has no usable 2026 value; set to $0. Check it.`); v26 = 0; }
        const v27 = (rd === 'R2' && !add) || rfa ? 'TBD' : String(bump(v26));
        if (v27 === 'TBD') notes.tbd.push({player: name, team: tm, v26});
        rosters[tm].push({player: name, pos, rookieDeal: rd, val2025: String(v25), val2026: String(v26), val2027: v27, acquired: how});
      });
    });
    const onEspn = new Set(Object.values(rosters).flat().map(p => norm(p.player)));
    const leaving = Object.entries(D.rosters || {}).flatMap(([tm, ps]) =>
      (ps || []).filter(p => p && p.player && !onEspn.has(norm(p.player))).map(p => ({player: p.player, team: tm, v26: p.val2026})));
    return {year, regWeeks, throughPeriod: curPeriod, rosters, issues, notes, leaving, syncedAt: Date.now()};
  }

  // ---------------------------------------------------------------- preview + save UI
  function sumRow(ps) {
    const s26 = ps.reduce((s, p) => s + (parseInt(p.val2026, 10) || 0), 0);
    const tbd = ps.filter(p => p.val2027 === 'TBD').length;
    const s27 = ps.reduce((s, p) => s + (isNum(p.val2027) ? +p.val2027 : 0), 0);
    return {s26, s27, tbd};
  }

  async function open() {
    const ov = document.createElement('div');
    ov.className = 'rs-overlay';
    ov.innerHTML = `<div class="rs-modal" role="dialog" aria-label="Sync rosters from ESPN"><div class="rs-body"><p class="rs-muted">Loading rosters and transactions from ESPN…</p></div></div>`;
    document.body.appendChild(ov);
    const body = ov.querySelector('.rs-body');
    const close = () => ov.remove();
    ov.addEventListener('click', e => { if (e.target === ov) close(); });

    let P;
    try { P = await compute(); } catch (err) {
      body.innerHTML = `<h2>Couldn't load from ESPN</h2><p class="rs-muted">${esc(err.message)}</p><div class="rs-actions"><button class="comm-btn-cancel" id="rs-x">Close</button></div>`;
      body.querySelector('#rs-x').onclick = close; return;
    }
    const all = Object.values(P.rosters).flat();
    const teams = Object.keys(P.rosters).sort((a, b) => a.localeCompare(b));
    const li = (arr, fn) => arr.length ? `<ul>${arr.map(fn).join('')}</ul>` : '<p class="rs-muted">None.</p>';
    body.innerHTML = `
      <div class="rs-head"><div><h2>Sync rosters from ESPN</h2>
        <p class="rs-muted">${P.year} season, through ESPN scoring period ${P.throughPeriod}. Nothing is saved until you click Save.</p></div>
        <button class="rs-close" id="rs-x" aria-label="Close">✕</button></div>
      <div class="rs-stats">
        <div><b>${all.length}</b><span>players</span></div>
        <div><b>${all.filter(p => p.acquired.startsWith('Picked up')).length}</b><span>pickups</span></div>
        <div><b>${P.notes.resets.length}</b><span>values reset</span></div>
        <div><b>${P.notes.tbd.length}</b><span>TBD in ${+P.year + 1}</span></div>
        <div><b>${P.leaving.length}</b><span>leaving rosters</span></div>
      </div>
      ${P.issues.length ? `<div class="rs-issues"><b>Needs a look (${P.issues.length})</b>${li(P.issues, s => `<li>${esc(s)}</li>`)}</div>` : ''}
      <details><summary>Values reset by a drop (${P.notes.resets.length})</summary>${li(P.notes.resets, r => `<li><b>${esc(r.player)}</b> $${r.from} → $${r.to} (${esc(r.team)})</li>`)}</details>
      <details><summary>Rookie deals voided by a drop (${P.notes.voided.length})</summary>${li(P.notes.voided, r => `<li><b>${esc(r.player)}</b> (was ${esc(r.deal)}), ${esc(r.team)}</li>`)}</details>
      <details><summary>TBD in ${+P.year + 1} (${P.notes.tbd.length})</summary>${li(P.notes.tbd, r => `<li><b>${esc(r.player)}</b>, ${esc(r.team)} ($${r.v26})</li>`)}</details>
      <details><summary>Leaving rosters (${P.leaving.length})</summary>${li(P.leaving, r => `<li><b>${esc(r.player)}</b>, ${esc(r.team)} ($${esc(r.v26)})</li>`)}</details>
      <div class="rs-tabs" id="rs-tabs">${teams.map((t, i) => `<button class="rs-tab${i ? '' : ' on'}" data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <div id="rs-team"></div>
      <div class="rs-actions">
        <button class="comm-btn-save" id="rs-save">💾 Save rosters</button>
        <button class="comm-btn-cancel" id="rs-cancel">Cancel</button>
        <span class="rs-muted" id="rs-status"></span>
      </div>`;
    const showTeam = t => {
      body.querySelectorAll('.rs-tab').forEach(b => b.classList.toggle('on', b.dataset.t === t));
      const ps = P.rosters[t].slice().sort((a, b) => b.val2026 - a.val2026 || a.player.localeCompare(b.player));
      const {s26, s27, tbd} = sumRow(ps);
      body.querySelector('#rs-team').innerHTML = `
        <div class="rs-teamhead"><b>${esc(t)}</b><span>${ps.length} players · 2026 $${s26} · 2027 $${s27}${tbd ? ` (+${tbd} TBD)` : ''}</span></div>
        <div class="table-scroll"><table class="roster-table rs-table"><thead><tr>
          <th>Pos</th><th>Player</th><th>2025</th><th>2026</th><th>2027</th><th class="rs-hide-s">How acquired</th></tr></thead>
          <tbody>${ps.map(p => `<tr><td>${esc(p.pos)}</td><td class="player-name">${esc(p.player)}${p.rookieDeal !== 'N' ? ' <span class="rookie-tag">' + esc(p.rookieDeal) + '</span>' : ''}</td>
            <td class="val-mono">${p.val2025 === 'N/A' ? 'N/A' : '$' + esc(p.val2025)}</td><td class="val-mono highlight">$${esc(p.val2026)}</td>
            <td class="val-mono">${p.val2027 === 'TBD' ? 'TBD' : '$' + esc(p.val2027)}</td><td class="rs-how rs-hide-s">${esc(p.acquired)}</td></tr>`).join('')}</tbody></table></div>`;
    };
    body.querySelector('#rs-tabs').addEventListener('click', e => { const b = e.target.closest('.rs-tab'); if (b) showTeam(b.dataset.t); });
    showTeam(teams[0]);
    body.querySelector('#rs-x').onclick = close;
    body.querySelector('#rs-cancel').onclick = close;
    body.querySelector('#rs-save').onclick = async () => {
      const btn = body.querySelector('#rs-save'); const status = body.querySelector('#rs-status');
      btn.disabled = true; btn.textContent = 'Saving…';
      const ok = await save(P, msg => { status.textContent = msg; });
      if (ok) { close(); } else { btn.disabled = false; btn.textContent = '💾 Save rosters'; }
    };
  }

  async function save(P, report) {
    const D = window.LEAGUE_DATA || LEAGUE_DATA;
    const prevRosters = D.rosters, prevMeta = D.rosterSync;
    const toast = (m, t) => window.commSave && window.commSave.showToast ? window.commSave.showToast(m, t) : report(m);
    D.rosters = P.rosters;
    D.rosterSync = {source: 'ESPN', season: P.year, throughPeriod: P.throughPeriod, syncedAt: P.syncedAt};
    // 1) Live database (what every visitor loads), then bump the version so open pages refresh.
    let live = false;
    if (window.fbSet) {
      live = await window.fbSet('league_data/leagueData', JSON.stringify(D));
      if (live) { const ts = Date.now(); await window.fbSet('league_data/_version', ts); window.__fbVersionSeen = ts; if (window.fbSnapshot) window.fbSnapshot(D, 'Sync rosters from ESPN'); }
    }
    // 2) GitHub copy of leagueData.js, when a token is set (durable backup / fallback).
    let gh = null;
    if (window.commMode && window.commMode.getToken && window.commMode.getToken() && window.commSave) {
      gh = await window.commSave.saveData('LEAGUE_DATA', D, `Commissioner: sync rosters from ESPN (period ${P.throughPeriod})`);
    }
    if (!live && !gh) {
      D.rosters = prevRosters; D.rosterSync = prevMeta;
      report('Not saved: the live database rejected the write. Log out and back in as commissioner, then try again.');
      toast('Roster sync NOT saved', 'error');
      return false;
    }
    toast(live ? '✓ Rosters synced from ESPN' : '✓ Saved to GitHub (live update failed; visible after the site rebuilds)');
    if (typeof window.refreshLiveDraftBase === 'function') window.refreshLiveDraftBase();
    if (typeof buildRosters === 'function') buildRosters();
    if (typeof buildHome === 'function') { try { buildHome(); } catch (e) { /* non-fatal */ } }
    return true;
  }

  // ---------------------------------------------------------------- commissioner bar on the Rosters page
  window.injectRosterSyncBar = function () {
    const page = document.getElementById('page-rosters');
    if (!page || page.querySelector('.rs-editbar')) return;
    const D = window.LEAGUE_DATA || LEAGUE_DATA;
    const last = D.rosterSync && D.rosterSync.syncedAt ? new Date(D.rosterSync.syncedAt).toLocaleString() : 'never';
    const bar = document.createElement('div');
    bar.className = 'comm-page-editbar rs-editbar';
    bar.innerHTML = `<span class="comm-page-editlabel">⚡ Rosters</span>
      <button class="comm-btn-save" id="rs-open">⟳ Sync rosters from ESPN</button>
      <span class="rs-muted">Last synced: ${esc(last)}</span>`;
    const list = document.getElementById('rosters-list-view');
    (list || page).insertBefore(bar, (list || page).firstChild);
    bar.querySelector('#rs-open').addEventListener('click', open);
  };
  window.RosterSync = {compute, open, save, _rules: {bump, norm}};
})();
