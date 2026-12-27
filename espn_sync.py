#!/usr/bin/env python3
"""
MSUFFL archive + fun-stats sync.

Pulls league data from ESPN with the espn-api library (github.com/cwendt94/espn-api),
caches the raw season JSON in Data/, and regenerates historyData.js, which the
site loads for the League History page (archive, all-time, H2H, Fun Stats).

Usage (from the site folder):
    pip install espn_api
    python3 tools/espn_sync.py              # refresh current season from ESPN, rebuild
    python3 tools/espn_sync.py --offline    # rebuild from cached Data/ files only
    python3 tools/espn_sync.py --year 2024  # (re)fetch one season's raw data

Seasons 2023+ are public. Older seasons, and bench stats before 2023, need the
league's ESPN login cookies: pass --espn-s2 / --swid or set ESPN_S2 / ESPN_SWID.
Never commit those values.

Team ownership lives in tools/owners.json (ESPN team ID -> owner per season).
"""
import argparse, json, os, sys, datetime
from collections import defaultdict

LEAGUE_ID = 177640
FIRST_YEAR = 2011
PUBLIC_FROM = 2023          # earliest season ESPN serves without login cookies
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'Data')
OWNERS_PATH = os.path.join(ROOT, 'tools', 'owners.json')
OUT_JS = os.path.join(ROOT, 'historyData.js')
RAW_VIEWS = ['mTeam', 'mMatchupScore', 'mSettings', 'mStandings', 'mStatus']
BENCH_SLOTS = {'BE', 'IR'}


# ---------------------------------------------------------------- ESPN access
def espn_league(year, s2=None, swid=None):
    from espn_api.football import League
    kw = {'league_id': LEAGUE_ID, 'year': year}
    if s2 and swid:
        kw.update(espn_s2=s2, swid=swid)
    return League(**kw)


def write_json_fresh(path, obj):
    """Write to a new file and swap it in, so hard-linked old copies are never written through."""
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def fetch_raw_season(year, s2, swid):
    lg = espn_league(year, s2, swid)
    raw = lg.espn_request.league_get(params={'view': RAW_VIEWS})
    if isinstance(raw, list):
        raw = raw[0]
    write_json_fresh(os.path.join(DATA, f'msuffl_{year}.json'), raw)
    return raw


def load_raw(year):
    path = os.path.join(DATA, f'msuffl_{year}.json')
    if not os.path.exists(path):
        return None
    with open(path) as f:
        r = json.load(f)
    return r[0] if isinstance(r, list) else r


# ---------------------------------------------------------------- owners
def load_owner_map(raws):
    with open(OWNERS_PATH) as f:
        om = json.load(f)
    changed = False
    for y in sorted(raws):
        ys = str(y)
        if ys not in om:
            prev = om.get(str(y - 1))
            if not prev:
                sys.exit(f'No owners for {y} in tools/owners.json and no prior season to copy.')
            om[ys] = json.loads(json.dumps(prev))
            changed = True
            print(f'  owners.json: copied {y - 1} owners forward to {y} - check for ownership changes')
        raw = raws[y]
        members = {m['id']: f"{m.get('firstName', '').strip()} {m.get('lastName', '').strip()}".strip()
                   for m in raw.get('members', [])}
        for t in raw['teams']:
            ent = om[ys].get(str(t['id']))
            if not ent:
                sys.exit(f'Team {t["id"]} missing from tools/owners.json for {y}')
            espn_names = {members.get(o, '').lower() for o in t.get('owners', [])}
            espn_last = {n.split()[-1] for n in espn_names if n}
            mapped = [ent['owner']] + ent.get('coOwners', [])
            # Match on last name so nicknames (Brad/Bradley, Bob/Robert) don't warn.
            if members and not any(n.split()[-1].lower() in espn_last for n in mapped):
                print(f'  WARNING {y} team {t["id"]}: mapped to {mapped}, ESPN lists {sorted(espn_names)}')
    if changed:
        with open(OWNERS_PATH, 'w') as f:
            json.dump(om, f, indent=1)
    return om


