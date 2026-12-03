"""Build app/data/layout.json and app/data/plans/*.svg from the Mourjan dashboard export.

Usage: python3 tools/dash_layout.py <Mourjan_Dashboard_Export folder>

The dashboard keeps each area plan in local metres. Its own notes give the link to
the plant grid of the site layout: x = X - 4966, y = 10090 - Y for the overall plan
(each area offset by X0/Y0 below), and x = X - 4885, y = 10705 - Y for the HV route.
"""
import json, os, re, shutil, sys
from collections import defaultdict

SRC = sys.argv[1]
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app')

X0 = {'GT-11': 0, 'GT-12': 55, 'GT-13': 110, 'HRSG-13': 110, 'HRSG-12': 55, 'HRSG-11': 0, 'Steam': -82, 'Common': -52,
      'CT-10': -81, 'CT-20': 197, 'Admin': -148, 'Site infra': -285}
Y0 = {'GT-11': 0, 'GT-12': 0, 'GT-13': 0, 'HRSG-13': 112, 'HRSG-12': 112, 'HRSG-11': 112, 'Steam': 0, 'Common': 2,
      'CT-10': 224, 'CT-20': 190, 'Admin': 40, 'Site infra': -20}
PH = {'HRSG-13': 88, 'HRSG-12': 88, 'HRSG-11': 88, 'Steam': 144, 'Common': 42, 'CT-10': 62, 'CT-20': 122, 'Admin': 31,
      'Site infra': 340, 'HV': 630}
PW = {'Steam': 76, 'Common': 40, 'CT-10': 254, 'CT-20': 292, 'Admin': 58, 'Site infra': 780, 'HV': 550}
IMG = {'GT-13': '7241b58dca496a02cefedb1d48a791ad', 'GT-12': '8a3b142b2664d04154d8e0cd26df6932',
       'GT-11': 'dc1016b99eeb8816cb8c56b962b3ddb8', 'HRSG-13': '2da0a0934148095a5d1b6772e2b21f38',
       'HRSG-12': '53d571abe4577482977ef7e555a4024a', 'HRSG-11': '82aca11607cb56aa467bd51bd7c91262',
       'Steam': '0c47fd0c65ab6232eef34e5be525d2d7', 'Common': 'fe0434437efd53fa24257acd23da4e58',
       'CT-10': 'bad0a6276ce813f229dbd57fb3bddfb2', 'CT-20': '6f5bc1dcdc1ab27b7cdad32e3495d8a9',
       'Admin': '9ccc54e996c944b58c24c61c91565749', 'Site infra': 'b97874ef7c83fff25e4e70b75c03c2fe',
       'HV': 'a250cc3fd42c8a5d615ff3a1879b02cc'}
# Order of the area buttons on the map (Site infra holds the outside networks, drawn first = underneath).
ORDER = ['Site infra', 'GT-13', 'GT-12', 'GT-11', 'HRSG-13', 'HRSG-12', 'HRSG-11', 'Steam', 'Common', 'CT-10', 'CT-20', 'Admin', 'HV']


def to_grid(area, x, y):
    if area == 'HV':
        return round(x + 4885, 2), round(10705 - y, 2)
    return round(x + X0[area] + 4966, 2), round(10090 - (y + Y0[area]), 2)


def plan_bounds(area):
    w, h = PW.get(area, 70), PH.get(area, 128)
    (a, d), (c, b) = to_grid(area, 0, 0), to_grid(area, w, h)
    return [a, b, c, d]


def pts(s):
    return [tuple(map(float, p.split(','))) for p in s.split()]


def load(name):
    return json.load(open(os.path.join(SRC, 'data', name + '.json')))


acts = load('activities')
buildings = {b['building_id']: b for b in load('buildings')}
shapes = load('foundations')
nets = load('hrsg_networks')
mine = {a['id'] for a in json.load(open(os.path.join(ROOT, 'data', 'activities.json')))['activities']}
network = json.load(open(os.path.join(ROOT, 'data', 'network.json')))['elements']

# --- match drawn network shapes to the per-element tracking (network.json) ---
by_net = defaultdict(dict)
for e in network:
    by_net[e['net']][e['n'].upper()] = e
    by_net[e['net']][e['n'].split(' (')[0].upper()] = e


def unit_of(area):
    return area.replace('HRSG-', 'HRSG-').replace('GT-', 'GT-')


