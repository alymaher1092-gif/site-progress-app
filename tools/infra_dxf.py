"""Place the site infra network elements on the map from the mechanical coordination DXF.

Usage: python3 tools/infra_dxf.py "<19- Mech ... Site Coordination layout 25-11-2026.dxf>" [--cache x.json]
Run after tools/dash_layout.py and tools/apply_links.py.

The DXF is in plant grid coordinates (the same as the map), so no transform is needed.
What it does:
1. Draws the pipe routes of the Storm, Oily, Chemical, Sea Water and Sewage networks on the map
   as reference lines (layout.json "lines", src "dxf").
2. Places network elements that were missing or only approximate (network.json):
   - labelled items (valve chambers, sumps by KKS, manholes) at their label;
   - Oily Wastewater groups, whose elements carry no labels on the drawing: each pipe is matched to
     the drawn pipe of the same length near the group, and each chamber / manhole to the nearest
     drawn structure of the same type at the ends of those pipes.
   Elements placed by matching are flagged "m": 1 so the app can say how they were placed.
Writes tools/infra-placement.csv with what was placed and how.
"""
import json, math, os, re, sys, collections

SRC = sys.argv[1]
CACHE = sys.argv[sys.argv.index('--cache') + 1] if '--cache' in sys.argv else None
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')


def extract():
    import ezdxf
    doc = ezdxf.readfile(SRC)
    net = re.compile(r'NETWORK', re.I)
    texts, geo = [], []

    def rec(e, top):
        k = e.dxftype()
        try:
            if k in ('TEXT', 'ATTRIB'):
                p = e.dxf.insert
                texts.append((top, e.dxf.layer, e.dxf.text, round(p.x, 3), round(p.y, 3)))
            elif k == 'MTEXT':
                p = e.dxf.insert
                texts.append((top, e.dxf.layer, e.plain_text(), round(p.x, 3), round(p.y, 3)))
            elif k == 'LINE':
                geo.append((top, e.dxf.layer, k, [[round(e.dxf.start.x, 3), round(e.dxf.start.y, 3)], [round(e.dxf.end.x, 3), round(e.dxf.end.y, 3)]]))
            elif k == 'LWPOLYLINE':
                geo.append((top, e.dxf.layer, k, [[round(x, 3), round(y, 3)] for x, y in e.get_points('xy')]))
            elif k == 'INSERT':
                p = e.dxf.insert
                geo.append((top, e.dxf.layer, 'INSERT:' + e.dxf.name, [round(p.x, 3), round(p.y, 3)]))
                for a in e.attribs:
                    rec(a, top)
                for v in e.virtual_entities():
                    rec(v, top)
        except Exception:
            pass

    for e in doc.modelspace():
        if e.dxftype() == 'INSERT' and net.search(e.dxf.name):
            for v in e.virtual_entities():
                rec(v, e.dxf.name)
    return {'texts': texts, 'geo': geo}


if CACHE and os.path.exists(CACHE):
    D = json.load(open(CACHE))
else:
    D = extract()
    if CACHE:
        json.dump(D, open(CACHE, 'w'))
T, G = D['texts'], D['geo']

# network block (prefix of the block name) and pipe layers
BLK = {'oily': ('OILY WASTEWATER', ['C-STRM-PIPE']), 'storm': ('Storm Water Network', ['C-SSWR-PIPE']),
       'chem': ('Chemical wastewater', ['C-STRM-PIPE']), 'sea': ('Sea Water', ['C-STRM-PIPE']),
       'sewage': ('Sewage', ['C-SSWR-PIPE', 'C-WATR-PIPE'])}


def polys(key):
    blk, lays = BLK[key]
    return [g[3] for g in G if g[0].startswith(blk) and g[1] in lays and g[2] in ('LINE', 'LWPOLYLINE')]


