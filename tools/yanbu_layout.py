"""Yanbu Substation map: app/data/yanbu/layout.json and app/data/yanbu/plans/site.svg from the coordination DXF.

Usage: python3 tools/yanbu_layout.py "<02-YANBU Co-ordination Drawings ....dxf>"

The drawing is in site metres (E 4900-5070, N 9905-10140). Each building's outline below was read off the
drawing at its KKS label (block "Buildings_KKS"); names match the Yanbu activity list (tools/yanbu_xer.py),
so a shape opens every activity of its building. Oily, sewage and storm networks are taken from their
IFC network blocks: pipes are drawn as lines, chambers / pits become tappable shapes of the network.
Not on the drawing (reached from the Activities tab): cable trenches, duct banks, sleepers, service /
potable water tank and pumps, chemical / potable / service / irrigation networks, roads, parking shed.
"""
import re, ezdxf, json, math, os, sys
from ezdxf import path as zpath

OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', 'yanbu')
WIN = (4890, 9890, 5085, 10165)
R = lambda x0, y0, x1, y1: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
def C(cx, cy, r, n=28): return [[round(cx + r * math.cos(2 * math.pi * i / n), 2), round(cy + r * math.sin(2 * math.pi * i / n), 2)] for i in range(n)]

# (P6 building, area, [shapes]) - larger shapes first so smaller ones sit on top and get the tap.
BUILDINGS = [
    ('Synchronous Condenser Building', 'Synchronous Condenser', [R(5000.5, 9998.5, 5017.5, 10033)]),
    ('Synchronous Condenser Foundation - Unit 11', 'Synchronous Condenser', [R(5002.6, 10016.4, 5013.8, 10026.6)]),
    ('Synchronous Condenser Foundation - Unit 12', 'Synchronous Condenser', [R(5002.6, 9999.6, 5013.8, 10009.9)]),
    ('Fin Fan Coolers - Unit 11', 'Synchronous Condenser', [R(4978, 10024, 4994, 10035)]),   # KKS label 11 UGX
    ('Fin Fan Coolers - Unit 12', 'Synchronous Condenser', [R(4978, 10008, 4994, 10019)]),   # KKS label 12 UGX
    ('Isolated Phase Busduct (IBP) - Unit 11', 'Synchronous Condenser', [R(5026.1, 10013, 5034.5, 10021)]),
    ('Isolated Phase Busduct (IBP) - Unit 12', 'Synchronous Condenser', [R(5026.1, 9992, 5034.5, 10003)]),
    ('GCB Foundation - Unit 11', 'Synchronous Condenser', [R(5018.7, 10010.6, 5026.1, 10020.8)]),
    ('GCB Foundation - Unit 12', 'Synchronous Condenser', [R(5018.7, 9991.8, 5026.1, 10001.4)]),
    ('Generator Step-up Transformer (GSUT)', 'Common Area', [R(5035, 9997, 5054, 10016)]),
    ('Current Limiting Reactor (CLR) Foundation', 'Common Area', [R(5029.4, 10010.6, 5033.1, 10013.2), R(5029.4, 9998, 5033.1, 10000.7)]),
    ('Compressed Air Building', 'Common Area', [R(5026.8, 10025, 5042.5, 10034.8)]),
    ('Main Electrical Building', 'Common Area', [R(5012, 10050, 5047, 10077)]),
    ('LV Transformer Foundation', 'Common Area', [R(5021, 10077, 5047, 10087)]),
    ('Fire Fighting Pump Room', 'Common Area', [R(4991.7, 10048.6, 5007, 10057.8)]),
    ('Fire Fighting Water Tank', 'Common Area', [C(4979.4, 10075.4, 9.4), C(4979.4, 10054.9, 9.4)]),
    ('Emergency Diesel Generator (EDG)', 'Common Area', [R(5011.8, 10094.9, 5029.7, 10111)]),
    ('Septic Tank', 'Infrastructure', [R(5002.4, 10069.7, 5005.8, 10075.8), R(5018.3, 10117.9, 5021.2, 10122.7)]),
    ('Guard Room', 'Auxiliary Buildings', [R(5050.5, 10126.5, 5056, 10134.5)]),          # 00 UYE Gate House
    ('Security Building', 'Auxiliary Buildings', [R(5027, 10121, 5038, 10129)]),         # 00 UYF: label only, outline approximate
]
NETWORKS = {'Oil Wastewater Network': ('Oily Networks', 'oily'), 'Sewage Wastewater Network': ('Sewage Networks', 'sewage'),
            'Storm Wastewater Network': ('Storm Networks', 'storm')}