def match(area, bname, label):
    if not label:
        return None
    L = label.upper().strip()
    cands = []
    if bname.startswith(('Manholes', 'Duct banks')):
        nets_ = ['Raceways ' + area]
        m = re.match(r'DUCT BET\. MH-(\d+) & MH-(\d+)', L)
        f = re.match(r'DUCT FROM MH-(\d+)', L)
        if L.startswith('MH-'):
            cands = [L]
        elif m:
            a, b = m.groups()
            cands = [f'DB MH-{a}', f'DB MH-{b}', f'DB {a}/{b}', f'DB {b}/{a}', f'DB {int(a)}/{int(b)}', f'DB {int(b)}/{int(a)}']
        elif f:
            a = f.group(1)
            cands = [f'DB MH-{a}', f'DB 0/{a}', f'DB 0/{int(a)}']
    elif bname.startswith('Chemical network'):
        nets_ = ['Chemical Network - ' + area]
        m = re.match(r'DRAIN POINT CH-([\d.]+)', L)
        cands = [f'CH-DP-{m.group(1)}'] if m else [L.replace('LINE ', '')]
    elif bname.startswith('Oily network'):
        nets_ = ['Oily Network - ' + area]
        m = re.match(r'DRAIN POINT CH-([\d.]+)', L)
        cands = [f'DP-OILY-{m.group(1)}'] if m else [L.replace('LINE ', '')]
    elif bname.startswith('Chemical sump'):
        nets_ = ['Chemical Network - ' + area]
        cands = ['CHEMICALSUMPPUMP SUMP']
    elif bname.startswith('Oily sump'):
        nets_ = ['Oily Network - ' + area]
        cands = ['OILYSUMPPUMP-GSUT SUMP' if 'GSUT' in bname else 'OILYSUMPPUMP-GT SUMP']
    elif bname.startswith('Storm network') and area != 'Site infra':
        nets_ = ['Storm networks - ' + area]
        cands = [L]
    elif area == 'Site infra':
        nets_ = ['Storm Water', 'Sea Water', 'Sewage', 'Oily Wastewater']
        cands = [L, L.replace('MH ', 'MH-')]
    else:
        return None
    cands = cands + [re.sub(r'^PIPE ', 'P ', c) for c in cands]
    # GT-12 and GT-11 are copies of the GT-13 drawing: their tracking names end .4 / .5 instead of .3
    suf = {'GT-12': '.4', 'GT-11': '.5', 'HRSG-12': '.4', 'HRSG-11': '.5'}.get(area)
    if suf:
        cands = [re.sub(r'\.3(?=$|\b)', suf, c) for c in cands] + cands
    for n in nets_:
        for c in cands:
            if c in by_net[n]:
                return by_net[n][c]['k']
    return None


act_by_b = defaultdict(list)
stage = {}
for a in acts:
    if a['activity_id'] in mine:
        act_by_b[a['building_id']].append(a['activity_id'])
        stage[a['activity_id']] = a.get('stage') or ''

out_b = {}
matched = 0
for s in shapes:
    area = s['area']
    if area not in IMG:
        continue
    bid = s['building_id']
    b = buildings.get(bid, {})
    if bid not in out_b:
        out_b[bid] = {'id': bid, 'name': b.get('building', bid), 'area': area, 'ids': act_by_b.get(bid, []), 'shapes': []}
    g = [to_grid(area, x, y) for x, y in pts(s['points'])]
    sh = {'pts': [[x, y] for x, y in g]}
    if s.get('label'):
        sh['label'] = s['label']
        k = match(area, out_b[bid]['name'], s['label'])
        if k:
            sh['el'] = k
            matched += 1
    out_b[bid]['shapes'].append(sh)

for b in out_b.values():
    xs = [p[0] for s in b['shapes'] for p in s['pts']]
    ys = [p[1] for s in b['shapes'] for p in s['pts']]
    b['bb'] = [min(xs), min(ys), max(xs), max(ys)]

# Network reference lines (HRSG plans): purple chemical, orange oily, blue storm.
lines = []
for n in nets:
    if n['area'] in IMG and n.get('part') == 'pipe':
        lines.append({'net': n['net'], 'pts': [list(to_grid(n['area'], x, y)) for x, y in pts(n['points'])]})

os.makedirs(os.path.join(ROOT, 'data', 'plans'), exist_ok=True)
areas = []
for a in ORDER:
    fn = a.lower().replace(' ', '-') + '.svg'
    shutil.copy(os.path.join(SRC, 'source', 'img', IMG[a] + '.svg'), os.path.join(ROOT, 'data', 'plans', fn))
    areas.append({'name': a, 'href': 'data/plans/' + fn, 'bounds': plan_bounds(a)})

allb = [a['bounds'] for a in areas if a['name'] != 'HV']
layout = {
    'source': 'Mourjan dashboard v121 (site coordination layout 28-11-2026)',
    'bounds': [min(b[0] for b in allb) - 20, min(b[1] for b in allb) - 20, max(b[2] for b in allb) + 20, max(b[3] for b in allb) + 20],
    'areas': areas,
    'buildings': sorted(out_b.values(), key=lambda b: (ORDER.index(b['area']), b['id'])),
    'lines': lines,
}
json.dump(layout, open(os.path.join(ROOT, 'data', 'layout.json'), 'w'), separators=(',', ':'))
print('buildings', len(out_b), 'shapes', sum(len(b['shapes']) for b in out_b.values()), 'matched to elements', matched,
      'lines', len(lines), 'bounds', layout['bounds'])
print('linked activities', sum(len(b['ids']) for b in out_b.values()))