def chains(ps, tol=0.05):
    """Join pieces that meet end to end (where exactly two ends meet) into one run."""
    key = lambda p: (round(p[0] / tol), round(p[1] / tol))
    ends = collections.defaultdict(list)
    for i, p in enumerate(ps):
        ends[key(p[0])].append(i); ends[key(p[-1])].append(i)
    used, out = set(), []
    for i in range(len(ps)):
        if i in used:
            continue
        used.add(i); ch = list(ps[i])
        for front in (False, True):
            while True:
                end = ch[0] if front else ch[-1]
                nb = [j for j in ends[key(end)] if j not in used]
                if len(ends[key(end)]) != 2 or not nb:
                    break
                j = nb[0]; used.add(j); q = list(ps[j])
                if key(q[0]) != key(end):
                    q = q[::-1]
                ch = q[::-1][:-1] + ch if front else ch + q[1:]
        out.append(ch)
    return out


length = lambda c: sum(math.dist(c[i], c[i + 1]) for i in range(len(c) - 1))
mid = lambda c: [sum(p[0] for p in c) / len(c), sum(p[1] for p in c) / len(c)]
r2 = lambda p: [round(p[0], 2), round(p[1], 2)]

# ---------- 1. reference lines ----------
L = json.load(open(os.path.join(ROOT, 'layout.json')))
L['lines'] = [l for l in L['lines'] if l.get('src') != 'dxf']
nlines = 0
for key in BLK:
    for c in chains(polys(key)):
        if length(c) < 0.3:
            continue
        L['lines'].append({'net': key, 'src': 'dxf', 'pts': [r2(p) for p in c]}); nlines += 1
json.dump(L, open(os.path.join(ROOT, 'layout.json'), 'w'), separators=(',', ':'))

# ---------- 2. elements ----------
N = json.load(open(os.path.join(ROOT, 'network.json')))
E = N['elements']
drawn = {s['el'] for b in L['buildings'] for s in b['shapes'] if 'el' in s}
todo = [e for e in E if e['k'] not in drawn and (e.get('ax') or not (e.get('p') or e.get('l')))]
before = len(todo)
rows = []


def place(e, p=None, l=None, how='', approx=False):
    e.pop('p', None); e.pop('l', None); e.pop('ax', None); e.pop('m', None)
    if l:
        e['l'] = [r2(q) for q in l]
    else:
        e['p'] = r2(p)
    if approx:
        e['ax'] = 1
    elif how.startswith('matched'):
        e['m'] = 1
    rows.append((e['net'], e['g'], e['n'], how, *(e.get('p') or e['l'][0])))


def label(rx, blk):
    return [t for t in T if t[0].startswith(blk) and re.fullmatch(rx, t[2].strip(), re.I | re.S)]


# valve chambers (GT oily networks): "VALVE CHAMBER 03.3" = Nourth out door (3.3) of GT-13 (.4 GT-12, .5 GT-11)
UNIT = {'GT-13': '3', 'GT-12': '4', 'GT-11': '5'}
for e in [e for e in todo if e['t'] == 'Valve chamber']:
    unit = e['net'][-5:]; s = UNIT[unit]; dx = -55 * (13 - int(unit[-2:]))
    if 'Nourth' in e['g']:
        t = label(rf'VALVE CHAMBER 03\.{s}', 'OILY')
        if t: place(e, t[0][3:5], how='label VALVE CHAMBER 03.' + s)
    elif 'UAT (1' in e['g']:
        t = label(rf'VALVE CHAMBER 0[12]\.{s}', 'OILY')
        if len(t) == 2: place(e, l=[t[0][3:5], t[1][3:5]], how=f'labels VALVE CHAMBER 01.{s} & 02.{s}')
    else:
        t = label(r'VALVE CHAMBER 1[345]', 'OILY')
        if t:
            pts = sorted([[x[3] + dx, x[4]] for x in t], key=lambda p: p[1])
            place(e, l=[pts[0], pts[-1]], how='labels VALVE CHAMBER 13-15' + (' (GT-13 drawing copied)' if dx else ''), approx=bool(dx))

