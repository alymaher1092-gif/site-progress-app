"""Set the Mourjan lookahead (dashboard.json 'lookahead') from the lookahead file of the layout handoff package.

Usage: python3 tools/lookahead_handoff.py "<MRJ_Layout_handoff>/lookahead_jan27.json" "<month YYYY-MM>"
The same row as tools/lookahead_mrj.py: [id, budget, % now, target %, start, finish, area, engineer, trade]. The package has
no engineer names: they are taken from the present lookahead when one engineer has the building's work there.
Budget = the value of the activity in the package (target amount / % to do), else the dashboard value.
"""
import collections, json, os, sys, datetime as dt

ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
J = json.load(open(sys.argv[1], encoding='utf-8')); month = sys.argv[2]
A = {a['id']: a for a in json.load(open(os.path.join(ROOT, 'activities.json')))['activities']}
DF = os.path.join(ROOT, 'dashboard.json'); D = json.load(open(DF))
day = lambda s: dt.datetime.strptime(s, '%d-%b-%y').date().isoformat() if s else None
eng = collections.defaultdict(set)
for r in D['lookahead']['rows']:
    if r[7] and r[0] in A: eng[(A[r[0]]['a'], A[r[0]]['b'])].add(r[7])
rows, out, dates = [], [], 0
for f in J['activities']:
    aid, p0, t, amt = f[0], float(f[5] or 0), float(f[6] or 0), float(f[7] or 0)
    if aid not in A: out.append(aid); continue
    if t <= p0: continue
    a = A[aid]; e = eng.get((a['a'], a['b']), set())
    s, fi = day(f[11]), day(f[12])
    if s and fi and s > fi: s = fi; dates += 1
    rows.append([aid, round(amt / (t - p0), 2) if amt else D['values'].get(aid, [0])[0], round(p0 * 100, 1), round(t * 100, 1), s, fi, a['a'], next(iter(e)) if len(e) == 1 else '', a['t']])
D['lookahead'] = {'name': dt.date.fromisoformat(month + '-01').strftime('%b') + ' -Lookahead', 'month': month,
                  'target_date': dt.datetime.strptime(J['target_date'], '%d-%b-%Y').date().isoformat(), 'rows': rows}
json.dump(D, open(DF, 'w'), separators=(',', ':'))
print('rows', len(rows), 'target SAR', round(sum(r[1] * (r[3] - r[2]) / 100 for r in rows)), '(package', round(J['kpis']['target']), ') | not in the app', len(out), out[:10], '| with engineer', sum(1 for r in rows if r[7]), '| start after finish', dates)
