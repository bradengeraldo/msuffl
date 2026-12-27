#!/usr/bin/env python3
"""
Which NFL players have been on the most MSUFFL championship rosters?

Pulls each champion's roster for its title week from ESPN (espn-api), saves it to
Data/champion_rosters.json, and prints the players who appear on the most title teams.

Usage (from the site folder):
    pip install espn_api
    export ESPN_S2='...'  ESPN_SWID='{...}'    # needed for seasons before 2023
    python3 tools/champion_rosters.py

Seasons already saved in Data/champion_rosters.json are skipped; pass --refresh to
re-fetch them. Never commit your cookies.
"""
import argparse, json, os, sys
from collections import defaultdict

LEAGUE_ID = 177640
FIRST_YEAR = 2011
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'Data', 'champion_rosters.json')
OWNERS = os.path.join(ROOT, 'tools', 'owners.json')
POS = {1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'D/ST'}


def league_raw(year, s2, swid, params):
    from espn_api.football import League
    kw = {'league_id': LEAGUE_ID, 'year': year}
    if s2 and swid:
        kw.update(espn_s2=s2, swid=swid)
    lg = League(**kw)
    raw = lg.espn_request.league_get(params=params)
    return raw[0] if isinstance(raw, list) else raw


def champion_roster(year, s2, swid, owners):
    base = league_raw(year, s2, swid, {'view': ['mTeam', 'mSettings', 'mStatus']})
    champ = next((t for t in base['teams'] if (t.get('rankCalculatedFinal') or 0) == 1), None)
    if not champ:
        return None, 'season not finished'
    periods = base['settings']['scheduleSettings'].get('matchupPeriods', {})
    last_period = max(int(k) for k in periods) if periods else None
    final_week = (base.get('status') or {}).get('finalScoringPeriod') or (
        max(periods[str(last_period)]) if last_period else 17)
    raw = league_raw(year, s2, swid, {'view': ['mRoster'], 'scoringPeriodId': final_week})
    team = next((t for t in raw.get('teams', []) if t['id'] == champ['id']), None)
    entries = ((team or {}).get('roster') or {}).get('entries') or []
    if not entries:
        return None, 'ESPN has no roster for this season'
    name = champ.get('name') or f"{champ.get('location', '')} {champ.get('nickname', '')}"
    o = owners.get(str(year), {}).get(str(champ['id']), {})
    players = []
    for e in entries:
        pl = (e.get('playerPoolEntry') or {}).get('player') or {}
        if not pl:
            continue
        players.append({'id': pl.get('id', e.get('playerId')), 'name': pl.get('fullName', '?'),
                        'pos': POS.get(pl.get('defaultPositionId'), '')})
    return {'team': name.strip(), 'owner': ' & '.join([o.get('owner', '?')] + o.get('coOwners', [])),
            'week': final_week, 'players': players}, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--refresh', action='store_true')
    ap.add_argument('--espn-s2', default=os.environ.get('ESPN_S2'))
    ap.add_argument('--swid', default=os.environ.get('ESPN_SWID'))
    ap.add_argument('--last', type=int, default=None, help='last season to include (default: latest finished)')
    args = ap.parse_args()
    owners = json.load(open(OWNERS)) if os.path.exists(OWNERS) else {}
    saved = json.load(open(OUT)) if os.path.exists(OUT) else {}
    import datetime
    today = datetime.date.today()
    last = args.last or (today.year if today.month >= 8 else today.year - 1)

    for y in range(FIRST_YEAR, last + 1):
        if str(y) in saved and not args.refresh:
            continue
        try:
            r, why = champion_roster(y, args.espn_s2, args.swid, owners)
        except Exception as e:
            r, why = None, f'{type(e).__name__}: {e}'
        if r:
            saved[str(y)] = r
            print(f'{y}: {r["owner"]} ({r["team"]}), {len(r["players"])} players, week {r["week"]}')
        else:
            print(f'{y}: skipped ({why})')
    tmp = OUT + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(saved, f, indent=1)
    os.replace(tmp, OUT)

    count = defaultdict(list); names = {}
    for y, r in sorted(saved.items()):
        for p in r['players']:
            key = p['id'] if p['id'] is not None else p['name']
            if y not in count[key]:
                count[key].append(y)
            names[key] = f"{p['name']} ({p['pos']})" if p['pos'] else p['name']
    ranked = sorted(count.items(), key=lambda kv: (-len(kv[1]), names[kv[0]]))
    print(f'\nChampionship rosters found: {len(saved)} seasons ({", ".join(sorted(saved))})')
    print('Players on the most title rosters:')
    for key, years in ranked[:15]:
        if len(years) < 2:
            break
        who = '; '.join(f'{y} {saved[y]["owner"].split(" & ")[0].split()[0]}' for y in years)
        print(f'  {len(years)}  {names[key]:28s} {who}')
    if not ranked or len(ranked[0][1]) < 2:
        print('  No player was on more than one title roster.')
    print(f'\nSaved to {os.path.relpath(OUT, ROOT)}')
    try:   # refresh the Hall of Fame page data
        import hall_of_fame
        hall_of_fame.build()
    except Exception as e:
        print(f'(Hall of Fame not rebuilt: {e})')


if __name__ == '__main__':
    main()