# sumps by KKS
for e in [e for e in todo if 'Sump' in e['t'] or 'sump' in e['t']]:
    m = re.search(r'(\d\d)(GM[AB]0\d|GQA0\d)B', e['g'] + ' ' + e['n'])
    if not m:
        continue
    t = [t for t in T if re.search(m.group(1) + m.group(2) + 'BB001', t[2]) and not t[1] == 'Oily pump stations']
    if t:
        place(e, t[0][3:5], how='label Sump KKS ' + m.group(1) + m.group(2) + 'BB001')

# labelled single items still missing (e.g. MH-6.1)
for e in [e for e in todo if (e.get('ax') or not (e.get('p') or e.get('l'))) and not e['t'].startswith('Pipe')]:
    n = e['n'].split(' (')[0].strip()
    if not re.match(r'^(MH|CH|DP|IC|CB|BC)[-\d]', n):
        continue
    blk = {'Oily Wastewater': 'OILY', 'Sewage': 'Sewage', 'Sea Water': 'Sea Water', 'Storm Water': 'Storm'}.get(e['net'])
    if not blk:
        continue
    t = [t for t in T if t[0].startswith(blk) and re.match(re.escape(n) + r'(?![\w.])', t[2].strip())]
    if len(t) > 1 and e.get('p'):
        t = sorted(t, key=lambda x: math.dist(x[3:5], e['p']))[:1]
    if len(t) == 1:
        place(e, t[0][3:5], how='label ' + n)

# Sewage force mains: drawn as a closed double-line outline, so the outline is twice the pipe length.
sew_out = [c for c in chains(polys('sewage')) if len(c) >= 3 and math.dist(c[0], c[-1]) < 0.05]
for e in [e for e in todo if e['net'] == 'Sewage' and e['t'].startswith('Pipe') and (e.get('ax') or not (e.get('p') or e.get('l')))]:
    m = re.search(r'([\d.]+)m\b', e['n'])
    if not m:
        continue
    want = float(m.group(1))
    opts = [c for c in sew_out if abs(length(c) / 2 - want) <= max(0.3, 0.004 * want)]
    if e.get('p'):
        opts = [c for c in opts if min(math.dist(q, e['p']) for q in c) < 150]
    if len(opts) >= 1 and all(abs(length(o) - length(opts[0])) < 0.1 for o in opts):
        place(e, l=opts[0], how=f'matched pipe outline {length(opts[0]) / 2:.1f} m')

# Chemical networks of the HRSG and Steam areas (tracked per element since infra tracking sheet 11) and the HRSG
# Oily / Storm zone pipes and chambers (one element each since sheet 12, tools/split_hrsg_zones.py):
# each chamber / manhole at its label (on the drawn structure next to it), each pipe P-n on the drawn pipe nearest its label.
# (Storm pipes "BC-94.x - BC-95.x" carry no label on this drawing: tools/dxf_names.py places them from the annotated one.)
SKIP = re.compile(r'^(Sump|Benchmark|FLOWARROW|M_Raft|D\.S\.|assa|HRSG DITCH|BC-MJ|CB-MJ|388dc|CROSS|Aecc|2e12|c0d4|41f2|A\$)', re.I)
FAM = lambda net: 'chem' if net.startswith('Chemical Network - ') else 'oily' if net.startswith('Oily Network - HRSG') else 'storm' if net.startswith('Storm networks - HRSG') else None
fam_ch = {k: [c for c in chains(polys(k)) if length(c) > 0.3] for k in ('chem', 'oily', 'storm')}
fam_ins = {k: [g[3] for g in G if g[0].startswith(BLK[k][0]) and g[2].startswith('INSERT:') and not SKIP.match(g[2][7:])] for k in ('chem', 'oily', 'storm')}
segd = lambda q, c: min(math.dist(q, [(c[a][0] + c[a + 1][0]) / 2, (c[a][1] + c[a + 1][1]) / 2]) if False else
                        min(math.dist(q, c[a]), math.dist(q, c[a + 1]), math.dist(q, [(c[a][0] + c[a + 1][0]) / 2, (c[a][1] + c[a + 1][1]) / 2])) for a in range(len(c) - 1))
