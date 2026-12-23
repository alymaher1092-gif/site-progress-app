"""Apply the "MRJ Layout handoff v45" package (layout_elements.json, time_slicer.json, cw_pipe_model.json) to the Mourjan map.

Usage: python3 tools/layout_v45.py "<unpacked MRJ_Layout_handoff folder>"
Run after tools/mrj_xer.py, tools/tracker_mrj.py + infra_tracking.py + raceways_tracking.py --add.
Can be run again: it only replaces what it owns. The 3D parts of the package are not used.

The package is in plant grid metres, like the map. What it changes in app/data/layout.json and network.json:
1. Tracked items (manholes, duct banks, handholes, pipes, chambers): placed / moved to the package's position. An item the
   package marks approximate does not replace an exact position the app already has.
2. Buildings: outline and P6 links of every building of the package, with the parts of the new P6 codes (GSUT slab, UAT
   slab, sleepers, piping trench, outdoor transformer CC-02, steam flash tank ...). Building ids stay (voice notes use them).
3. New: HV duct banks, joint bays, handholes and buried routes, circulating water 4000 / 2400 / 1400 lines, steam GIS,
   steam cable trench, MV busduct supports, common pipe bridge, intake electrical container, steam chemical sump.
4. HRSG auxiliaries take the zone codes UHA1.G11-G16. Links to activities that are no longer in P6 are removed.
Not used: Steam Flash Tank-20 (removed by the planner), progress colours of the package (the app has its own progress).
Writes tools/layout-v45-changes.csv.
"""
import collections, csv, json, os, re, sys
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

SRC = sys.argv[1]
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
rd = lambda p: json.load(open(p, encoding='utf-8'))
E = rd(os.path.join(SRC, 'layout_elements.json'))['elements']
TS = rd(os.path.join(SRC, 'time_slicer.json'))
L, N = rd(os.path.join(ROOT, 'layout.json')), rd(os.path.join(ROOT, 'network.json'))
A = {a['id']: a for a in rd(os.path.join(ROOT, 'activities.json'))['activities']}
byIdx = {e['idx']: e for e in E}
vids = lambda idx: [i for i in (TS['activities'][k][0] for k in TS['EL'].get(str(idx), [])) if i in A]
code = lambda *pre: [i for i in A if i.startswith(pre)]
log = []
r2 = lambda pts: [[round(float(x), 2), round(float(y), 2)] for x, y, *_ in pts]


def polys(e):
    """Outlines of a package element (without the repeated last point)."""
    out = []
    for g in e['geometry']:
        c = r2(g['coords'])
        if g['type'] != 'polygon': continue
        if len(c) > 1 and c[0] == c[-1]: c = c[:-1]
        if len(c) > 2: out.append(c)
    return out


lines = lambda e: [r2(g['coords']) for g in e['geometry'] if g['type'] != 'polygon' and len(g['coords']) > 1]
area = lambda ps: unary_union([Polygon(p).buffer(0) for p in ps if len(p) > 2])


def iou(a, b):
    a, b = area(a), area(b); u = a.union(b).area
    return a.intersection(b).area / u if u else 0


# ---------- 1. tracked items ----------
for e in N['elements']:  # names of the new raceway areas
    if e['net'] == 'Raceways ST-10': e['net'] = 'Raceways Steam'
    m = re.match(r'HV-Block(\d0)-(\w+)-HH', e['k'])
    if m: e['net'] = 'Raceways High Voltage'; e['g'] = 'Handholes - Block ' + m.group(1) + {'OUT': ' outside MRJ', 'IN': ' inside MRJ'}.get(m.group(2), '')
norm = lambda s: re.sub(r'\s+', ' ', re.sub(r'valve chamber', 'VC', s, flags=re.I)).strip().upper()
lead = lambda s: (re.match(r'P-\d[\w.]*(?= \()', s) or [''])[0]
names, pnum, hh = collections.defaultdict(list), collections.defaultdict(list), {}
for e in N['elements']:
    for n in {e['n'], e.get('n0')} - {None}:
        names[(e['net'], norm(e['g']), norm(n))].append(e)
        if lead(n): pnum[(e['net'], lead(n))].append(e)
    if 'High Voltage' in e['net']: hh[e['n']] = e

