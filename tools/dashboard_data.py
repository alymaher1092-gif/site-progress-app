"""Build app/data/dashboard.json for the Dashboard tab.

Usage: python3 tools/dashboard_data.py <Mourjan_Dashboard_Export folder> <monthly lookahead .xlsx> [sheet name]

- values: per activity, value of work (SAR, P6 MR.CIVIL.UNIT PRICE) and baseline start / finish,
  from the dashboard export (baseline Rev.05-BL-1). Planned to date = value x elapsed share of baseline.
- lookahead: the agreed monthly target from the lookahead sheet: per activity budget, % at the
  start of the month, target % at month end, and the lookahead start / finish.
"""
import json, os, sys, datetime as dt
import openpyxl

src, xlsx = sys.argv[1], sys.argv[2]
sheet = sys.argv[3] if len(sys.argv) > 3 else 'Dec -Lookahead'
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
mine = {a['id'] for a in json.load(open(os.path.join(ROOT, 'activities.json')))['activities']}

acts = json.load(open(os.path.join(src, 'data', 'activities.json')))
values = {}
for a in acts:
    if a['activity_id'] in mine and a.get('price'):
        values[a['activity_id']] = [round(a['price'], 2), a.get('baseline_start'), a.get('baseline_finish')]
vers = json.load(open(os.path.join(src, 'data', '_versions.json')))

wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
ws = wb[sheet]
rows = list(ws.iter_rows(values_only=True))
hdr = next(i for i, r in enumerate(rows) if r[5] == 'Activity ID')
H = {str(v).strip(): j for j, v in enumerate(rows[hdr]) if v}
target_date = rows[0][13]
num = lambda v: float(v) if isinstance(v, (int, float)) else 0.0
day = lambda v: v.date().isoformat() if isinstance(v, dt.datetime) else None
la = []
for r in rows[hdr + 1:]:
    aid = r[H['Activity ID']]
    if not aid or not str(aid).startswith('MJ'):
        continue
    b, p0, t = num(r[H['Budgeted Total Cost']]), num(r[H['Performance % Complete']]), num(r[H['Target  % Complete To date']])
    if t <= p0:
        continue
    la.append([aid, round(b, 2), round(p0 * 100, 1), round(t * 100, 1), day(r[H['Start']]), day(r[H['Finish']]),
               r[H['Area']] or '', (r[H['Engineer']] or '').replace('Eng :', '').strip(), r[H['Trade (activity code)']] or ''])

out = {
    'baseline': vers if isinstance(vers, dict) else {},
    'values': values,
    'lookahead': {'name': sheet.strip(), 'month': target_date.strftime('%Y-%m') if isinstance(target_date, dt.datetime) else '',
                  'target_date': day(target_date), 'rows': la},
}
json.dump(out, open(os.path.join(ROOT, 'dashboard.json'), 'w'), separators=(',', ':'))
print('values', len(values), round(sum(v[0] for v in values.values())), 'lookahead rows', len(la),
      'target', round(sum(r[1] * (r[3] - r[2]) / 100 for r in la)), 'not in app list', sum(1 for r in la if r[0] not in mine))