def owners_of(t):
    return [t['owner']] + t.get('coOwners', [])


# ---------------------------------------------------------------- season build
def team_name(t):
    if t.get('name'):
        return t['name'].strip()
    return f"{t.get('location', '')} {t.get('nickname', '')}".strip()


def _games(raw, tier):
    periods = raw['settings']['scheduleSettings'].get('matchupPeriods', {})
    out = []
    for m in raw['schedule']:
        if m.get('playoffTierType', 'NONE') != tier or 'away' not in m or 'home' not in m:
            continue
        if m.get('winner') in (None, 'UNDECIDED'):
            continue
        # 2011-2014 playoff matchups ran two weeks; their totals aren't single-week scores.
        if tier != 'NONE' and len(periods.get(str(m['matchupPeriodId']), [1])) > 1:
            continue
        out.append((m['matchupPeriodId'], m['home']['teamId'], m['home'].get('totalPoints', 0) or 0,
                    m['away']['teamId'], m['away'].get('totalPoints', 0) or 0, m['winner']))
    return out


def reg_games(raw):
    """Completed regular-season matchups: (week, homeId, homePts, awayId, awayPts, winner)."""
    return _games(raw, 'NONE')


def playoff_games(raw):
    return _games(raw, 'WINNERS_BRACKET')


def build_season(year, raw, owners):
    ss = raw['settings']['scheduleSettings']
    complete = all((t.get('rankCalculatedFinal') or 0) > 0 for t in raw['teams'])
    pcount = ss.get('playoffTeamCount', 6 if year >= 2015 else 4)
    # Records come from the schedule so an in-progress season only counts played games.
    rec = defaultdict(lambda: {'w': 0, 'l': 0, 't': 0, 'pf': 0.0, 'pa': 0.0})
    games = reg_games(raw)
    for wk, h, hp, a, ap, win in games:
        rec[h]['pf'] += hp; rec[h]['pa'] += ap
        rec[a]['pf'] += ap; rec[a]['pa'] += hp
        if win == 'HOME':
            rec[h]['w'] += 1; rec[a]['l'] += 1
        elif win == 'AWAY':
            rec[a]['w'] += 1; rec[h]['l'] += 1
        else:
            rec[h]['t'] += 1; rec[a]['t'] += 1
    teams = []
    for t in sorted(raw['teams'], key=lambda t: t['id']):
        o = owners[str(year)][str(t['id'])]
        r = rec[t['id']]
        row = {'tid': t['id'], 'name': team_name(t), 'abbrev': t.get('abbrev', ''),
               'w': r['w'], 'l': r['l'], 't': r['t'],
               'pf': round(r['pf'], 2), 'pa': round(r['pa'], 2),
               'finalRank': t.get('rankCalculatedFinal') or 0,
               'seed': t.get('playoffSeed') or 0,
               'owner': o['owner'],
               'madePlayoffs': complete and 0 < (t.get('playoffSeed') or 99) <= pcount,
               'division': t.get('divisionId', 0)}
        if o.get('coOwners'):
            row['coOwners'] = o['coOwners']
        teams.append(row)
    season = {'teams': teams,
              'leagueName': raw['settings'].get('name', 'MSU Fantasy Football League'),
              'divisions': {str(d['id']): d['name'] for d in ss.get('divisions', [])},
              'complete': complete,
              'regWeeks': ss.get('matchupPeriodCount')}
    if not complete:
        season['throughWeek'] = max((g[0] for g in games), default=0)
    return season, games


def division_winners(season):
    """Best overall record in each division, tiebreaker points for."""
    by_div = defaultdict(list)
    for t in season['teams']:
        by_div[t['division']].append(t)
    return [max(ts, key=lambda t: ((t['w'] + 0.5 * t['t']) / max(1, t['w'] + t['l'] + t['t']), t['pf']))
            for ts in by_div.values()]