# Oil holding pits (00 UBH) at the ends of the oily network: linked to the "Oily and Chemical Pit Pump" activities.
PITS = ('Oily and Chemical Pit Pump', 'Infrastructure', [R(4995.6, 9990.6, 4998.8, 9994.5), R(5048.3, 10017.6, 5051.4, 10021.6)])
AREAS = [('Synchronous Condenser', [4970, 9985, 5062, 10040]), ('Common Area', [4965, 10040, 5062, 10115]),
         ('Gate', [5015, 10110, 5070, 10145])]
SKIP_SRC = ('PDF_Geometry', 'Grounding', 'Earthing', 'Plumbing', 'CONDUITS', 'Embedded Conduits', 'AeccTick', 'Ground Floor Slab')
SKIP_T = {'TEXT', 'MTEXT', 'HATCH', 'SOLID', '3DSOLID', 'ATTRIB', 'ATTDEF', 'DIMENSION', 'LEADER', 'MULTILEADER', 'POINT',
          'WIPEOUT', 'IMAGE', 'REGION', 'TRACE', '3DFACE', 'MESH'}


def ribbon(pts, w=0.35):
    """Thin polygon around a pipe line so the pipe itself can be tapped."""
    L, Rt = [], []
    for i, (x, y) in enumerate(pts):
        a = pts[max(0, i - 1)]; b = pts[min(len(pts) - 1, i + 1)]
        dx, dy = b[0] - a[0], b[1] - a[1]; n = math.hypot(dx, dy) or 1
        nx, ny = -dy / n * w, dx / n * w
        L.append([round(x + nx, 2), round(y + ny, 2)]); Rt.append([round(x - nx, 2), round(y - ny, 2)])
    return L + Rt[::-1]


def explode(doc):
    out = []
    def walk(ents, src, depth):
        for e in ents:
            t = e.dxftype()
            if t in SKIP_T: continue
            if t == 'INSERT':
                if depth < 8:
                    try: walk(list(e.virtual_entities()), src, depth + 1)
                    except Exception: pass
                continue
            try: pts = [(v.x, v.y) for v in zpath.make_path(e).flattening(0.03)]
            except Exception: continue
            if len(pts) < 2: continue
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            if max(xs) < WIN[0] or min(xs) > WIN[2] or max(ys) < WIN[1] or min(ys) > WIN[3]: continue
            if max(xs) - min(xs) > 300 or max(ys) - min(ys) > 300: continue   # stray geometry
            if max(xs) - min(xs) < 0.12 and max(ys) - min(ys) < 0.12: continue
            out.append((src, pts))
    for e in doc.modelspace():
        walk([e], e.dxf.name if e.dxftype() == 'INSERT' else 'msp:' + e.dxf.layer, 0)
    return out


# Per-element network tracking (Aly, 8-Dec): chamber names (MH-04, DP-07, VALVE CHAMBER - 02, IC-01...) are the labels
# on layer C-SSWR-TEXT inside each IFC network block; the leader arrow marks the chamber. Pipes are the centre / pipe
# lines of the block, named by the chambers at their ends. Each network's P6 activities are split: chamber works
# (chamber excavation, PC, RC footing & walls, insulation) go to every chamber, pipe works (excavation, bedding,
# main pipes, backfilling) to every pipe. Amounts are 0, so the app and the P6 export take the plain average.
NET_SKIP = re.compile(r'^(OUT FALL|TRANSFORMER BASIN|HOLDING TANK|TO PROPOSED|CONCRETE ENCASEMENT)', re.I)
NET_FIX = {('oily', 'MH-07'): None}   # leader points at a pipe label: use the pipe end nearest the label
NET_TYPE = [(r'^MH', 'Manhole'), (r'^DP', 'Drain point'), (r'^VALVE', 'Valve chamber'), (r'^IC', 'Inspection chamber')]