for e in [e for e in todo if FAM(e['net']) and not e.get('z') and not (e.get('p') or e.get('l'))]:
    n = e['n'].split(' (')[0].strip(); f = FAM(e['net']); chem_ch, chem_ins = fam_ch[f], fam_ins[f]
    t = [t for t in T if t[0].startswith(BLK[f][0]) and t[2].strip().split('\n')[0].strip() == n]
    if not t:
        continue
    q = t[0][3:5]
    if n.startswith('P-'):
        if chem_ch:
            best = min(chem_ch, key=lambda c: segd(q, c))
            if segd(q, best) < 6:
                place(e, l=best, how='label ' + n + ' on the drawn pipe')
    else:
        ins = min(chem_ins, key=lambda p: math.dist(p, q), default=None)
        place(e, ins if ins and math.dist(ins, q) < 4 else q, how='label ' + n)

# Oily Wastewater groups: no labels, matched by pipe length and structure type
STRUCT = {'Manhole MH1.5': ['MH1.5'], 'Manhole MH1.2': ['MH1.2'],
          'Inspection / drain chamber CHAMBER': ['CHAMBER', 'CHAMBER 1.8-1'],
          'Inspection / drain chamber dp-30 A.sw': ['dp-30 A.sw', 'dp-30 wth 0', 'dp-30 A.sw closed'],
          'Inspection / drain chamber dp-60-60-ASW': ['dp-60-60-ASW'],
          'Inspection / drain chamber dp-60-60-ASW closed': ['dp-60-60-ASW closed'],
          'Sump / pump station Sump 3-3 (3.0 x 3.0 m)': ['Sump 3-3'],
          'Sump / pump station structure (RC, insulation, epoxy)': ['Sump 3-3']}
taken_pts = [e['p'] for e in E if e.get('p') and not e.get('ax')] + [q for e in E if e.get('l') and not e.get('ax') for q in e['l']]
oily_ch = [c for c in chains(polys('oily')) if length(c) > 0.1]
oily_st = [(g[2][7:], g[3]) for g in G if g[0].startswith('OILY') and g[2].startswith('INSERT:')]
free_st = [s for s in oily_st if not any(math.dist(s[1], q) < 1.5 for q in taken_pts)]
used_ch, used_st = set(), set()
plen = lambda e: float(re.search(r'([\d.]+)m\b', e['n']).group(1))
tolr = lambda x: max(0.15, 0.006 * x)
groups = collections.defaultdict(list)
for e in todo:
    if e['net'] == 'Oily Wastewater' and (e.get('ax') or not e.get('p')):
        groups[e['g']].append(e)
