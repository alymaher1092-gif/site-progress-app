"""Rebuild the Mourjan infra network elements (app/data/network.json) from the infra tracking sheet.

Usage: python3 tools/infra_tracking.py "<NN-MRJ_Infra_Tracking_Sheet.xlsx>" [--data-date YYYY-MM-DD]
(--data-date: cut-off of the progress in the sheet when its "Data date" cell was not updated, e.g. sheet 15 = 03-Dec-26)
Then run: tools/infra_dxf.py "<19- Mech ... .dxf>" → tools/dxf_names.py "<annotation-report.xlsx>" →
tools/cad_template.py, and tools/tracking_template.py "<infra sheet>" "<raceways sheet>" for the export tabs.

Elements come from the sheets "Element Activities" and "Sumps & Valve Chambers" (one row per element x activity).
- An element whose Element ID is already in network.json keeps its map position and name fixes
  (p, l, n, n0, dn, ...); its activities, amounts and tracking-sheet progress are replaced.
- New Element IDs are added (placed on the map by the next tools); elements no longer in the sheet are removed.
- Raceway elements (from the raceways tracking sheet) are not touched.
Only activities that are in app/data/activities.json are kept. Writes tools/infra-tracking-changes.csv.
"""
import collections, csv, json, os, sys
import openpyxl

ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
wb = openpyxl.load_workbook(sys.argv[1], read_only=True, data_only=True)
mine = {a['id'] for a in json.load(open(os.path.join(ROOT, 'activities.json')))['activities']}
day = lambda v: v.strftime('%Y-%m-%d') if v else None

rows = collections.OrderedDict()
for sh in ('Element Activities', 'Sumps & Valve Chambers'):
    R = list(wb[sh].iter_rows(values_only=True)); H = R[2]
    for r in R[3:]:
        d = dict(zip(H, r))
        if d.get('Element ID') and d.get('Activity ID'):
            rows.setdefault(d['Element ID'], []).append(d)
dd = next(r[1] for r in wb['Element Tracker'].iter_rows(values_only=True, max_row=3) if r[0] == 'Data date')

NF = os.path.join(ROOT, 'network.json')
N = json.load(open(NF))
old = {e['k']: e for e in N['elements']}
race = lambda e: e['net'].startswith('Raceways')
out, log, seen = [], [], set()


def make(k, rs, e=None):
    f = rs[0]
    e = dict(e) if e else {'k': k, 'n': str(f['Element']).strip()}
    e.update(net=f['Network'], g=f['Group'], t=f['Type'])
    e['a'] = [[r['Activity ID'], round(float(r['Amount'] or 0), 2), round(float(r['% Actual'] or 0) * 100, 1), day(r['Actual Start']), day(r['Actual Finish'])]
              for r in rs if r['Activity ID'] in mine]
    return e


for e in N['elements']:
    if race(e):
        out.append(e); continue
    if e['k'] not in rows:
        log.append(['removed', e['k'], e['net'], e['g'], e.get('n0', e['n']), len(e['a'])]); continue
    ne = make(e['k'], rows[e['k']], e); seen.add(e['k'])
    if sorted(map(str, ne['a'])) != sorted(map(str, e['a'])) or (ne['net'], ne['g'], ne['t']) != (e['net'], e['g'], e['t']):
        log.append(['changed', e['k'], ne['net'], ne['g'], ne['n'], len(ne['a'])])
    out.append(ne)
for k, rs in rows.items():
    if k in seen: continue
    ne = make(k, rs)
    # after the last element of the same network and group (else of the network)
    at = max([i for i, x in enumerate(out) if x['net'] == ne['net'] and x['g'] == ne['g']] or [i for i, x in enumerate(out) if x['net'] == ne['net']] or [len(out) - 1])
    out.insert(at + 1, ne)
    log.append(['added', k, ne['net'], ne['g'], ne['n'], len(ne['a'])])

N['elements'] = out
N['dataDate'] = sys.argv[sys.argv.index('--data-date') + 1] if '--data-date' in sys.argv else day(dd) or N.get('dataDate')
json.dump(N, open(NF, 'w'), separators=(',', ':'))
with open(os.path.join(os.path.dirname(__file__), 'infra-tracking-changes.csv'), 'w', newline='') as fh:
    w = csv.writer(fh); w.writerow(['Change', 'Element ID', 'Network', 'Group', 'Element', 'Activities']); w.writerows(log)
c = collections.Counter(x[0] for x in log)
print('infra elements', sum(1 for e in out if not race(e)), dict(c))
for kind in ('added', 'removed'):
    print(kind, dict(collections.Counter(x[2] + ' / ' + x[3] for x in log if x[0] == kind)))