def net_elements(doc, acts):
    dist = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1])
    inwin = lambda q: WIN[0] < q[0] < WIN[2] and WIN[1] < q[1] < WIN[3]
    elements, shapes = [], {}
    for ins in doc.modelspace().query('INSERT'):
        key = next((k for k in NETWORKS if ins.dxf.name.startswith(k)), None)
        if not key: continue
        bname, net = NETWORKS[key]
        texts, leads, pipes = [], [], []
        def walk(ents, d):
            for e in ents:
                t = e.dxftype()
                if t == 'INSERT' and d < 6:
                    try: walk(list(e.virtual_entities()), d + 1)
                    except Exception: pass
                elif t == 'MTEXT' and e.dxf.layer == 'C-SSWR-TEXT': texts.append((e.plain_text().split('\n')[0].strip(), (e.dxf.insert.x, e.dxf.insert.y)))
                elif t == 'LEADER' and e.dxf.layer == 'C-SSWR-TEXT': leads.append([(v.x, v.y) for v in e.vertices])
                elif t in ('LINE', 'LWPOLYLINE') and e.dxf.layer in ('C-SSWR-CNTR', 'C-SSWR-PIPE'):
                    pts = [(v.x, v.y) for v in zpath.make_path(e).flattening(0.03)]
                    if len(pts) >= 2 and inwin(pts[0]) and dist(pts[0], pts[-1]) >= 1.0: pipes.append((pts[0], pts[-1]))
        walk(list(ins.virtual_entities()), 0)
        # chambers: label -> nearest unused leader end -> its arrow
        cham, used = [], set()
        for name, q in sorted((t for t in texts if inwin(t[1]) and not re.match(r'(D:|CONCRETE ENCASEMENT)', t[0], re.I)), key=lambda t: t[0]):
            cand = sorted((min(dist(l[-1], q), dist(l[0], q)), i) for i, l in enumerate(leads) if i not in used)
            if (net, name) in NET_FIX or not cand or cand[0][0] > 8:
                ends = [e for pp in pipes for e in pp]
                tip = min(ends, key=lambda e: dist(e, q)) if ends else q
            else:
                i = cand[0][1]; used.add(i); l = leads[i]
                tip = l[0] if dist(l[-1], q) <= dist(l[0], q) else l[-1]
            cham.append((name, (round(tip[0], 2), round(tip[1], 2))))
        nice = lambda n: re.sub(r'\s*-\s*', '-', n.title()) if NET_SKIP.match(n) or n.startswith('VALVE') else n
        # pipes: merge duplicates (double pipe outlines, parallel runs) by the chambers at their ends
        runs = {}
        for a, b in pipes:
            ea = min(cham, key=lambda c: dist(c[1], a)); eb = min(cham, key=lambda c: dist(c[1], b))
            tol = lambda c: 5 if c[0].startswith('HOLDING TANK') else 2.5   # tank label arrow sits on the tank's far edge
            na = ea[0] if dist(ea[1], a) < tol(ea) else None; nb = eb[0] if dist(eb[1], b) < tol(eb) else None
            if na and na == nb: continue
            if any(x and x.startswith('TRANSFORMER BASIN') for x in (na, nb)): continue   # basin outlets belong to the transformer foundations
            k = (na, nb) if na and nb else (na or nb or '', round(a[0]), round(a[1]))
            if na and nb and (nb, na) in runs: k = (nb, na)
            runs.setdefault(k, (a, b, na, nb))
        ids = [a for a in acts if a['b'] == bname]
        num = lambda a: int(a['id'].rsplit('.', 1)[1])
        pcs = {num(a) for a in ids if re.match(r'pc', a['n'], re.I)}
        is_ch = lambda a: bool(re.match(r'(pc|rc|insulation)', a['n'], re.I)) or (re.match(r'excavation', a['n'], re.I) and num(a) + 1 in pcs)
        row = lambda a: [a['id'], 0, a.get('p') or 0, a.get('as'), a.get('af')]
        ach = [row(a) for a in ids if is_ch(a)]; apipe = [row(a) for a in ids if not is_ch(a)]
        tag = net.upper()
        for name, q in cham:
            if NET_SKIP.match(name): continue
            k = f'Y-{tag}-{re.sub(r"[^A-Z0-9]+", "-", name.upper())}'
            t = next((v for r_, v in NET_TYPE if re.match(r_, name)), 'Chamber')
            elements.append({'k': k, 'n': nice(name), 'net': bname, 'g': 'Manholes & chambers', 't': t, 'p': list(q), 'a': ach})
            h = 0.7 if t == 'Drain point' else 0.6
            shapes.setdefault(bname, []).append({'pts': [[q[0] - h, q[1] - h], [q[0] + h, q[1] - h], [q[0] + h, q[1] + h], [q[0] - h, q[1] + h]], 'el': k})
        for (a, b, na, nb) in runs.values():
            n = f'{nice(na) if na else "end"} → {nice(nb) if nb else "end"}'
            k = f'Y-{tag}-P-{re.sub(r"[^A-Z0-9]+", "-", n.upper()).strip("-")}'
            if any(e['k'] == k for e in elements): k += f'-{len(elements)}'
            elements.append({'k': k, 'n': 'Pipe ' + n, 'net': bname, 'g': 'Pipes', 't': 'Pipe', 'l': [[round(a[0], 2), round(a[1], 2)], [round(b[0], 2), round(b[1], 2)]], 'a': apipe})
        print(bname, sum(1 for e in elements if e['net'] == bname and e['t'] != 'Pipe'), 'chambers,', len(runs), 'pipes;',
              len(ach), 'chamber activities,', len(apipe), 'pipe activities')
    return elements, shapes