for gname, els in sorted(groups.items()):
    pipes = [e for e in els if e['t'].startswith('Pipe') and re.search(r'[\d.]+m\b', e['n'])]
    cands = {e['k']: [i for i, c in enumerate(oily_ch) if abs(length(oily_ch[i]) - plen(e)) <= tolr(plen(e))] for e in pipes}
    anchor = next((e['p'] for e in E if e['g'] == gname and e['net'] == 'Oily Wastewater' and e.get('p') and not e.get('ax')), None)
    if not anchor and pipes:
        # the place where most of this group's pipe lengths are found together
        best = None
        for i in {i for e in pipes for i in cands[e['k']] if i not in used_ch}:
            m0 = mid(oily_ch[i])
            sc = sum(any(math.dist(m0, mid(oily_ch[j])) < 70 for j in cands[e['k']] if j not in used_ch) for e in pipes)
            if not best or sc > best[0]:
                best = (sc, m0)
        anchor = best[1] if best and best[0] >= max(3, len(pipes) // 2) else None
    if not anchor:
        continue
    ends = []
    for e in sorted(pipes, key=lambda e: -plen(e)):
        opts = sorted((math.dist(anchor, mid(oily_ch[i])), i) for i in cands[e['k']] if i not in used_ch)
        if opts and opts[0][0] < 90:
            i = opts[0][1]; used_ch.add(i); c = oily_ch[i]
            place(e, l=c, how=f'matched pipe length {length(c):.2f} m')
            ends += [c[0], c[-1]]
    ref = ends or [anchor]
    for e in [e for e in els if not e['t'].startswith('Pipe')]:
        if e.get('p') and not e.get('ax'):
            continue
        kinds = STRUCT.get(e['t'], [])
        opts = sorted((min(math.dist(s[1], q) for q in ref), j) for j, s in enumerate(free_st) if s[0] in kinds and j not in used_st)
        if opts and opts[0][0] < 15:
            j = opts[0][1]; used_st.add(j)
            place(e, free_st[j][1], how=f'matched {free_st[j][0]} at the group pipes')


# HRSG zone items (P6 "Zone G11..G15" of the HRSG Chemical / Oily / Storm networks). P6 gives the side
# (G11, G12 East; G13, G14 South; G15 West of the HRSG); the split of each side follows the HRSG raceway
# groups 11-15. Each zone gets the drawn pipes (LINES, earthworks) and structures (MH-CH) on its side.
ZNET = {'Chemical': 'chem', 'Oily': 'oily', 'Storm': 'storm'}


def zone_of(x, y, dx):
    x -= dx
    if y < 9918:
        return 'G13' if x >= 5104 else 'G14'
    if x >= 5112:
        return 'G11' if y >= 9941 else 'G12'
    if x < 5101:
        return 'G15'
    return 'G15' if x < 5106.5 else ('G11' if y >= 9941 else 'G12')  # under the HRSG: nearest side


zone_geo = collections.defaultdict(lambda: {'ls': [], 'ps': [], 'labels': [], 'ln': [], 'pn': []})
# Only the items Aly's "HRSG Area.pdf" shows for the HRSG networks (tools/hrsg_area_labels.txt), found by their
# label on the DXF; items that are elements of another tracked network (site Storm Water etc.) are left out.
HL = [l.strip() for l in open(os.path.join(os.path.dirname(__file__), 'hrsg_area_labels.txt')) if l.strip() and not l.startswith('#')]
tracked = {tok for e in E if not e.get('z') for tok in re.findall(r'(?:CH-DP|DP-OILY|BC|CB|MH|CH|P)-[\d.]+[AB]?', e['n'])}
UNITOF = {'3': '13', '4': '12', '5': '11'}
net_chains = {k: [c for c in chains(polys(k)) if length(c) > 0.3] for k in ('chem', 'oily', 'storm')}
net_ins = {k: [g[3] for g in G if g[0].startswith(BLK[k][0]) and g[2].startswith('INSERT:') and not SKIP.match(g[2][7:])] for k in ('chem', 'oily', 'storm')}
hrsg_unplaced = []
zone13 = {}
HL.sort(key=lambda l: (not re.search(r'\.3(\.B)?$', l), l))
for lab in HL:
    if lab in tracked:
        continue
    unit = UNITOF[re.search(r'\.([345])(\.B)?$', lab).group(1)]; dx = -55 * (13 - int(unit))
    hits = [(k, t) for k in ('chem', 'oily', 'storm') for t in T if t[0].startswith(BLK[k][0]) and t[2].strip().split('\n')[0].strip() == lab]
    if not hits:
        hrsg_unplaced.append(lab); continue
    k, t = min(hits, key=lambda h: abs(h[1][3] - (5110 + dx)) + abs(h[1][4] - 9930))
    q = t[3:5]
    if lab.startswith('P-'):
        best = min(net_chains[k], key=lambda c: min(math.dist(q, c[a]) if a == len(c) - 1 else math.dist(q, c[a]) for a in range(len(c))) if False else min(min(math.dist(q, c[a]), math.dist(q, c[a + 1]), math.dist(q, [(c[a][0] + c[a + 1][0]) / 2, (c[a][1] + c[a + 1][1]) / 2])) for a in range(len(c) - 1)))
        m = mid(best); z = zone13.get(re.sub(r'\.[345](?=(\.B)?$)', '', lab)) or zone_of(m[0], m[1], dx)
        zone13.setdefault(re.sub(r'\.[345](?=(\.B)?$)', '', lab), z)
        if z: zone_geo[(k, unit, z)]['ls'].append([r2(p) for p in best]); zone_geo[(k, unit, z)]['ln'].append(lab); zone_geo[(k, unit, z)]['labels'].append(lab)
    else:
        ins = min(net_ins[k], key=lambda p: math.dist(p, q), default=None)
        pos = ins if ins and math.dist(ins, q) < 4 else q
        z = zone13.get(re.sub(r'\.[345](?=(\.B)?$)', '', lab)) or zone_of(pos[0], pos[1], dx)
        zone13.setdefault(re.sub(r'\.[345](?=(\.B)?$)', '', lab), z)
        if z: zone_geo[(k, unit, z)]['ps'].append(r2(pos)); zone_geo[(k, unit, z)]['pn'].append(lab); zone_geo[(k, unit, z)]['labels'].append(lab)
site_pts = [q for e in E if not e.get('z') and e['net'] == 'Storm Water' for q in ([e['p']] if e.get('p') else []) + (e.get('l') or [])]
for (k, unit, z), geo in zone_geo.items():
    if k != 'storm':
        continue
    for c in net_chains['storm']:
        if any(min(math.dist(c[0], p), math.dist(c[-1], p)) < 1.5 for p in geo['ps']) and length(c) < 40:
            geo['ls'].append([r2(p) for p in c]); geo['ln'].append(None)
for e in E:
    m = re.match(r'(Chemical|Oily|Storm) .*HRSG-(1[123])$', e['net'])
    z = re.search(r'Zone (G1[1-5])', e['g'])
    if not (m and z) or e['n'].split()[-1] not in ('EW', 'LINES', 'MH-CH'):  # zone-level items only
        continue
    geo = zone_geo.get((ZNET[m.group(1)], m.group(2), z.group(1)))
    part = e['n'].split()[-1]
    if not geo or not (geo['ls'] or geo['ps']):
        continue
    for k in ('p', 'l', 'ls', 'ps', 'ln', 'pn', 'ax', 'm', 'hide'):
        e.pop(k, None)
    allp = [q for l in geo['ls'] for q in l] + geo['ps']
    e['p'] = r2(mid(allp)); e['z'] = 1
    if part == 'MH-CH' and geo['ps']:
        e['ps'] = geo['ps']; e['pn'] = geo['pn']  # pn / ln: drawing label of each chamber / pipe of the zone
    elif part == 'LINES' and geo['ls']:
        e['ls'] = geo['ls']; e['ln'] = geo['ln']
    else:
        e['hide'] = 1  # earthworks share the pipe routes; opened from the zone's pipes
    if True:
        rows.append((e['net'], e['g'], e['n'], f"zone {z.group(1)}: " + ' '.join(sorted(geo['labels'])), *e['p']))

json.dump(N, open(os.path.join(ROOT, 'network.json'), 'w'), separators=(',', ':'))
left = [e for e in todo if (not (e.get('p') or e.get('l')) or e.get('ax')) and not e.get('z')]
with open(os.path.join(os.path.dirname(__file__), 'infra-placement.csv'), 'w') as f:
    f.write('Network,Group,Element,How placed,X,Y\n')
    for r in rows:
        f.write(','.join('"%s"' % str(x).replace('"', "'") for x in r) + '\n')
    for e in left:
        f.write(','.join('"%s"' % str(x).replace('"', "'") for x in (e['net'], e['g'], e['n'], 'NOT PLACED' if not (e.get('p') or e.get('l')) else 'still approximate', '', '')) + '\n')
print('HRSG labels not found on the DXF:', hrsg_unplaced)
print('reference lines', nlines, '| missing or approximate before', before, '| placed', len(rows), '| still missing or approximate', len(left))
print(collections.Counter(r[3].split(' ')[0] for r in rows))
print(collections.Counter(e['net'] for e in left))