# ---------------------------------------------------------------- aggregates
def _res(win, side):
    if win == 'TIE':
        return 't'
    return 'w' if win == side else 'l'


def build_history(seasons, games_by_year):
    years = sorted(seasons)
    ostats = {}
    h2h = defaultdict(lambda: defaultdict(lambda: {'w': 0, 'l': 0, 't': 0, 'pf': 0.0, 'pa': 0.0}))
    div_years = defaultdict(list)
    for y in years:
        s = seasons[y]
        byid = {t['tid']: t for t in s['teams']}
        for t in s['teams']:
            for o in owners_of(t):
                st = ostats.setdefault(o, {'titles': 0, 'playoffs': 0, 'w': 0, 'l': 0, 't': 0,
                                           'pf': 0.0, 'pa': 0.0, 'seasons_played': 0, 'best_finish': 99})
                st['w'] += t['w']; st['l'] += t['l']; st['t'] += t['t']
                st['pf'] += t['pf']; st['pa'] += t['pa']; st['seasons_played'] += 1
                if s['complete']:
                    st['titles'] += t['finalRank'] == 1
                    st['playoffs'] += bool(t['madePlayoffs'])
                    st['best_finish'] = min(st['best_finish'], t['finalRank'])
        if s['complete']:
            for t in division_winners(s):
                for o in owners_of(t):
                    div_years[o].append(y)
        for wk, h, hp, a, ap, win in games_by_year[y]:
            for me, mp, opp, op, res in ((h, hp, a, ap, _res(win, 'HOME')), (a, ap, h, hp, _res(win, 'AWAY'))):
                for o1 in owners_of(byid[me]):
                    for o2 in owners_of(byid[opp]):
                        if o1 != o2:
                            r = h2h[o1][o2]; r[res] += 1; r['pf'] += mp; r['pa'] += op
    for st in ostats.values():
        g = st['w'] + st['l'] + st['t']
        st['wpct'] = round((st['w'] + 0.5 * st['t']) / g, 3) if g else 0
        st['pf'] = round(st['pf'], 1); st['pa'] = round(st['pa'], 1)
        if st['best_finish'] == 99:
            st['best_finish'] = None
    h2h_out = {o: {p: {k: (round(v, 2) if isinstance(v, float) else v) for k, v in r.items()}
                   for p, r in opps.items()} for o, opps in h2h.items()}
    latest = seasons[years[-1]]
    current = sorted({o for t in latest['teams'] for o in owners_of(t)})
    return {'years': years, 'currentOwners': current,
            'seasons': {str(y): seasons[y] for y in years},
            'ownerStats': ostats, 'h2h': h2h_out,
            'divisionTitleYears': {o: ys for o, ys in sorted(div_years.items())}}


