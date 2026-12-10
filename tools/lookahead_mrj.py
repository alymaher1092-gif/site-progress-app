"""Refresh the Mourjan monthly lookahead (dashboard.json 'lookahead') from the civil lookahead workbook, and
optionally take the week's site actuals from it into the activity list as the app's starting status.

Usage: python3 tools/lookahead_mrj.py "<NN-Mrj Civil Lookahead target ....xlsx>" ["Dec -Lookahead"] [--actuals YYYY-MM-DD]

- lookahead rows: same rule as tools/dashboard_data.py (activities whose target % at month end is above the
  Performance % at the start of the month); dashboard 'values' / 'mp' are left as they are.
- --actuals DATE: column "Actual % Complete To date" is the progress at DATE (the sheet's cut-off). For each
  activity in app/data/activities.json that is NOT tracked per element (network activities roll up from
  network.json) and whose actual % is above the activity's %, the % is raised. The sheet gives no actual dates:
  actual start = the lookahead start (no later than DATE) when the activity had none, actual finish = the
  lookahead finish (no later than DATE) when it reaches 100%. activities.json dataDate becomes DATE.
  Writes tools/lookahead-actuals.csv (also lists network activities where the sheet differs from the elements).
"""
import csv, json, os, sys, datetime as dt
import openpyxl

args = [a for a in sys.argv[1:] if not a.startswith('--')]
xlsx = args[0]
sheet = args[1] if len(args) > 1 else 'Dec -Lookahead'
cut = sys.argv[sys.argv.index('--actuals') + 1] if '--actuals' in sys.argv else None
if cut: args = [a for a in args if a != cut]
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
AF = os.path.join(ROOT, 'activities.json'); DF = os.path.join(ROOT, 'dashboard.json')
A = json.load(open(AF)); byId = {a['id']: a for a in A['activities']}
NET = json.load(open(os.path.join(ROOT, 'network.json')))['elements']
netActs = {}
for e in NET:
    for x in e['a']:
        netActs.setdefault(x[0], []).append(x)

rows = list(openpyxl.load_workbook(xlsx, read_only=True, data_only=True)[sheet].iter_rows(values_only=True))
hdr = next(i for i, r in enumerate(rows) if 'Activity ID' in r)
H = {str(v).strip(): j for j, v in enumerate(rows[hdr]) if v}
target_date = next((v for v in rows[0] if isinstance(v, dt.datetime)), None)
num = lambda v: float(v) if isinstance(v, (int, float)) else 0.0
day = lambda v: v.date().isoformat() if isinstance(v, dt.datetime) else None
la, log = [], []
for r in rows[hdr + 1:]:
    aid = r[H['Activity ID']]
    if not aid or not str(aid).startswith('MJ'):
        continue
    b, p0, t = num(r[H['Budgeted Total Cost']]), num(r[H['Performance % Complete']]), num(r[H['Target  % Complete To date']])
    if t > p0:
        la.append([aid, round(b, 2), round(p0 * 100, 1), round(t * 100, 1), day(r[H['Start']]), day(r[H['Finish']]),
                   r[H['Area']] or '', (r[H['Engineer']] or '').replace('Eng :', '').strip(), r[H['Trade (activity code)']] or ''])
    if not cut or aid not in byId:
        continue
    ac = round(num(r[H['Actual % Complete To date']]) * 100, 1); a = byId[aid]
    if aid in netActs:
        xs = netActs[aid]; W = sum(x[1] for x in xs)
        roll = round(sum((x[1] if W else 1) * x[2] for x in xs) / (W or len(xs)), 1)
        if abs(roll - ac) > 0.5:
            log.append(['network (not changed)', aid, a['n'], a['p'], ac, roll, '', ''])
        continue
    if ac <= a['p'] + 0.05:
        continue
    before = (a['p'], a['as'], a['af'])
    a['p'] = min(ac, 100.0)
    if not a['as']:
        a['as'] = min(day(r[H['Start']]) or cut, cut)
    if a['p'] >= 100 and not a['af']:
        a['af'] = max(min(day(r[H['Finish']]) or cut, cut), a['as'])
    a['s'] = 'C' if a['af'] else 'A'
    if a['af']: a['rd'] = 0.0
    log.append(['raised', aid, a['n'], before[0], a['p'], '', a['as'], a['af']])

D = json.load(open(DF))
D['lookahead'] = {'name': sheet.strip(), 'month': target_date.strftime('%Y-%m') if target_date else '',
                  'target_date': day(target_date), 'rows': la}
json.dump(D, open(DF, 'w'), separators=(',', ':'))
if cut:
    A['dataDate'] = cut
    json.dump(A, open(AF, 'w'), separators=(',', ':'), ensure_ascii=False)
    with open(os.path.join(os.path.dirname(__file__), 'lookahead-actuals.csv'), 'w', newline='') as fh:
        w = csv.writer(fh); w.writerow(['Change', 'Activity ID', 'Activity', '% before', '% sheet ' + cut, '% from elements', 'Actual start', 'Actual finish']); w.writerows(log)
print('lookahead rows', len(la), 'target SAR', round(sum(r[1] * (r[3] - r[2]) / 100 for r in la)), 'not in app', sum(1 for r in la if r[0] not in byId))
if cut:
    import collections; print(dict(collections.Counter(x[0] for x in log)))