shapeOf = collections.defaultdict(list)  # element -> [(building, shape)]
for b in L['buildings']:
    for s in b['shapes']:
        if s.get('el'): shapeOf[s['el']].append((b, s))
B = {b['id']: b for b in L['buildings']}


def group_building(e):
    """Map group that holds the outlines of new raceway items."""
    st = e['net'] == 'Raceways Steam'
    duct = bool(re.search('duct', e['t'], re.I))
    g = re.sub(r'^Group 0?', 'Group ', e['g'])
    bid = ('st' + ('d' if duct else 'm') + re.sub(r'\D', '', e['g'])) if st else 'hvh' + re.sub(r'\W', '', e['g'].split('Block')[1])
    if bid not in B:
        B[bid] = {'id': bid, 'name': f"{'Duct banks' if duct else 'Manholes'} - {g}" if st else e['g'], 'area': 'Steam' if st else 'HV', 'ids': [], 'shapes': []}
        L['buildings'].append(B[bid])
    b = B[bid]
    b['ids'] = sorted(set(b['ids']) | {x[0] for x in e['a']})
    return b


FLAGS = ('p', 'l', 'ls', 'ps', 'ax', 'm', 'dn', 'df', 'hide')
done = set()
for v in E:
    if not re.match(r'Raceways|Infra|HV Handholes', v['layer']) or 'HRSG zones' in v['layer']: continue
    if v['layer'] == 'HV Handholes': xs = [hh[v['element']]] if v['element'] in hh else []
    else:
        net = ('Raceways ' if v['layer'].startswith('Raceways') else '') + v['area']
        xs = names.get((net, norm(v['group']), norm(v['element']))) or []
        if not xs and lead(v['element']):
            c = [x for x in pnum.get((net, lead(v['element'])), []) if norm(x['g']) == norm(v['group'])]; xs = c if len(c) == 1 else []
    if not xs:
        log.append(['no item in the tracking sheet', v['layer'], v['group'], v['element'], '']); continue
    x = xs[0]
    if x['k'] in done: continue
    done.add(x['k'])
    P, LN = polys(v), lines(v)
    own = shapeOf.get(x['k'], [])
    had = own or x.get('p') or x.get('l')
    if v['approximate'] and had and not x.get('ax'):
        log.append(['kept app position (package approximate)', x['net'], x['g'], x['n'], '']); continue
    new = area(P) if P else LineString(LN[0]) if LN else None
    if new is None: continue
    old = area([s['pts'] for _, s in own]) if own else LineString(x['l']) if x.get('l') else Point(x['p']) if x.get('p') else None
    if old is not None:
        d = round(new.hausdorff_distance(old) if old.geom_type == 'LineString' and new.geom_type == 'LineString' else new.centroid.distance(old.centroid), 1)
        same = iou([s['pts'] for _, s in own], P) >= .8 if own and P else d < 1
        if same: continue
    for b, s in own: b['shapes'].remove(s)
    for f in FLAGS: x.pop(f, None)
    if v['approximate']: x['ax'] = 1
    outline = P or ([r2(LineString(l).buffer(.3, cap_style=2, join_style=2).exterior.coords)[:-1] for l in LN] if own else [])
    if outline and (own or x['net'].startswith('Raceways')):  # drawn as an outline, in the group it belongs to
        if own: b = own[0][0]
        elif x['net'] in ('Raceways Steam', 'Raceways High Voltage'): b = group_building(x)
        else:
            kind, no = 'Duct banks' if 'uct' in x['t'] else 'Manholes', int(re.sub(r'\D', '', x['g']))
            b = next(q for q in L['buildings'] if q['area'] == x['net'][9:] and q['name'] == f'{kind} - Group {no}')
        b['shapes'] += [{'pts': p, 'label': x['n'], 'el': x['k']} for p in outline]
        c = area(outline).representative_point(); x['p'] = [round(c.x, 2), round(c.y, 2)]  # so lists know that it is on the map
    elif LN:
        x['l'] = LN[0]
    else:
        c = new.centroid; x['p'] = [round(c.x, 2), round(c.y, 2)]
    log.append(['moved' if old is not None else 'placed', x['net'], x['g'], x['n'], d if old is not None else ''])

