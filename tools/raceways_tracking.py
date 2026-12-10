"""Refresh the progress of the Mourjan raceway elements (manholes / duct banks) in app/data/network.json
from the raceways tracking workbook (sheet "Activity Tracker", one row per element x XER activity).

Usage: python3 tools/raceways_tracking.py "<Raceways tracking .xlsx>" [--check]

Only the tracking-sheet progress of each element activity is replaced: Amount, Progress %, Actual Start and
Actual Finish ([activity, amount, %, start, finish] in network.json). Elements, names, positions and links are
kept. Rows of the sheet whose element / activity is not in network.json are listed, not added.
--check: report the differences without writing. Writes tools/raceways-tracking-changes.csv.
"""
import csv, json, os, sys
import openpyxl

ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
NF = os.path.join(ROOT, 'network.json')
day = lambda v: v.strftime('%Y-%m-%d') if v else None
num = lambda v: float(v) if isinstance(v, (int, float)) else 0.0

R = list(openpyxl.load_workbook(sys.argv[1], read_only=True, data_only=True)['Activity Tracker'].iter_rows(values_only=True))
H = R[2]
rows = {}
for r in R[3:]:
    d = dict(zip(H, r))
    if d.get('Element ID') and d.get('XER Activity ID'):
        rows.setdefault((d['Element ID'], d['XER Activity ID']), []).append(d)
sheet = {}  # several sheet rows (e.g. RFT lower / upper layer) can share one element activity: amounts add up,
for k, rs in rows.items():  # % is amount-weighted (plain average when no amounts), start = first, finish = last if all done
    am = [num(d['Amount']) for d in rs]; W = sum(am)
    pct = sum(a * num(d['Progress %']) for a, d in zip(am, rs)) / W if W else sum(num(d['Progress %']) for d in rs) / len(rs)
    st = sorted(day(d['Actual Start']) for d in rs if d['Actual Start'])
    fin = [day(d['Actual Finish']) for d in rs]
    sheet[k] = [round(W, 2), round(pct * 100, 1), st[0] if st else None, max(fin) if all(fin) else None]

N = json.load(open(NF))
log, seen = [], set()
for e in N['elements']:
    if not e['net'].startswith('Raceways'):
        continue
    for x in e['a']:
        v = sheet.get((e['k'], x[0]))
        if v is None:
            log.append(['not in sheet', e['k'], x[0], x[1:], '']); continue
        seen.add((e['k'], x[0]))
        if x[1:] != v:
            log.append(['changed', e['k'], x[0], x[1:], v]); x[1:] = v
for k in sheet.keys() - seen:
    log.append(['not in app', k[0], k[1], '', sheet[k]])
if '--check' not in sys.argv:
    json.dump(N, open(NF, 'w'), separators=(',', ':'))
with open(os.path.join(os.path.dirname(__file__), 'raceways-tracking-changes.csv'), 'w', newline='') as fh:
    w = csv.writer(fh); w.writerow(['Change', 'Element ID', 'Activity ID', 'Before [amount, %, start, finish]', 'After']); w.writerows(log)
import collections
print(dict(collections.Counter(x[0] for x in log)))
