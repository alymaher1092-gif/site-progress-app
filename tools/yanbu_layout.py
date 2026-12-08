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
    add(*PITS)
    for b in BUILDINGS: add(*b)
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