# ---------- 2. buildings ----------
for b in L['buildings']:  # links that left P6
    gone = [i for i in b['ids'] if i not in A]
    if gone: log.append(['old P6 links removed', b['area'], b['name'], '', len(gone)])
    b['ids'] = [i for i in b['ids'] if i in A]
    for s in b['shapes']:
        if 'ids' in s: s['ids'] = [i for i in s['ids'] if i in A]
linked = {i for b in L['buildings'] for i in b['ids']}
touched = set()


def building(bid, name=None, ar=None):
    if bid not in B:
        B[bid] = {'id': bid, 'name': name, 'area': ar, 'ids': [], 'shapes': []}; L['buildings'].append(B[bid])
        log.append(['new on the map', ar, name, '', ''])
    elif name: B[bid]['name'] = name
    return B[bid]


def put(bid, idxs, ids=None, name=None, ar=None):
    """Outline from the package (kept when it is the same); links: the package's plus the present ones."""
    b = building(bid, name, ar); P = [p for i in idxs for p in polys(byIdx[i])]
    if not b['shapes'] or iou([s['pts'] for s in b['shapes']], P) < .95:
        if b['shapes']: log.append(['outline changed', b['area'], b['name'], '', round(iou([s['pts'] for s in b['shapes']], P), 2)])
        b['shapes'] = [{'pts': p} for p in P]
    add = [i for i in (ids if ids is not None else {k for j in idxs for k in vids(j)}) if i not in linked or ids is not None]
    if set(add) - set(b['ids']): log.append(['P6 links added', b['area'], b['name'], '', len(set(add) - set(b['ids']))])
    b['ids'] = sorted(set(b['ids']) | set(add)); linked.update(add); touched.add(bid)
    return b


def parts(bid, ps, name=None, ar=None, extra=()):
    """ps: [(part name, package idx, activity ids)]; extra: activities of the building without an own outline."""
    b = building(bid, name, ar)
    b['shapes'] = [{'pts': p, 'part': n, 'ids': sorted(ids)} for n, idx, ids in ps for p in polys(byIdx[idx])]
    was = set(b['ids'])
    b['ids'] = sorted({i for _, _, ids in ps for i in ids} | set(extra)); linked.update(b['ids']); touched.add(bid)
    log.append(['parts', b['area'], b['name'], ', '.join(n for n, *_ in ps), len(set(b['ids']) - was)])
    return b


find = lambda layer, ar, el: next(e['idx'] for e in E if e['layer'] == layer and e['area'] == ar and e['element'] == el)
bl = lambda ar, el: find('Buildings', ar, el)
minus = lambda a, *b: [i for i in a if not i.startswith(b)]
GT = {'11': 'g11', '12': 'g12', '13': ''}
SINGLE = {'Gas Turbine and Generator': 'b13', 'PCC': 'b31', 'GCB': 'b14', 'SFC -SEE Crossover': 'b35', 'Bypass Stack': 'b03', 'Air Intake': 'b02',
          'Compressor Wash Skid': 'b05', 'Control Oil Skid': 'b06', 'Rotor Air Cooler': 'b33', 'Fire Protection Equipment': 'b10', 'SFC Transformer': 'b36',
          'Lube Oil': 'b20', 'Air Compressor Skid': 'b01', 'Fuel Oil Skids': 'b12', 'IPB': 'b19', 'SEE Transformer': 'b34', 'False Start up': 'b08', 'LV.PCC': 'b25',
          'Neutral Earthing Resistor': 'b26', 'Unit Electrical Container': 'b39', 'Nox': 'b27', 'Gt Fuel Gas Preheating': 'b18', 'FUEL GAS FILTER': 'b11',
          'GT-Condensate Tank': 'b21', 'Air Receiver Tank': 'b09', 'L-Shape Trench': 'b24', 'Cable Rack Bridge': 'b04'}
