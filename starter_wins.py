#!/usr/bin/env python3
"""
Which NFL players have the most MSUFFL fantasy wins as a starter?

For every week ESPN has lineups for, counts each starter's result (his fantasy team's
win/loss), regular season plus championship-bracket playoff games (consolation games
excluded). Saves per-season results to Data/starter_wins.json and prints leaderboards.

Usage (from the site folder):
    pip install requests            # already installed with espn_api
    export ESPN_S2='...'  ESPN_SWID='{...}'    # needed for seasons before 2023
    python3 tools/starter_wins.py              # all seasons it can get
    python3 tools/starter_wins.py --from 2019  # a range

Finished seasons already in Data/starter_wins.json are skipped (--refresh to redo).
Never commit your cookies.
"""
import argparse, collections, datetime, json, os
import requests

LEAGUE_ID = 177640
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'Data', 'starter_wins.json')
OWNERS = os.path.join(ROOT, 'tools', 'owners.json')
POS = {1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'D/ST'}
BENCH = {20, 21}   # bench, IR


def api(year):
    if year < 2018:   # ESPN keeps older seasons under leagueHistory
        return f'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/leagueHistory/{LEAGUE_ID}?seasonId={year}&'
    return f'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/{year}/segments/0/leagues/{LEAGUE_ID}?'


def get(session, url, headers=None):
    r = session.get(url, headers=headers or {}, timeout=30)
    if r.status_code == 404 and 'leagueHistory' in url:
        raise PermissionError('ESPN has no data for this season without the league login (or none at all)')
    if r.status_code in (401, 403):
        raise PermissionError('ESPN wants the league login for this season (set ESPN_S2 and ESPN_SWID)')
    r.raise_for_status()
    j = r.json()
    return j[0] if isinstance(j, list) else j


def season(session, year, owners):
    st = get(session, api(year) + 'view=mSettings&view=mStatus&view=mTeam')
    complete = all((t.get('rankCalculatedFinal') or 0) > 0 for t in st['teams'])
    periods = st['settings']['scheduleSettings']['matchupPeriods']
    own = owners.get(str(year), {})
    players = {}   # id -> {name,pos,w,l,t,by:{owner:wins}}
    weeks_with_lineups = 0
    for mp in sorted(periods, key=int):
        for wk in periods[mp]:
            hdr = {'x-fantasy-filter': json.dumps({'schedule': {'filterMatchupPeriodIds': {'value': [int(mp)]}}})}
            j = get(session, api(year) + f'view=mMatchupScore&view=mScoreboard&scoringPeriodId={wk}', hdr)
            found = False
            for m in j.get('schedule', []):
                if m.get('matchupPeriodId') != int(mp) or 'away' not in m:
                    continue
                if m.get('playoffTierType', 'NONE') not in ('NONE', 'WINNERS_BRACKET'):
                    continue
                if m.get('winner') in (None, 'UNDECIDED'):
                    continue
                for side, res in (('home', {'HOME': 'w', 'AWAY': 'l'}.get(m['winner'], 't')),
                                  ('away', {'AWAY': 'w', 'HOME': 'l'}.get(m['winner'], 't'))):
                    me = m[side]
                    entries = (me.get('rosterForCurrentScoringPeriod') or {}).get('entries') or []
                    if entries:
                        found = True
                    owner = (own.get(str(me['teamId'])) or {}).get('owner', f"team {me['teamId']}")
                    for e in entries:
                        if e.get('lineupSlotId') in BENCH:
                            continue
                        pl = (e.get('playerPoolEntry') or {}).get('player') or {}
                        if not pl:
                            continue
                        p = players.setdefault(str(pl['id']), {'name': pl.get('fullName', '?'), 'pos': POS.get(pl.get('defaultPositionId'), ''),
                                                               'w': 0, 'l': 0, 't': 0, 'by': {}})
                        p[res] += 1
                        if res == 'w':
                            p['by'][owner] = p['by'].get(owner, 0) + 1
            weeks_with_lineups += found
    return {'complete': complete, 'weeksWithLineups': weeks_with_lineups, 'players': players}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--from', dest='first', type=int, default=2011)
    ap.add_argument('--to', dest='last', type=int, default=None)
    ap.add_argument('--refresh', action='store_true')
    args = ap.parse_args()
    today = datetime.date.today()
    last = args.last or (today.year if today.month >= 8 else today.year - 1)
    owners = json.load(open(OWNERS)) if os.path.exists(OWNERS) else {}
    saved = json.load(open(OUT)) if os.path.exists(OUT) else {}
    s = requests.Session()
    s2, swid = os.environ.get('ESPN_S2'), os.environ.get('ESPN_SWID')
    if s2 and swid:
        s.cookies.set('espn_s2', s2); s.cookies.set('SWID', swid)

    for y in range(args.first, last + 1):
        if str(y) in saved and saved[str(y)].get('complete') and not args.refresh:
            print(f'{y}: already saved'); continue
        try:
            r = season(s, y, owners)
        except Exception as e:
            print(f'{y}: skipped ({e})'); continue
        if not r['weeksWithLineups']:
            print(f'{y}: ESPN has no weekly lineups for this season'); continue
        saved[str(y)] = r
        print(f'{y}: {r["weeksWithLineups"]} weeks of lineups')
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(saved, f)
    os.replace(tmp, OUT)

    tot = collections.defaultdict(lambda: {'w': 0, 'l': 0, 't': 0, 'name': '', 'pos': '', 'by': collections.Counter()})
    for y, r in saved.items():
        if args.first <= int(y) <= last:
            for pid, p in r['players'].items():
                t = tot[pid]; t['name'], t['pos'] = p['name'], p['pos']
                for k in 'wlt': t[k] += p[k]
                t['by'].update(p['by'])
    yrs = sorted(y for y in saved if args.first <= int(y) <= last)
    print(f'\nSeasons with lineups: {", ".join(yrs) or "none"}')
    fmt = lambda t: f"{t['w']}-{t['l']}{'-' + str(t['t']) if t['t'] else ''}"
    print('\nMost fantasy wins as a starter:')
    for t in sorted(tot.values(), key=lambda t: (-t['w'], t['l']))[:20]:
        who = ', '.join(f"{o.split()[0]} {n}" for o, n in t['by'].most_common(3))
        print(f"  {fmt(t):>8}  {t['name']} ({t['pos']})  wins for: {who}")
    qual = [t for t in tot.values() if t['w'] + t['l'] >= 40]
    print('\nBest win % as a starter (40+ starts):')
    for t in sorted(qual, key=lambda t: -t['w'] / (t['w'] + t['l']))[:8]:
        print(f"  {t['w'] / (t['w'] + t['l']):.3f}  {fmt(t):>8}  {t['name']} ({t['pos']})")
    print('\nWorst win % as a starter (40+ starts):')
    for t in sorted(qual, key=lambda t: t['w'] / (t['w'] + t['l']))[:8]:
        print(f"  {t['w'] / (t['w'] + t['l']):.3f}  {fmt(t):>8}  {t['name']} ({t['pos']})")
    print(f'\nSaved to {os.path.relpath(OUT, ROOT)}')
    try:   # refresh the Hall of Fame page data
        import hall_of_fame
        hall_of_fame.build()
    except Exception as e:
        print(f'(Hall of Fame not rebuilt: {e})')


if __name__ == '__main__':
    main()