# ---------------------------------------------------------------- fun stats
def fun_stats(seasons, games_by_year, playoffs_by_year, bench):
    def label(y, tid):
        t = next(t for t in seasons[y]['teams'] if t['tid'] == tid)
        return {'year': y, 'team': t['name'], 'owner': ' & '.join(owners_of(t))}

    def top(rows, key, rev=True, n=10):
        return sorted(rows, key=lambda r: r[key], reverse=rev)[:n]

    # --- all-play record and luck, per team-season
    luck_seasons = []
    for y, games in games_by_year.items():
        weeks = defaultdict(dict)
        for wk, h, hp, a, ap, win in games:
            weeks[wk][h] = hp; weeks[wk][a] = ap
        ap_rec = defaultdict(lambda: [0, 0, 0])
        for sc in weeks.values():
            for tid, pts in sc.items():
                for oid, opts in sc.items():
                    if oid != tid:
                        ap_rec[tid][0 if pts > opts else 1 if pts < opts else 2] += 1
        for t in seasons[y]['teams']:
            w, l, tt = ap_rec[t['tid']]
            n = w + l + tt
            if not n:
                continue
            g = t['w'] + t['l'] + t['t']
            exp = (w + 0.5 * tt) / n * g
            luck_seasons.append({**label(y, t['tid']), 'owners': owners_of(t),
                                 'w': t['w'], 'l': t['l'], 't': t['t'],
                                 'apW': w, 'apL': l, 'apT': tt, 'apPct': round((w + 0.5 * tt) / n, 3),
                                 'expW': round(exp, 2), 'luck': round(t['w'] + 0.5 * t['t'] - exp, 2),
                                 'complete': seasons[y]['complete']})
    luck_career = {}
    for r in luck_seasons:
        for o in r['owners']:
            c = luck_career.setdefault(o, {'owner': o, 'w': 0, 'l': 0, 't': 0, 'apW': 0, 'apL': 0,
                                           'apT': 0, 'expW': 0.0, 'luck': 0.0})
            for k in ('w', 'l', 't', 'apW', 'apL', 'apT'):
                c[k] += r[k]
            c['expW'] += r['expW']; c['luck'] += r['luck']
    for c in luck_career.values():
        n = c['apW'] + c['apL'] + c['apT']
        c['apPct'] = round((c['apW'] + 0.5 * c['apT']) / n, 3)
        c['expW'] = round(c['expW'], 1); c['luck'] = round(c['luck'], 1)

    # --- single-game records (regular season + championship bracket)
    team_games, gm = [], []
    for y in games_by_year:
        for kind, gl in (('reg', games_by_year[y]), ('playoff', playoffs_by_year.get(y, []))):
            for wk, h, hp, a, ap, win in gl:
                for me, mp, opp, op, res in ((h, hp, a, ap, _res(win, 'HOME')), (a, ap, h, hp, _res(win, 'AWAY'))):
                    team_games.append({**label(y, me), 'week': wk, 'kind': kind, 'pts': round(mp, 2),
                                       'oppPts': round(op, 2), 'opp': label(y, opp)['owner'], 'res': res.upper()})
                if win in ('HOME', 'AWAY'):
                    wt, lt, wp, lp = (h, a, hp, ap) if win == 'HOME' else (a, h, ap, hp)
                    gm.append({'year': y, 'week': wk, 'kind': kind,
                               'winner': label(y, wt)['owner'], 'winPts': round(wp, 2),
                               'loser': label(y, lt)['owner'], 'losePts': round(lp, 2),
                               'margin': round(wp - lp, 2)})
    records = {
        'highScore': top(team_games, 'pts'),
        'lowScore': top([g for g in team_games if g['pts'] > 0], 'pts', False),
        'blowouts': top(gm, 'margin'),
        'closest': top([g for g in gm if g['margin'] > 0], 'margin', False),
        'highLoss': top([g for g in team_games if g['res'] == 'L'], 'pts'),
        'lowWin': top([g for g in team_games if g['res'] == 'W'], 'pts', False),
    }

    # --- season scoring (per game, since season length changed)
    done = []
    for y, s in seasons.items():
        if not s['complete']:
            continue
        for t in s['teams']:
            g = t['w'] + t['l'] + t['t']
            if g:
                done.append({**label(y, t['tid']), 'ppg': round(t['pf'] / g, 2), 'pf': t['pf'],
                             'w': t['w'], 'l': t['l'], 't': t['t']})

    # --- regular-season win/loss streaks across seasons, by owner
    by_owner = defaultdict(list)
    for y in sorted(games_by_year):
        byid = {t['tid']: t for t in seasons[y]['teams']}
        for wk, h, hp, a, ap, win in sorted(games_by_year[y]):
            for me, side in ((h, 'HOME'), (a, 'AWAY')):
                for o in owners_of(byid[me]):
                    by_owner[o].append((y, wk, _res(win, side).upper()))
    streaks = {'W': [], 'L': []}
    active = []
    for o, seq in by_owner.items():
        best = {'W': (0, None, None), 'L': (0, None, None)}
        i = 0
        while i < len(seq):
            j = i
            while j + 1 < len(seq) and seq[j + 1][2] == seq[i][2]:
                j += 1
            res = seq[i][2]
            if res in best and j - i + 1 > best[res][0]:
                best[res] = (j - i + 1, seq[i][:2], seq[j][:2])
            if j == len(seq) - 1 and res in ('W', 'L'):
                active.append({'owner': o, 'res': res, 'len': j - i + 1})
            i = j + 1
        for res in ('W', 'L'):
            n, s, e = best[res]
            if n:
                streaks[res].append({'owner': o, 'len': n, 'from': list(s), 'to': list(e)})

    latest = seasons[max(seasons)]
    current = {o for t in latest['teams'] for o in owners_of(t)}
    active = [a for a in active if a['owner'] in current]

    return {'luckSeasons': [{k: v for k, v in r.items() if k != 'owners'} for r in luck_seasons],
            'luckCareer': sorted(luck_career.values(), key=lambda c: -c['luck']),
            'games': records,
            'seasons': {'bestPpg': top(done, 'ppg', n=5), 'worstPpg': top(done, 'ppg', False, 5)},
            'streaks': {'win': sorted(streaks['W'], key=lambda s: -s['len'])[:10],
                        'loss': sorted(streaks['L'], key=lambda s: -s['len'])[:10],
                        'active': sorted(active, key=lambda s: -s['len'])},
            'bench': bench}