for u, pf in GT.items():
    ar, m = f'Gas Turbine - {u}', f'MJCS{u}.'
    here = {e['element']: e['idx'] for e in E if e['layer'] == 'Buildings' and e['area'] == ar}
    for el, bid in SINGLE.items():
        if el in here: put(pf + bid, [here[el]])
    parts(pf + 'b15', [('GSUT foundation', here['GSUT - GSUT foundation'], minus(code(m + 'UBF.'), m + 'UBF.SL')), ('Surge arrester & reactor slab', here['GSUT - SA & Reactor slab'], code(m + 'UBF.SL'))])
    parts(pf + 'b38', [('UAT pit', here['UAT - UAT pit'], minus(code(m + 'UBE.'), m + 'UBE.SL')), ('Slab outside the pit', here['UAT - Slab Type 800 outside pit'], code(m + 'UBE.SL'))])
    parts(pf + 'b30', [('West - above rotor', here['Sleepers - West - Above Rotor'], code(m + 'UBY1.WS2.')), ('West - above air intake', here['Sleepers - West - Above Airintake'], code(m + 'UBY1.WS.')),
                       ('East - around oily', here['Sleepers - East - Around Oily'], minus(code(m + 'UBY1.E.'), m + 'UBY1.E.2.')), ('East - remaining', here['Sleepers - East - East-Remaining'], code(m + 'UBY1.E.2.'))])
    b = B[pf + 'b28']
    parts(b['id'], [(s, here[f'Out door transformer - {s}'], code(f'{m}UBD2.{s[0]}.')) for s in ('West', 'North')])
    no = [k for k in ('04', '03', '02', '01') if f'Fuel Transfer Bridge - No {k}' in here]
    parts(pf + 'b29', [(f'No {k}', here[f'Fuel Transfer Bridge - No {k}'], code(f'{m}UHY.N{k}.')) for k in no])
    hv = [e for e in E if e['layer'] == 'HV Trench' and e['area'] == ar] or [byIdx[i] for i in range(1679, 1685) if byIdx[i]['area'] == ar]
    mh, cdb = [next(e['idx'] for e in hv if w in e['element']) for w in ('Manhole', 'Duct bank')]
    mhIds = vids(mh); parts(pf + 'b22', [('HV manhole', mh, mhIds), ('Duct bank', cdb, [i for i in code(m + 'ACDH.') if i not in mhIds])])
    put(pf + 'mvb', [here[k] for k in here if k.startswith('MV Busduct Support')], code(m + 'MVB.'), 'MV Busduct Supports', f'GT-{u}')
    put(pf + 'b17', [here['GT auxiliaries (MBH) – piping support & platform']])
    # HRSG
    ar = f'HRSG-{u}'; here = {e['element']: e['idx'] for e in E if e['layer'] == 'Buildings' and e['area'] == ar}; h = 'h' + u
    put(h + 'b01', [here['Heat Recovery Steam Generator']]); put(h + 'b03', [here['HRSG Electrical Container']]); put(h + 'b05', [here['Below down tank']])
    fs = sorted(k for k in here if k.startswith('Pipe bridge UHY'))
    parts(h + 'b04', [(k.split(' - ')[1], here[k], vids(here[k])) for k in fs])
    b = B[h + 'b02']; b['ids'] = sorted(set(b['ids']) | set(code(m + 'UHA1.G'))); linked.update(b['ids'])
    if u == '13': put('h13cpb', [here[f'Common Pipe Bridge 10/20 UEY - Footing 0{k}'] for k in (1, 2, 3)], [i for i, a in A.items() if a['b'] == 'Common Pipe Bridge 10/20 UEY'], 'Common pipe bridge 10/20', 'HRSG-13')

