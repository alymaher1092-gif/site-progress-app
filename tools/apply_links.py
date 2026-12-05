"""Split shared layout buildings into parts linked to their own P6 activities, from Aly's
link drawings (Layout out door transformer.pdf, Layout UEY.pdf, Layout UHY.pdf, 5-Dec-2026).
Run after tools/dash_layout.py:  python3 tools/apply_links.py
Writes the part links into app/data/layout.json and a check list to app/data/part-links.csv.

- Outdoor transformers (GT units): the shape west of the Unit Electrical Container is "West"
  (UBD2.W), the one north of it is "North" (UBD2.N).
- Fuel Transfer Bridge Structure (GT units, P6 UHY.N01-N04): the drawing numbers the pads
  No 04, 03, 02, 01 from west to east. GT-11 has no No 04 in P6.
- Pipe bridge and racks (HRSG / Steam, P6 UEY): Footing 01 is the big footing beside each HRSG;
  HRSG-11 and HRSG-12 also have Footings 02 and 03 east of it (not drawn in the layout, so they
  are added here from the PDF, about +-1.5 m); Steam has Footings 01-03 (drawn).
  P6 files these under the next area code, so they are matched by activity name.
"""
import json, os, re
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
L = json.load(open(os.path.join(ROOT, 'layout.json')))
A = json.load(open(os.path.join(ROOT, 'activities.json')))['activities']
B = {b['id']: b for b in L['buildings']}
U = {'GT-11': ('g11', '11'), 'GT-12': ('g12', '12'), 'GT-13': ('', '13')}
rows = []

def ids_prefix(p):
    return sorted(a['id'] for a in A if a['id'].startswith(p))

def name_ids(unit, n):
    rx = re.compile(rf'Pipe bridge and racks -{re.escape(unit)} - Footing 0?{n}\b')
    return sorted(a['id'] for a in A if rx.search(a['n']))

def setpart(b, s, part, ids):
    s['part'] = part; s['ids'] = ids
    rows.append((b['area'], b['name'], part, len(ids), ids[0].rsplit('.', 1)[0] if ids else '(none in P6)'))

def rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

for area, (pfx, n) in U.items():
    # outdoor transformers
    b = B[pfx + 'b28']
    for s in b['shapes']:
        cx = sum(p[0] for p in s['pts']) / len(s['pts'])
        side = 'W' if cx < min(p[0] for p in B[pfx + 'b39']['shapes'][0]['pts']) else 'N'
        setpart(b, s, 'West' if side == 'W' else 'North', ids_prefix(f'MJCS{n}.UBD2.{side}.'))
    b['ids'] = sorted({i for s in b['shapes'] for i in s['ids']})
    # fuel transfer bridge pads, west to east = No 04, 03, 02, 01
    b = B[pfx + 'b29']
    for k, s in enumerate(sorted(b['shapes'], key=lambda s: min(p[0] for p in s['pts']))):
        no = 4 - k
        setpart(b, s, f'No {no:02d}', ids_prefix(f'MJCS{n}.UHY.N{no:02d}.'))
    b['ids'] = sorted({i for s in b['shapes'] for i in s['ids']})
    b['name'] = 'Fuel transfer bridge structure'

# HRSG pipe bridge footings. PDF scale 5.42 px/m; anchored on the NE corner of each Footing 01.
K = 5.42
for area, pfx, anchor, extra in [
        ('HRSG-11', 'h11', (678, 629), {2: (567, 860, 672, 899), 3: (615, 820, 670, 847)}),
        ('HRSG-12', 'h12', (675, 927), {2: (567, 1158, 672, 1197), 3: (615, 1118, 670, 1145)}),
        ('HRSG-13', 'h13', None, {})]:
    b = B[pfx + 'b04']; unit = area
    px0, py0 = anchor or (0, 0)
    f1 = b['shapes'][0]
    X0 = min(p[0] for p in f1['pts']); Y1 = max(p[1] for p in f1['pts'])
    setpart(b, f1, 'Footing 01', name_ids(unit, 1))
    b['shapes'] = [f1]
    for no, (a, c, d, e) in extra.items():
        s = {'pts': rect(round(X0 + (c - py0) / K, 2), round(Y1 + (a - px0) / K, 2), round(X0 + (e - py0) / K, 2), round(Y1 + (d - px0) / K, 2)), 'added': 1}
        b['shapes'].append(s); setpart(b, s, f'Footing {no:02d}', name_ids(unit, no))
    b['ids'] = sorted({i for s in b['shapes'] for i in s['ids']})
    b['name'] = 'Pipe bridge and racks'
    xs = [p[0] for s in b['shapes'] for p in s['pts']]; ys = [p[1] for s in b['shapes'] for p in s['pts']]
    b['bb'] = [min(xs), min(ys), max(xs), max(ys)]

# Steam: shapes by size/position: big west one = Footing 01, north one = Footing 02, east strip = Footing 03
b = B['stb07']
for s in b['shapes']:
    xs = [p[0] for p in s['pts']]; ys = [p[1] for p in s['pts']]
    no = 3 if min(xs) > 4945 else 2 if min(ys) > 9967.8 else 1
    setpart(b, s, f'Footing {no:02d}', name_ids('Steam-10', no))
b['ids'] = sorted({i for s in b['shapes'] for i in s['ids']})
b['name'] = 'Pipe bridge and racks'

# an activity now linked to a part belongs only to that building
own = {}
for b in L['buildings']:
    for s in b['shapes']:
        for i in s.get('ids', []): own[i] = b['id']
for b in L['buildings']:
    b['ids'] = [i for i in b['ids'] if own.get(i, b['id']) == b['id']]
json.dump(L, open(os.path.join(ROOT, 'layout.json'), 'w'), separators=(',', ':'))
with open(os.path.join(ROOT, '..', '..', 'tools', 'part-links.csv'), 'w') as f:
    f.write('Area,Building,Part,P6 activities,Activity ID prefix\n')
    for r in rows: f.write(','.join(str(x) for x in r) + '\n')
for r in rows: print(r)