# Raceways (Aly, 8-Dec): electrical manholes are the 2.3 m squares (layer PSP-PD-EQAR-CEQP) of block
# "Plant Overall Cable Raceway R04", named by their MH-xx labels; a duct bank is a straight run between two
# manholes that the raceway / conduit lines follow for 90% of its length. All go to the single P6 building
# "SC Area - Duct Banks and Manholes": manhole activities (excavation, PC, RC footing / walls, slab & cover,
# insulation, backfill) to every manhole, "Duct - ..." activities to every duct bank. P6 % = plain average.
RW_BLDG = 'SC Area - Duct Banks and Manholes'
RW_INSIDE = ('Synchronous Condenser Building', 'Main Electrical Building', 'Compressed Air Building', 'Fire Fighting Pump Room', 'Emergency Diesel Generator (EDG)')
# trench network split between the P6 trench buildings (box = x0, y0, x1, y1 on the plant grid; None = the rest)
TRENCH_BOXES = [('SC Area - Trenches Works Under GCB Area', (5011, 9990, 5027, 10022)),
                ('Cable Trenches - Compressed Air & Fire Pump Room', (5025, 10023, 5045, 10045)),
                ('SC Area - Trenches Works For the Remaining Area', None)]


def pdf_footprint(pdf, doc):
    """Footprint of every raceway / duct bank / trench from Aly's PDF plot of the "Raceways & Trenches" frame
    (8-Dec). The PDF is the frame around the second copy of the raceway block: its red frame rectangle maps onto
    the colour-1 polyline round the "Raceways & Trenches" title, and the copy's insert offset brings it back onto
    the plant grid. All blue strokes are thickened and closed so hatches and trench walls fill in."""
    import pdfplumber
    from shapely.geometry import LineString as SL, Polygon as SP
    from shapely.ops import unary_union
    from ezdxf import bbox
    ms = doc.modelspace()
    ins = [e.dxf.insert for e in ms.query('INSERT') if e.dxf.name.startswith('Plant Overall Cable Raceway')]
    o = max(ins, key=lambda v: v.x) - min(ins, key=lambda v: v.x)
    t = next(e.dxf.insert for e in ms.query('TEXT MTEXT') if 'Raceways & Trenches' in (e.plain_text() if e.dxftype() == 'MTEXT' else e.dxf.text))
    fr = [b for b in (bbox.extents([e]) for e in ms.query('LWPOLYLINE') if e.dxf.get('color') == 1 and e.closed)
          if b.extmin.x <= t.x <= b.extmax.x and b.extmin.y <= t.y <= b.extmax.y]
    fr = max(fr, key=lambda b: b.size.x)
    pg = pdfplumber.open(pdf).pages[0]
    r = max((r for r in pg.rects if r.get('stroking_color') == (1.0, 0.0, 0.0)), key=lambda r: r['width'])
    S = r['width'] / fr.size.x
    T = lambda x, y: (fr.extmin.x + (x - r['x0']) / S - o.x, fr.extmax.y - (y - r['top']) / S - o.y)
    blue = (0.0, 0.0, 1.0)
    segs = [SL([T(x, y) for x, y in (q.get('pts') or [(q['x0'], q['top']), (q['x1'], q['bottom'])])])
            for q in pg.lines + pg.curves + pg.rects if blue in (q.get('stroking_color'), q.get('non_stroking_color'))]
    fp = unary_union([g.buffer(0.08, quad_segs=2) for g in segs if g.length > 0]).buffer(0.6, quad_segs=2).buffer(-0.6, quad_segs=2)
    out = [SP(g.exterior) for g in (fp.geoms if hasattr(fp, 'geoms') else [fp])]   # trench insides filled
    print('raceway PDF: scale %.3f pt/m, %d strokes' % (S, len(segs)))
    return unary_union(out).simplify(0.05)