# Steam
st = {e['element']: e['idx'] for e in E if e['area'] == 'Steam' and e['layer'] == 'Buildings'}
put('stb01', [st['Steam Turbine']]); put('stb02', [st['Condensate Water Pumps']])
S = 'MJCS10.'
parts('stb03', [('GSUT foundation', st['GSUT - GSUT foundation'], minus(code(S + 'UBF2.'), S + 'UBF2.SL')), ('Surge arrester & reactor slab', st['GSUT - SA & Reactor slab'], code(S + 'UBF2.SL'))])
parts('stb04', [('UAT pit', st['UAT - UAT pit'], minus(code(S + 'UBE1.'), S + 'UBE1.SL')), ('Slab outside the pit', st['UAT - Slab Type 800 outside pit'], code(S + 'UBE1.SL'))])
parts('stb07', [(f'Footing 0{k}', st[f'Pipe bridge UHY - Footing 0{k}'], vids(st[f'Pipe bridge UHY - Footing 0{k}'])) for k in (1, 2, 3)])
put('stgis', [e['idx'] for e in E if e['element'] == 'GIS (ST)'], code(S + 'GIS.'), 'GIS Compartment Support (ST)', 'Steam')
f1, f2 = [next(st[k] for k in st if k.startswith('Steam Flash Tank-10') and w in k) for w in ('First', 'Second')]
i2 = {i for i in vids(f2)}; parts('stsft', [('Pump pit (lower level)', f1, sorted(set(vids(f1)))), ('Tank pad (upper level)', f2, sorted(i2))], 'Steam Flash Tank-10', 'Steam', code(S + 'SFT.'))
put('stctr', [next(e['idx'] for e in E if e['element'].startswith('Cable Trench - ST-10'))], code(S + 'CTR.'), 'Cable Trench ST-10', 'Steam')
put('stche', [next(e['idx'] for e in E if e['element'].startswith('Chemical Sump 10GMA01'))], code(S + 'IST.CHE.10GMA01B'), 'Chemical sump 10GMA01BB001', 'Steam')
# Common, admin, intake, cooling towers
put('cmb01', [bl('Common', 'Electrical Building Common')]); put('adb01', [bl('Admin', 'Fire Brigade Building')])
cc = lambda k: next(e['idx'] for e in E if e['element'].startswith('Outdoor Aux. Transformer CC-02') and k in e['element'])
parts('cmb02', [('Phase 1 - Unit 10', cc('Phase-1'), code('MJCS10.UBD3.')), ('Phase 2 - Unit 20', cc('Phase-2'), code('MJCS20.UBD3.'))], 'Outdoor Aux. Transformers CC-02')
put('inb01', [bl('Water Intake', 'Intake Pump Station Electrical Container')], code(S + 'UBB3.'), 'Intake Pump Station Electrical Container', 'Water Intake')
pt = lambda k: next(e['idx'] for e in E if e['element'].startswith('Piping Trench') and k in e['element'])
parts('c20b05', [('Part 01', pt('Part 01'), code(S + 'PTR.P1.')), ('Part 02', pt('Part 02'), code(S + 'PTR.P2.'))], extra=code(S + 'PTR.'))
for t in ('10', '20'):
    for k in range(1, 7): put(f'c{t}b1{k}', [bl('Cooling Tower', f'Cooling Tower-{t} - Part 0{k}')])
# High voltage: duct banks keep their unit names, the new ones get their own
hvI = {e['element']: e['idx'] for e in E if e['layer'] == 'HV Trench'}
hv = lambda s: [i for k, i in hvI.items() if s in k and byIdx[i]['geometry']]
for bid, s in {'hvb01': '10-(DB-02)', 'hvb02': '11-(DB-02)', 'hvb03': '12-(DB-02)', 'hvb04': '13-(DB-02)', 'hvb21': '20-(DB-01)', 'hvb22': '21-(DB-01)', 'hvb23': '22-(DB-01)', 'hvb24': '23-(DB-01)'}.items():
    B[bid]['ids'] = sorted(set(B[bid]['ids']) | set(vids(hv(s)[0])))
db = lambda s: hv(s)[0]
both = [i for i in B['hvb25']['ids'] if not i.startswith(('MJCS20.HV.DB02', 'MJCS20.HV.DB03'))]
parts('hvb25', [('DB-02', db('DB-02 ( In asphalt'), code('MJCS20.HV.DB02.')), ('DB-03', db('DB-03 ( In asphalt'), code('MJCS20.HV.DB03.'))], extra=both)
put('hvd3i', [db('DB-03 ( In MRJ 1')], code('MJCS13.HV.DB3I.'), 'Duct bank DB-03 inside MRJ 1 - Block 10', 'HV')
put('hvd04', [db('DB-04( In MRJ 1')], code('MJCS13.HV.DB04.'), 'Duct bank DB-04 inside MRJ 1 - Block 10', 'HV')
for e in E:
    m = re.match(r'Joint Bay - Joint Bay 0(\d)', e['element'])
    if m:
        k, t = m.group(1), '20' if '20' in e['area'] else '13'
        put(f'hvj{t}{k}', [e['idx']], code(f'MJCS{t}.HV.JB0{k}', f'MJCS{t}.HV.LB{k}.'), f"Joint bay 0{k} - Block {'20' if t == '20' else '10'}", 'HV')