# ---------------------------------------------------------------- bench (box scores)
def optimal_points(lineup, slot_counts):
    """Best possible starting lineup: fill the most restrictive slots first, then flex slots."""
    players = [p for p in lineup if p.slot_position != 'IR']
    slots = [s for s, n in slot_counts.items() if n and s not in BENCH_SLOTS]
    slots.sort(key=lambda s: sum(1 for p in players if s in (p.eligibleSlots or [])))
    used, total = set(), 0.0
    for slot in slots:
        for _ in range(slot_counts[slot]):
            cands = [p for p in players if id(p) not in used and slot in (p.eligibleSlots or [])]
            if not cands:
                break
            best = max(cands, key=lambda p: p.points or 0)
            used.add(id(best)); total += best.points or 0
    return total


def bench_year(year, s2, swid, through_week):
    """Per-week actual vs optimal lineup for every team. Cached in Data/bench_<year>.json."""
    cache_path = os.path.join(DATA, f'bench_{year}.json')
    cache = {}
    if os.path.exists(cache_path):
        with open(cache_path) as f:
            cache = json.load(f)
    lg = slot_counts = None
    for wk in range(1, through_week + 1):
        if str(wk) in cache:
            continue
        if lg is None:
            lg = espn_league(year, s2, swid)
            slot_counts = {k: v for k, v in lg.settings.position_slot_counts.items() if v}
        rows = []
        for b in lg.box_scores(wk):
            if not b.home_team or not b.away_team:
                continue
            for team, score, lineup, opp in ((b.home_team, b.home_score, b.home_lineup, b.away_score),
                                             (b.away_team, b.away_score, b.away_lineup, b.home_score)):
                actual = sum((p.points or 0) for p in lineup if p.slot_position not in BENCH_SLOTS)
                opt = max(optimal_points(lineup, slot_counts), actual)
                bench = [p for p in lineup if p.slot_position == 'BE']
                top_b = max(bench, key=lambda p: p.points or 0) if bench else None
                rows.append({'tid': team.team_id, 'actual': round(actual, 2), 'optimal': round(opt, 2),
                             'score': round(score, 2), 'opp': round(opp, 2),
                             'topBench': {'name': top_b.name, 'pts': round(top_b.points or 0, 2)} if top_b else None})
        cache[str(wk)] = rows
        print(f'  bench {year} week {wk}: {len(rows)} teams')
    write_json_fresh(cache_path, cache)
    return cache


