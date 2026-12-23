"""Turn the combined Mourjan tracking sheet ("43-Tracking sheet almourjan Civil.xlsx", infra + raceways + buildings in one
workbook) into a clean workbook that the existing tools read, and optionally list buildings that differ from P6.

Usage: python3 tools/tracker_mrj.py "<combined tracking .xlsx>" "<clean .xlsx>" [--cut YYYY-MM-DD] [--buildings diff.csv]
Run after tools/mrj_xer.py. Then:
  tools/infra_tracking.py "<clean>" --data-date <cut>      infra elements
  tools/raceways_tracking.py "<clean>" --add               raceway manholes, duct banks, HV handholes
  tools/layout_v45.py ...                                  places the new ones on the map
  tools/tracking_template.py "<clean>" "<clean>"           tracking tabs of the P6 export

What is cleaned:
- sheets get their old names: 'Element Activities', 'Sumps & Valve Chambers', 'Activity Tracker'; helper columns after
  "Remarks" are dropped; formulas that repeat down a column stay formulas, any other formula becomes its value;
- % cells that Excel shows as a time or a date become the number behind them; actual dates that are not dates
  (text, small numbers) or later than --cut are emptied and listed;
- the HRSG Oily / Storm zone items (LINES, MH-CH) are split over the pipes and chambers the app already has for that zone
  (tools/split_hrsg_zones.py), each with an equal share and the zone's progress.
"""
import csv, datetime as dt, json, os, re, sys, warnings
import openpyxl

warnings.filterwarnings('ignore')
args = sys.argv[1:]
def opt(n):
    if n not in args: return None
    i = args.index(n); v = args[i + 1]; del args[i:i + 2]; return v
CUT, BLD = opt('--cut'), opt('--buildings')
SRC, DST = args
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
NET = json.load(open(os.path.join(ROOT, 'network.json')))['elements']
bad = []


def num(v):
    if isinstance(v, dt.time): return (v.hour * 3600 + v.minute * 60 + v.second) / 86400
    if isinstance(v, dt.datetime): return (v - dt.datetime(1899, 12, 30)).total_seconds() / 86400
    return float(v) if isinstance(v, (int, float)) else 0.0


def date(v, where):
    if v is None or v == '': return None
    if isinstance(v, (int, float)) and 44000 < v < 48000: v = dt.datetime(1899, 12, 30) + dt.timedelta(days=int(v))  # Excel day number
    if isinstance(v, dt.datetime) and v.year > 2020 and not (CUT and v.date().isoformat() > CUT): return v
    bad.append((*where, str(v))); return None


def pieces(eid):
    m = re.match(r'(HRSG-1\d-(?:OILY|STOR))-\w+Zone(G1\d)-(LINES|MH-CH)$', eid or '')
    if not m: return None
    pre = f'{m.group(1)}-{m.group(2)}-'
    return [e for e in NET if e['k'].startswith(pre) and e['t'].startswith('Pipe') == (m.group(3) == 'LINES')] or None


F, V = openpyxl.load_workbook(SRC, read_only=True), openpyxl.load_workbook(SRC, read_only=True, data_only=True)
out = openpyxl.Workbook(); out.remove(out.active)
SHEETS = [('Element Activities', 'Element Activities', '% Actual', 'Activity ID'), ('Sumps ', 'Sumps & Valve Chambers', '% Actual', 'Activity ID'),
          ('R.Activity Tracker', 'Activity Tracker', 'Progress %', 'XER Activity ID')]
nsplit = 0
for src, dst, cp, ca in SHEETS:
    f = list(F[src].iter_rows(values_only=True)); v = list(V[src].iter_rows(values_only=True))
    head = list(v[2]); n = head.index('Remarks') + 1; ix = {h: i for i, h in enumerate(head[:n])}
    ws = out.create_sheet(dst)
    for r in v[:2]: ws.append([x for x in r[:n]])
    ws.append(head[:n])
    keep = [(i, f[i], list(v[i][:n])) for i in range(3, len(v)) if v[i][ix['Element ID']] and v[i][ix[ca]]]
    tm = {}  # column -> formula repeated down the whole column
    gen = lambda s, row: re.sub(r'(?<=[A-Z])%d(?!\d)' % row, '{r}', s)
    for c in range(n):
        fs = [(i, r[c]) for i, r, _ in keep]
        if all(isinstance(x, str) and x.startswith('=') for _, x in fs):
            t = {gen(x, i + 1) for i, x in fs}
            if len(t) == 1 and '!' not in next(iter(t)): tm[c] = t.pop()
    for i, _, r in keep:
        r[ix[cp]] = round(min(max(num(r[ix[cp]]), 0), 1), 4)
        for c in ('Actual Start', 'Actual Finish'):
            r[ix[c]] = date(r[ix[c]], (dst, r[ix['Element ID']], r[ix[ca]], c))
        ps = pieces(r[ix['Element ID']]); rows = [r]
        if ps:
            nsplit += 1; rows = []
            for j, e in enumerate(ps):
                q = list(r); q[ix['Key']] = f"{r[ix['Key']]}-{j + 1}"; q[ix['Element']] = e['n']; q[ix['Element ID']] = e['k']; q[ix['Type']] = e['t']
                q[ix['Share of activity']] = num(r[ix['Share of activity']]) / len(ps); q[ix['Amount']] = num(r[ix['Amount']]) / len(ps)
                rows.append(q)
        for q in rows:
            k = ws.max_row + 1
            for c, t in tm.items(): q[c] = t.replace('{r}', str(k))
            ws.append(q)
    print(dst, ws.max_row - 3, 'rows, formula columns', [head[c] for c in tm])
# infra_tracking.py reads the data date here
ws = out.create_sheet('Element Tracker'); ws.append(['Data date', dt.datetime.fromisoformat(CUT) if CUT else None])
out.save(DST)
print('zone rows split', nsplit, '| dates not usable', len(bad))
for b in bad: print('  ', *b)

if BLD:
    A = {a['id']: a for a in json.load(open(os.path.join(ROOT, 'activities.json')))['activities']}
    R = list(V['Buildings'].iter_rows(values_only=True))
    h = next(i for i, r in enumerate(R) if 'Actual%' in r); H = list(R[h])
    ci, cx = H.index('Activity Status') - 2, H.index('Actual%')  # two "Activity ID_DIV" columns: the second holds the P6 ID
    rows = []
    for r in R[h + 1:]:
        a = A.get(r[ci])
        if a and isinstance(r[cx], (int, float, dt.time, dt.datetime)) and abs(num(r[cx]) * 100 - a['p']) > 0.5:
            rows.append([a['id'], a['n'], a['a'], a['b'], a['p'], round(num(r[cx]) * 100, 1), 'sheet ahead' if num(r[cx]) * 100 > a['p'] else 'P6 ahead'])
    with open(BLD, 'w', newline='', encoding='utf-8-sig') as fh:
        w = csv.writer(fh); w.writerow(['Activity ID', 'Activity', 'Area', 'Building', 'P6 %', 'Tracking sheet %', 'Which is ahead']); w.writerows(rows)
    print('buildings that differ from P6', len(rows))