def raceway_elements(doc, acts):
    dist = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1])
    inwin = lambda q: WIN[0] < q[0] < WIN[2] and WIN[1] < q[1] < WIN[3]
    ins = next((e for e in doc.modelspace().query('INSERT') if e.dxf.name.startswith('Plant Overall Cable Raceway')), None)
    if ins is None: return [], []
    ox, oy = ins.dxf.insert.x, ins.dxf.insert.y          # inserted at ~0,0 without scale: block coords = site coords
    texts, geom = [], []
    def walk(ents, d, src):
        for e in ents:
            t = e.dxftype()
            if t == 'INSERT' and d < 6:
                try: walk(list(e.virtual_entities()), d + 1, e.dxf.name)
                except Exception: pass
            elif t in ('MTEXT', 'TEXT'):
                texts.append(((e.plain_text() if t == 'MTEXT' else e.dxf.text), (e.dxf.insert.x + ox, e.dxf.insert.y + oy)))
            elif t not in SKIP_T:
                try: pts = [(v.x + ox, v.y + oy) for v in zpath.make_path(e).flattening(0.05)]
                except Exception: continue
                if len(pts) >= 2 and inwin(pts[0]): geom.append((e.dxf.layer, src, pts))
    walk(list(doc.blocks.get(ins.dxf.name)), 0, ins.dxf.name)
    labels = [(re.split(r'[\s\n]', t)[0], q) for t, q in texts if inwin(q) and re.match(r'MH-\d+', t)]
    mh = []
    for lay, src, pts in geom:
        xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
        if lay != 'PSP-PD-EQAR-CEQP' or max(xs) - min(xs) < 2.1 or max(xs) - min(xs) > 4: continue
        c = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
        name, q = min(labels, key=lambda l: dist(l[1], c))
        if dist(q, c) < 2 and not any(dist(m[1], c) < 1 for m in mh): mh.append([name, c])
    for name, q in labels:                                  # labelled manholes drawn another way (MH-16)
        if not any(dist(m[1], q) < 2 for m in mh):
            sq = [p for lay, src, p in geom if lay == '0' and len(p) >= 4 and dist(p[0], p[-1]) < 0.05 and dist(((min(x for x, _ in p) + max(x for x, _ in p)) / 2, (min(y for _, y in p) + max(y for _, y in p)) / 2), q) < 1.5]
            mh.append([name, ((min(x for x, _ in sq[0]) + max(x for x, _ in sq[0])) / 2, (min(y for _, y in sq[0]) + max(y for _, y in sq[0])) / 2) if sq else q])
    seen = {}
    for m in mh: seen.setdefault(m[0], []).append(m)
    for name, ms in seen.items():                           # the drawing labels two manholes MH-11: tell them apart
        if len(ms) > 1:
            for m in sorted(ms, key=lambda m: m[1][0]): m[0] = f"{name} ({'west' if m is min(ms, key=lambda m: m[1][0]) else 'east'})"
    segs = []
    for lay, src, pts in geom:
        if lay in ('Raceway', 'PSP-PD-ELEC-DBCC', 'PSP-PD-ELEC-CNDT') or (lay == '0' and (src.startswith('P1B') or src.startswith('Plant'))):
            segs += list(zip(pts, pts[1:]))
    grid = {}
    for sg in segs:
        for gx in range(int(min(sg[0][0], sg[1][0]) // 2), int(max(sg[0][0], sg[1][0]) // 2) + 1):
            for gy in range(int(min(sg[0][1], sg[1][1]) // 2), int(max(sg[0][1], sg[1][1]) // 2) + 1):
                grid.setdefault((gx, gy), []).append(sg)
    def dseg(p, sg):
        (x1, y1), (x2, y2) = sg; dx, dy = x2 - x1, y2 - y1; L = dx * dx + dy * dy
        t = 0 if L == 0 else max(0, min(1, ((p[0] - x1) * dx + (p[1] - y1) * dy) / L))
        return math.hypot(p[0] - x1 - t * dx, p[1] - y1 - t * dy)
    near = lambda p: any(dseg(p, sg) < 0.8 for sg in grid.get((int(p[0] // 2), int(p[1] // 2)), []))
    runs = []
    for i in range(len(mh)):
        for j in range(i + 1, len(mh)):
            a, b = mh[i][1], mh[j][1]; L = dist(a, b)
            if L > 70 or L < 3: continue
            n = int(L); pts = [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(2, n - 1)]
            if not pts or any(k not in (i, j) and dseg(mh[k][1], (a, b)) < 1.5 for k in range(len(mh))): continue
            if sum(map(near, pts)) / len(pts) > 0.9: runs.append((mh[i], mh[j]))
    ids = [a for a in acts if a['b'] == RW_BLDG]
    row = lambda a: [a['id'], 0, a.get('p') or 0, a.get('as'), a.get('af')]
    amh = [row(a) for a in ids if not a['n'].lower().startswith('duct')]
    adb = [row(a) for a in ids if a['n'].lower().startswith('duct')]
    els, shapes = [], []
    key = lambda n: re.sub(r'[^A-Z0-9]+', '-', n.upper()).strip('-')
    for name, c in sorted(mh, key=lambda m: [int(x) if x.isdigit() else x for x in re.split(r'(\d+)', m[0])]):
        k = f'Y-RW-{key(name)}'
        els.append({'k': k, 'n': name, 'net': 'Raceways SC Area', 'g': 'Duct banks and manholes', 't': 'Manhole', 'p': [round(c[0], 2), round(c[1], 2)], 'a': amh})
        shapes.append({'pts': [[round(c[0] + dx, 2), round(c[1] + dy, 2)] for dx, dy in ((-1.15, -1.15), (1.15, -1.15), (1.15, 1.15), (-1.15, 1.15))], 'el': k})
    for (na, a), (nb, b) in runs:
        k = f'Y-RW-DB-{key(na)}-{key(nb)}'
        els.append({'k': k, 'n': f'Duct bank {na} → {nb}', 'net': 'Raceways SC Area', 'g': 'Duct banks and manholes', 't': 'Duct bank',
                    'l': [[round(a[0], 2), round(a[1], 2)], [round(b[0], 2), round(b[1], 2)]], 'a': adb})
    # Real-width outlines (Aly, 8-Dec: ducts drawn too thin). Footprint = every raceway / duct / trench line of the
    # block, thickened and closed so the parallel conduit lines and trench walls fill in (needs shapely). Embedded
    # conduits inside buildings are left out. Pieces: manhole-to-manhole duct banks -> their element; the large
    # connected trench network -> the P6 trench buildings (GCB box / compressed-air box / rest); every other piece
    # next to a manhole -> a duct bank element "Duct bank at MH-xx".
    from shapely.geometry import LineString as SL, Polygon as SP, Point as SPt, box as sbox
    from shapely.ops import unary_union
    skip = [SP(s_['pts']).buffer(-0.5) for b in BUILDINGS if b[0] in RW_INSIDE for s_ in [{'pts': x} for x in b[2]]]
    lines = []
    for lay, src, pts in geom:
        if lay in ('Raceway', 'PSP-PD-ELEC-DBCC') or (lay == '0' and src.startswith('Plant')):
            g = SL(pts)
            for B in skip: g = g.difference(B)
            if not g.is_empty: lines.append(g)
    fp = unary_union([l.buffer(0.08, quad_segs=2) for l in lines]).buffer(0.7, quad_segs=2).buffer(-0.7, quad_segs=2).simplify(0.05)
    if '--raceway-pdf' in sys.argv:                         # Aly's clean raceway plot (8-Dec) replaces the DXF lines
        fp = pdf_footprint(sys.argv[sys.argv.index('--raceway-pdf') + 1], doc)
    used = unary_union([SPt(m[1]).buffer(1.2, cap_style=3) for m in mh])
    def polys(g):
        out = []
        for q in (g.geoms if hasattr(g, 'geoms') else [g]):
            if q.geom_type == 'Polygon' and q.area > 0.3: out.append([[round(x, 2), round(y, 2)] for x, y in list(q.exterior.coords)[:-1]])
        return out
    for el in [e for e in els if e['t'] == 'Duct bank']:
        g = fp.intersection(SL(el['l']).buffer(1.6, cap_style=2)).difference(used); used = used.union(g)
        shapes += [{'pts': q, 'el': el['k']} for q in polys(g)]
    rest = fp.difference(used).buffer(-0.05).buffer(0.05)
    trench = {}
    n_at = {}
    for g in sorted((rest.geoms if hasattr(rest, 'geoms') else [rest]), key=lambda g: -g.area):
        if g.area < 1.0: continue
        near = sorted((m for m in mh if g.distance(SPt(m[1])) < 2.0), key=lambda m: g.distance(SPt(m[1])))
        if g.area > 150 or not near and g.area > 10:      # trench network / stand-alone trench
            for bname, bx in TRENCH_BOXES:
                part = g.intersection(sbox(*bx)) if bx else g
                if not part.is_empty: trench.setdefault(bname, []).extend(polys(part))
                g = g.difference(sbox(*bx)) if bx else g
            continue
        if not near: near = [min(mh, key=lambda m: g.distance(SPt(m[1])))]
        nm = near[0][0]; n_at[nm] = n_at.get(nm, 0) + 1
        k = f'Y-RW-DBX-{key(nm)}-{n_at[nm]}'
        c = g.representative_point()
        els.append({'k': k, 'n': f'Duct bank at {nm}' + (f' ({n_at[nm]})' if n_at[nm] > 1 else ''), 'net': 'Raceways SC Area', 'g': 'Duct banks and manholes',
                    't': 'Duct bank', 'p': [round(c.x, 2), round(c.y, 2)], 'a': adb})
        shapes += [{'pts': q, 'el': k} for q in polys(g)]
    shapes.sort(key=lambda s_: 1 if any(e['k'] == s_['el'] and e['t'] == 'Manhole' for e in els) else 0)
    print('raceways:', len(mh), 'manholes,', len(runs), 'manhole-to-manhole duct banks,', sum(1 for e in els if e['k'].startswith('Y-RW-DBX')), 'other duct banks;',
          {b: len(v) for b, v in trench.items()}, 'trench shapes;', len(amh), 'manhole activities,', len(adb), 'duct activities')
    return els, shapes, trench


def main():
    doc = ezdxf.readfile(sys.argv[1])
    G = explode(doc)
    acts = json.load(open(os.path.join(OUT, 'activities.json')))['activities']
    ids = {}
    for a in acts: ids.setdefault(a['b'], []).append(a['id'])
    buildings, lines = [], []
    def add(name, area, shapes):
        if name not in ids: print('not in activity list:', name); return
        xs = [p[0] for s in shapes for p in s]; ys = [p[1] for s in shapes for p in s]
        buildings.append({'id': 'y%02d' % (len(buildings) + 1), 'name': name, 'area': area, 'ids': ids[name],
                          'shapes': [{'pts': s} for s in shapes], 'bb': [min(xs), min(ys), max(xs), max(ys)]})
    # networks first (drawn underneath)
    for key, (name, net) in NETWORKS.items():
        shapes, pipes = [], []
        for src, pts in G:
            if key not in src: continue
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            closed = math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 0.05
            r = [[round(x, 2), round(y, 2)] for x, y in pts]
            if closed and max(xs) - min(xs) < 4 and max(ys) - min(ys) < 4 and max(xs) - min(xs) > 0.5:
                shapes.append(r)
            elif not closed and math.hypot(xs[-1] - xs[0], ys[-1] - ys[0]) > 1.5:
                lines.append({'net': net, 'pts': r})
                pipes.append(ribbon(r))
        if not shapes: shapes = pipes   # no chambers drawn (sewage): the pipes themselves are tapped
        print(name, 'shapes', len(shapes))
        if shapes: add(name, 'Infrastructure', shapes)
    elements, nshapes = net_elements(doc, acts)
    for b in buildings:
        if b['name'] in nshapes:
            sh = nshapes[b['name']]; xs = [p[0] for x in sh for p in x['pts']]; ys = [p[1] for x in sh for p in x['pts']]
            b['shapes'] = sh; b['bb'] = [min(xs), min(ys), max(xs), max(ys)]
    rw_els, rw_shapes, trench = raceway_elements(doc, acts)
    elements += rw_els
    for bname, sh in trench.items(): add(bname, 'Synchronous Condenser', sh)
    if rw_shapes: add(RW_BLDG, 'Synchronous Condenser', [x['pts'] for x in rw_shapes]); buildings[-1]['shapes'] = rw_shapes
    json.dump({'elements': elements}, open(os.path.join(OUT, 'network.json'), 'w'), separators=(',', ':'))
    # Excel export tab: every element x activity, with the activity % as the plain average of its elements (Aly, 8-Dec)
    an = {a['id']: a['n'] for a in acts}
    dt = lambda d: {'d': d} if d else None
    rows = [[e['net'], e['g'], e['n'], e['k'], e['t'], x[0], an.get(x[0], ''), dt(x[3]), dt(x[4]), (x[2] or 0) / 100, None]
            for e in elements for x in e['a']]
    json.dump([{'tab': 'Infra - Elements', 'source': 'Yanbu coordination drawing (manhole / chamber / pipe names)',
                'top': [['Infra networks - every manhole, chamber and pipe x its P6 activities'],
                        ['Actual Start, Actual Finish and % Complete per element are updated from the site app; the P6 activity % is the average of its elements.']],
                'head': ['Network', 'Group', 'Element', 'Element ID', 'Type', 'Activity ID', 'Activity Name', 'Actual Start', 'Actual Finish',
                         '% Complete', 'Activity % (average of its elements)'],
                'cols': {'el': 3, 'act': 5, 's': 7, 'f': 8, 'p': 9},
                'formulas': {'10': '=AVERAGEIF($F:$F,F{r},$J:$J)'}, 'rows': rows}],
              open(os.path.join(OUT, 'tracking.json'), 'w'), separators=(',', ':'))
    add(*PITS)
    for b in BUILDINGS: add(*b)
    for b in buildings:
        if b['name'] == 'Septic Tank':   # Aly 8-Dec: Tank 1 shows the first 50% of the Septic Tank progress, Tank 2 the rest
            for i, s_ in enumerate(b['shapes']):
                s_.update({'ids': b['ids'], 'part': f'Tank {i + 1}', 'range': [0, 50] if i == 0 else [50, 100],
                           'note': 'first 50% of the Septic Tank progress' if i == 0 else 'second 50% of the Septic Tank progress'})
    # Aly's edited boundaries (8-Dec): DXF with one layer APP-<BUILDING NAME> per building; its closed
    # polylines replace that building's shapes. Usage: ... --boundaries "<edited boundaries dxf>"
    if '--boundaries' in sys.argv:
        bd = ezdxf.readfile(sys.argv[sys.argv.index('--boundaries') + 1])
        lay = {}
        for e in bd.modelspace().query('LWPOLYLINE'):
            if e.dxf.layer.startswith('APP-') and len(e) >= 3:
                lay.setdefault(e.dxf.layer, []).append([[round(x, 2), round(y, 2)] for x, y in e.get_points('xy')])
        for b in buildings:
            k = 'APP-' + re.sub(r'[^A-Za-z0-9]+', '_', b['name']).strip('_').upper()[:60]
            if b['name'] in nshapes or b['name'] in ('Septic Tank', RW_BLDG) or b['name'] in dict(TRENCH_BOXES): continue   # per-element networks / tank parts come from the drawing
            if k in lay and lay[k] != [s['pts'] for s in b['shapes']]:
                sh = lay[k]; xs = [p[0] for s in sh for p in s]; ys = [p[1] for s in sh for p in s]
                b['shapes'] = [{'pts': s} for s in sh]; b['bb'] = [min(xs), min(ys), max(xs), max(ys)]
                print('boundary from edit:', b['name'], len(sh), 'shapes')

    # background plan
    x0, y0, x1, y1 = WIN
    d = []
    for src, pts in G:
        if any(s in src for s in SKIP_SRC) or any(k in src for k in NETWORKS): continue
        d.append('M' + ' '.join(f'{x - x0:.2f} {y1 - y:.2f}' for x, y in pts))
    os.makedirs(os.path.join(OUT, 'plans'), exist_ok=True)
    open(os.path.join(OUT, 'plans', 'site.svg'), 'w').write(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {x1 - x0} {y1 - y0}"><path fill="none" stroke="#7b8794" stroke-width="0.04" stroke-linecap="round" d="{"".join(d)}"/></svg>')
    # building names on the map (same format as Mourjan dxf-names.json: centres)
    kks = []
    for e in list(doc.blocks.get('Buildings_KKS')) + [e for e in doc.modelspace() if e.dxftype() == 'TEXT' and e.dxf.layer == 'BLDG_KKS']:
        if e.dxftype() == 'TEXT' and WIN[0] < e.dxf.insert.x < WIN[2] and WIN[1] < e.dxf.insert.y < WIN[3]:
            kks.append([round(e.dxf.insert.x, 2), round(e.dxf.insert.y, 2), e.dxf.text.strip()])
    json.dump({'c': kks}, open(os.path.join(OUT, 'dxf-names.json'), 'w'))
    layout = {'source': os.path.basename(sys.argv[1]), 'bounds': [4895, 9895, 5080, 10160],
              'areas': [{'name': 'Site', 'href': 'data/yanbu/plans/site.svg', 'bounds': list(WIN), 'plan': True}]
                       + [{'name': n, 'href': None, 'bounds': b} for n, b in AREAS],
              'buildings': buildings, 'lines': lines}
    json.dump(layout, open(os.path.join(OUT, 'layout.json'), 'w'), separators=(',', ':'))
    linked = sum(len(b['ids']) for b in buildings)
    print(len(buildings), 'shapes linked to', linked, 'of', len(acts), 'activities;', len(lines), 'pipe lines;',
          round(os.path.getsize(os.path.join(OUT, 'plans', 'site.svg')) / 1e6, 2), 'MB svg')
    print('not on the map:', sorted({a['b'] for a in acts} - {b['name'] for b in buildings}))


main()