def summarize_bench(bench_raw, seasons):
    per = defaultdict(lambda: {'left': 0.0, 'actual': 0.0, 'optimal': 0.0, 'weeks': 0, 'flips': 0})
    weeks_out = []
    for y, weeks in bench_raw.items():
        byid = {t['tid']: t for t in seasons[y]['teams']}
        for wk, rows in weeks.items():
            if int(wk) > (seasons[y].get('regWeeks') or 99):
                continue
            for r in rows:
                t = byid[r['tid']]
                left = r['optimal'] - r['actual']
                cost = r['score'] < r['opp'] < r['optimal']
                for o in owners_of(t):
                    for key in ((str(y), o), ('all', o)):
                        p = per[key]
                        p['left'] += left; p['actual'] += r['actual']; p['optimal'] += r['optimal']
                        p['weeks'] += 1; p['flips'] += cost
                weeks_out.append({'year': y, 'week': int(wk), 'owner': ' & '.join(owners_of(t)), 'team': t['name'],
                                  'left': round(left, 2), 'score': r['score'], 'opp': r['opp'],
                                  'optimal': r['optimal'], 'cost': cost, 'topBench': r['topBench']})
    by_year = defaultdict(list)
    for (y, o), p in per.items():
        by_year[y].append({'owner': o, 'left': round(p['left'], 1), 'perWeek': round(p['left'] / p['weeks'], 2),
                           'eff': round(p['actual'] / p['optimal'], 4) if p['optimal'] else None,
                           'flips': p['flips'], 'weeks': p['weeks']})
    for rows in by_year.values():
        rows.sort(key=lambda r: -(r['eff'] or 0))
    return {'years': sorted(bench_raw), 'byYear': dict(by_year),
            'worstWeeks': sorted(weeks_out, key=lambda r: -r['left'])[:10],
            'costly': sorted([w for w in weeks_out if w['cost']], key=lambda r: -r['left'])[:10]}


def make_base(seasons, games, playoffs, bench_raw, owners):
    """historyBase.json: finished seasons, already built. The site loads it and adds the
    current season live from ESPN (same structure as makeBase() in historySync.js)."""
    done = []
    for y in sorted(seasons):
        if not seasons[y]['complete']:
            break
        done.append(y)
    max_year = done[-1] if done else 0
    later = [y for y in sorted(seasons) if y > max_year]
    pick = lambda o, ys: {str(y): o[y] for y in ys if y in o}
    return {'maxYear': max_year, 'seasons': pick(seasons, done), 'games': pick(games, done),
            'playoffs': pick(playoffs, done), 'bench': pick(bench_raw, done), 'benchSeed': pick(bench_raw, later),
            'owners': {y: m for y, m in owners.items() if y.isdigit() and int(y) >= max_year and isinstance(m, dict)}}