put('hvr20i', hv('Inside MRJ 01 (3HR)'), code('MJCS20.HV.DB.I.'), 'Direct buried cables inside MRJ 1 - Block 20', 'HV')
put('hvr20o', hv('Out Side MRJ 01'), code('MJCS20.HV.BD.'), 'Direct buried cables outside MRJ 1 - Block 20', 'HV')
put('hvr10', hv('Block 10 (inside + outside'), code('MJCS10.HV.BD.', 'MJCS10.HV.DB.I.'), 'Direct buried cables - Block 10', 'HV')
# Circulating water lines
for e in E:
    if e['layer'] != 'Circulating Water (GRP)': continue
    ids = vids(e['idx']); el = e['element']
    pre = {'.'.join(i.split('.')[:3]) for i in ids if '.RN40' not in i}
    m = re.search(r'\((4000|2400)\)|^(1400)', el); dn = m.group(1) or m.group(2)
    nm = re.sub(r'\s*\((4000|2400)\)$|^1400 - ', '', el) + ('' if 'Block' in el else f" - Block {e['area'][-2:]}")
    put('cw' + str(e['idx']), [e['idx']], sorted(set(ids) | {i for i in code(*[p + '.' for p in pre])}), f'Circulating water {dn} - {nm}', 'Circulating Water')

# activities of a building's own code that the package does not list
own2 = collections.defaultdict(set); linked = {i for b in L['buildings'] for i in b['ids']}
for b in L['buildings']:
    if re.search('network|sump', b['name'], re.I): continue
    for i in b['ids']: own2['.'.join(i.split('.')[:2])].add(b['id'])
for i in A:
    q = own2.get('.'.join(i.split('.')[:2]))
    if i.startswith('MJCS') and i not in linked and q and len(q) == 1 and A[i]['b'] not in ('Raceways', 'INFRA'):
        b = B[next(iter(q))]; b['ids'].append(i); linked.add(i); log.append(['P6 links added', b['area'], b['name'], i, 1])

for b in L['buildings']:
    pts = [p for s in b['shapes'] for p in s['pts']]
    if pts: b['bb'] = [min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)]
empty = [b['id'] for b in L['buildings'] if not b['shapes']]
L['buildings'] = [b for b in L['buildings'] if b['shapes']]
if 'handoff v45' not in L['source']: L['source'] += ' + MRJ layout handoff v45 (16-Dec-2026)'

# circulating water pipe outline as a background plan
cw = rd(os.path.join(SRC, 'cw_pipe_model.json')); R = [r2(r) for k in ('outer_rings', 'centrelines_or_sections') for r in cw[k]]
x0, y0 = min(p[0] for r in R for p in r) - 1, min(p[1] for r in R for p in r) - 1
x1, y1 = max(p[0] for r in R for p in r) + 1, max(p[1] for r in R for p in r) + 1
path = ''.join('M' + 'L'.join(f'{p[0] - x0:.1f} {y1 - p[1]:.1f}' for p in r) for r in R)
with open(os.path.join(ROOT, 'plans', 'cw.svg'), 'w') as f:
    f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {x1 - x0:.1f} {y1 - y0:.1f}" preserveAspectRatio="none"><path d="{path}" fill="none" stroke="#7fa3b5" stroke-width=".25"/></svg>')
L['areas'] = [a for a in L['areas'] if a['name'] != 'Circulating Water']
L['areas'].append({'name': 'Circulating Water', 'href': 'data/plans/cw.svg', 'bounds': [round(v, 1) for v in (x0, y0, x1, y1)]})

json.dump(L, open(os.path.join(ROOT, 'layout.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
json.dump(N, open(os.path.join(ROOT, 'network.json'), 'w'), separators=(',', ':'))
with open(os.path.join(os.path.dirname(__file__), 'layout-v45-changes.csv'), 'w', newline='', encoding='utf-8') as fh:
    w = csv.writer(fh); w.writerow(['Change', 'Area / network', 'Building / group', 'Item', 'Metres moved / links / overlap']); w.writerows(log)
print(dict(collections.Counter(x[0] for x in log)), 'groups left without outline', empty)
all_ids = {i for b in L['buildings'] for i in b['ids']} | {x[0] for e in N['elements'] for x in e['a']}
rest = collections.Counter(i.rsplit('.', 1)[0] for i in A if i not in all_ids and A[i]['b'] not in ('Raceways', 'INFRA'))
print('activities not on the map', sum(rest.values()), rest.most_common(60))