def bump_cache_buster():
    """Point index.html at the new historyData.js (?v= = content fingerprint), so browsers
    re-download it after a sync instead of showing cached stats."""
    import hashlib, re
    with open(OUT_JS, 'rb') as f:
        ver = hashlib.md5(f.read()).hexdigest()[:10]
    index = os.path.join(ROOT, 'index.html')
    if not os.path.exists(index):
        return
    with open(index) as f:
        html = f.read()
    if 'historyData.js?t=' in html:   # index.html loads it fresh on every visit: nothing to bump
        return
    new, n = re.subn(r'historyData\.js\?v=[^"\']*', f'historyData.js?v={ver}', html)
    if n == 0:
        print('  WARNING: historyData.js script tag not found in index.html; cache-buster not updated')
    elif new != html:
        with open(index, 'w') as f:
            f.write(new)
        print(f'  index.html: historyData.js?v={ver}')


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--offline', action='store_true', help='rebuild from cached Data/ files only')
    ap.add_argument('--year', type=int, action='append', help='season(s) to re-fetch (default: current)')
    ap.add_argument('--espn-s2', default=os.environ.get('ESPN_S2'))
    ap.add_argument('--swid', default=os.environ.get('ESPN_SWID'))
    ap.add_argument('--no-bench', action='store_true', help='skip lineup / bench stats')
    args = ap.parse_args()
    has_cookies = bool(args.espn_s2 and args.swid)

    today = datetime.date.today()
    this_season = today.year if today.month >= 8 else today.year - 1

    if not args.offline:
        for y in (args.year or [this_season]):
            print(f'Fetching {y} from ESPN...')
            try:
                fetch_raw_season(y, args.espn_s2, args.swid)
            except Exception as e:
                # e.g. August before ESPN renews the league, a private season without
                # cookies, or no network. Keep going with whatever is cached in Data/.
                print(f'  WARNING: could not fetch {y} ({type(e).__name__}: {e}). Using cached data.')

    raws = {}
    for y in range(FIRST_YEAR, this_season + 1):
        r = load_raw(y)
        if not (r and r.get('schedule')):
            continue
        # A new season stays off the site until its first regular-season game is final.
        if not reg_games(r):
            print(f'  {y}: no completed games yet, leaving it off the site for now')
            continue
        raws[y] = r
    owners = load_owner_map(raws)

    seasons, games, playoffs = {}, {}, {}
    for y, raw in raws.items():
        seasons[y], games[y] = build_season(y, raw, owners)
        playoffs[y] = playoff_games(raw)
    hist = build_history(seasons, games)

    bench_raw = {}
    if not args.no_bench:
        for y in sorted(raws):
            if y < 2019:
                continue
            cache_path = os.path.join(DATA, f'bench_{y}.json')
            # Seasons ESPN won't serve right now (offline, or private without cookies):
            # use what's already saved in Data/ rather than dropping them.
            if args.offline or (y < PUBLIC_FROM and not has_cookies):
                if os.path.exists(cache_path):
                    with open(cache_path) as f:
                        bench_raw[y] = json.load(f)
                continue
            thru = seasons[y]['regWeeks'] if seasons[y]['complete'] else seasons[y].get('throughWeek', 0)
            try:
                bench_raw[y] = bench_year(y, args.espn_s2, args.swid, thru)
            except Exception as e:
                print(f'  WARNING: bench stats for {y} not refreshed ({type(e).__name__}: {e}). Using cached data.')
                if os.path.exists(cache_path):
                    with open(cache_path) as f:
                        bench_raw[y] = json.load(f)
    bench = summarize_bench(bench_raw, seasons) if bench_raw else None
    fun = fun_stats(seasons, games, playoffs, bench)

    # "Synced" = when ESPN data was last pulled (newest raw season file), in local time.
    newest = max(os.path.getmtime(os.path.join(DATA, f'msuffl_{y}.json')) for y in raws)
    stamp = datetime.datetime.fromtimestamp(newest).astimezone().strftime('%b %-d, %Y %-I:%M %p %Z')
    with open(OUT_JS, 'w') as f:
        f.write(f'// GENERATED by tools/espn_sync.py on {stamp} from ESPN league {LEAGUE_ID}. Do not edit by hand:\n')
        f.write('// fix ownership in tools/owners.json and re-run the script.\n')
        f.write(f'const HISTORY_SYNCED_AT = {json.dumps(stamp)};\n')
        f.write('const HISTORY_DATA = ' + json.dumps(hist, separators=(',', ':')) + ';\n')
        f.write('const FUN_STATS = ' + json.dumps(fun, separators=(',', ':')) + ';\n')
    with open(os.path.join(ROOT, 'historyBase.json') + '.tmp', 'w') as f:
        json.dump(make_base(seasons, games, playoffs, bench_raw, owners), f, separators=(',', ':'))
    os.replace(os.path.join(ROOT, 'historyBase.json') + '.tmp', os.path.join(ROOT, 'historyBase.json'))
    bump_cache_buster()
    print(f'Wrote historyData.js: {len(hist["years"])} seasons, '
          f'{sum(len(g) for g in games.values())} regular-season games'
          + (f', bench stats for {bench["years"]}' if bench else ''))


if __name__ == '__main__':
    main()
