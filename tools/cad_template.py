"""Build app/data/cad-template.dxf + app/data/cad-items.json for the AutoCAD status export.

Usage: python3 tools/cad_template.py [yanbu]   (run again whenever layout.json or network.json is rebuilt)
       Without an argument: Mourjan (app/data). "yanbu": Yanbu Substation (app/data/yanbu), whose infra
       networks are plain activities: a network's pipes and chambers all take the status of its activities.

The drawing is in plant-grid coordinates (same as the site coordination layout). Model space holds every
shape once per theme. Each shape sits on a placeholder layer "Q<n>"; at export time the app works out the
status of item n and renames the placeholder to the theme's status layer (e.g. BSUB-GREEN). Seven paper-space
layouts each show one theme: a viewport freezes the other themes' layers, plus a title and a legend whose
counts / date are filled by the app (text placeholders like #N:BSUB:GREEN#).
"""
import json, os, re, sys
import ezdxf
from ezdxf.enums import TextEntityAlignment

PROJ = sys.argv[1] if len(sys.argv) > 1 else 'mrj'
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', *(['yanbu'] if PROJ == 'yanbu' else []))
HEAD = 'YANBU SUBSTATION - CIVIL WORKS' if PROJ == 'yanbu' else 'RABIGH 2 IPP EXPANSION - CIVIL WORKS'
L = json.load(open(os.path.join(ROOT, 'layout.json')))
N = json.load(open(os.path.join(ROOT, 'network.json')))

STATUS = [('GREY', 8), ('RED', 1), ('CYAN', 4), ('YELLOW', 2), ('GREEN', 3)]
THEMES = [  # code, layout name, title, legend (status -> label); linear legend used for pipes / ducts
    ('BSUB', '1-Buildings substructure', 'BUILDINGS - SUBSTRUCTURE (UP TO RC FOUNDATIONS)'),
    ('BSUP', '2-Buildings superstructure', 'BUILDINGS - SUPERSTRUCTURE'),
    ('RACE', '3-Raceways', 'RACEWAYS - MANHOLES & DUCT BANKS'),
    ('OILY', '4-Oily network', 'OILY WASTEWATER NETWORK'),
    ('CHEM', '5-Chemical network', 'CHEMICAL NETWORK'),
    ('STORM', '6-Storm network', 'STORM WATER NETWORK'),
    ('SEA', '7-Sea water network', 'SEA WATER NETWORK'),
]
if PROJ == 'yanbu':
    THEMES = THEMES[:2] + [('RACE', '3-Raceways', 'RACEWAYS - MANHOLES & DUCT BANKS'), ('OILY', '4-Oily network', 'OILY WASTEWATER NETWORK'),
                           ('STORM', '5-Storm network', 'STORM WATER NETWORK'), ('SEWAGE', '6-Sewage network', 'SEWAGE NETWORK')]
LEG_STRUCT = {
    'BSUB': [('GREY', 'Excavation not complete'), ('RED', 'Excavation complete, PC not started'), ('CYAN', 'PC started, in progress up to screed'),
             ('YELLOW', 'After-screed works in progress'), ('GREEN', 'RC foundations complete')],
    'BSUP': [('GREY', 'RC foundations not complete'), ('RED', 'RC foundations complete, superstructure not started'), ('CYAN', 'Walls / columns / pedestals in progress'),
             ('YELLOW', 'Slabs / roof in progress'), ('GREEN', 'Superstructure concrete complete')],
    'NET': [('GREY', 'Excavation not complete'), ('RED', 'Excavation complete, PC not started'), ('CYAN', 'PC started, in progress up to screed'),
            ('YELLOW', 'After-screed / structure works in progress'), ('GREEN', 'All concrete works complete')],
}
LEG_LINE = [('GREY', 'Not started'), ('RED', 'Excavation'), ('YELLOW', 'In progress'), ('GREEN', 'Completed')]

doc = ezdxf.new('R2010', setup=True)
doc.units = ezdxf.units.M
doc.layers.add('BACKGROUND', color=9)
doc.layers.add('OUTLINES', color=8)
doc.layers.add('TITLE', color=7)
doc.layers.add('NOT-APPLICABLE', color=254)
for code, *_ in THEMES:
    for s, c in STATUS:
        doc.layers.add(f'{code}-{s}', color=c)
msp = doc.modelspace()
items = []  # [theme, kind ('b' building | 's' structure | 'l' linear), ids or element key]

def item(theme, kind, ref):
    items.append([theme, kind, ref])
    return f'Q{len(items) - 1}'

def poly(pts, layer, closed=False, width=0, fill=False):
    pts = [tuple(p) for p in pts]
    if len(pts) < 2: return
    msp.add_lwpolyline(pts, close=closed, dxfattribs={'layer': layer, 'const_width': width} if width else {'layer': layer})
    if fill and closed and len(pts) >= 3:
        h = msp.add_hatch(dxfattribs={'layer': layer}); h.set_solid_fill(color=256); h.paths.add_polyline_path(pts, is_closed=True)
        h.transparency = 0.55

def mark(p, layer, r=0.9):
    msp.add_circle(tuple(p), r, dxfattribs={'layer': layer})
    h = msp.add_hatch(dxfattribs={'layer': layer}); h.set_solid_fill(color=256)
    h.paths.add_edge_path().add_arc(tuple(p), r, 0, 360)

NET_THEME = {'oily': 'OILY', 'storm': 'STORM', 'sewage': 'SEWAGE'}
net_ids = {}  # Yanbu: network theme -> activity ids of that network
for b in L['buildings']:
    for k, th in NET_THEME.items():
        if PROJ == 'yanbu' and b['name'].lower().startswith(k) and 'network' in b['name'].lower(): net_ids[th] = b['ids']
el_themes = {NET_THEME[k] for k in NET_THEME for e in N['elements'] if k in e['net'].lower()}  # networks tracked per element: their own pipes carry the status
for ln in L['lines']:
    th = NET_THEME.get(ln['net'])
    if PROJ == 'yanbu' and th in net_ids and th not in el_themes: poly(ln['pts'], item(th, 'nl', net_ids[th]), width=0.5)
    else: poly(ln['pts'], 'BACKGROUND')

el_shapes = {}
for b in L['buildings']:
    for s in b['shapes']:
        if s.get('el'):
            el_shapes.setdefault(s['el'], []).append(s['pts'])
            continue
        poly(s['pts'], 'OUTLINES', closed=True)
        kind = 'r' if re.match(r'^(Manholes|Duct bank|Handholes|Joint bay|Direct buried)', b['name'], re.I) else 'i' if re.search(r'(network|sump|Valve chamber|^Circulating water \d)', b['name'], re.I) else 'b'
        if PROJ == 'yanbu' and kind == 'i':
            th = next((t for k, t in NET_THEME.items() if b['name'].lower().startswith(k)), None)
            if th and th != 'SEWAGE':  # sewage shapes are the pipes themselves (drawn from the lines)
                poly(s['pts'], item(th, 'ns', b['ids']), closed=True, fill=True)
            continue
        if kind != 'b': continue
        ids = s.get('ids') or b['ids']
        if not ids: continue
        for theme in ('BSUB', 'BSUP'):
            poly(s['pts'], item(theme, 'b', ids), closed=True, fill=True)

def theme_of(net):
    if net.startswith('Raceways'): return 'RACE'
    if 'Oily' in net: return 'OILY'
    if 'Chemical' in net: return 'CHEM'
    if 'Storm' in net: return 'STORM'
    if 'Sea' in net: return 'SEA'
    if 'Sewage' in net: return 'SEWAGE'
    return None

LINEAR = re.compile(r'pipe|duct|line|channel|earthworks|force main', re.I)
for e in N['elements']:
    th = theme_of(e['net'])
    if not th or e.get('hide'): continue
    kind = 'l' if LINEAR.search(e['t']) else 's'
    shapes = el_shapes.get(e['k'], [])
    has = shapes or e.get('l') or e.get('p') or e.get('ls') or e.get('ps')
    if not has: continue
    q = item(th, kind, e['k'])
    for pts in shapes: poly(pts, q, closed=True, fill=True)
    if not shapes:
        if e.get('l'): poly(e['l'], q, width=0.6)
        for ln in e.get('ls') or []: poly(ln, q, width=0.6)
        for p in e.get('ps') or []: mark(p, q, 0.6)
        if e.get('p') and not (e.get('l') or e.get('ls') or e.get('ps')): mark(e['p'], q)

# ---- paper-space layouts ----
x0, y0, x1, y1 = L['bounds']
for a in L['areas']:
    x0, y0, x1, y1 = min(x0, a['bounds'][0]), min(y0, a['bounds'][1]), max(x1, a['bounds'][2]), max(y1, a['bounds'][3])
cx, cy, w, h = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) * 1.04, (y1 - y0) * 1.04
PW, PH = 1189, 841  # A0 landscape, mm
VW, VH = PW - 40, PH - 170
view_h = max(h, w * VH / VW)
all_theme_layers = {code: [f'{code}-{s}' for s, _ in STATUS] for code, *_ in THEMES}
first = True
for code, name, title in THEMES:
    lay = doc.layouts.new(name)  # (renaming Layout1 leaves a stale dictionary key, so it is deleted below)
    lay.page_setup(size=(PW, PH), margins=(0, 0, 0, 0), units='mm')
    vp = lay.add_viewport(center=(PW / 2, 20 + VH / 2 + 130), size=(VW, VH), view_center_point=(cx, cy), view_height=view_h)
    vp.frozen_layers = [l for c, ls in all_theme_layers.items() if c != code for l in ls]
    lay.add_lwpolyline([(10, 10), (PW - 10, 10), (PW - 10, PH - 10), (10, PH - 10)], close=True, dxfattribs={'layer': 'TITLE'})
    lay.add_text(f'{HEAD} - {title}', height=12, dxfattribs={'layer': 'TITLE'}).set_placement((30, 105))
    lay.add_text('Status as of #DATE#  -  progress from P6 #P6DATE# plus approved site updates  -  scale about 1:#SCALE#', height=7, dxfattribs={'layer': 'TITLE'}).set_placement((30, 85))
    legs = LEG_STRUCT.get(code, LEG_STRUCT['NET'])
    rows = [('', legs)] if code in ('BSUB', 'BSUP') else [('Manholes / pits / chambers', legs), ('Pipes / duct banks', LEG_LINE)]
    lx = 30
    yy = 62
    for head, leg in rows:
        if head: lay.add_text(head, height=6, dxfattribs={'layer': 'TITLE'}).set_placement((lx, yy)); yy -= 12
        x = lx
        for st, lab in leg:
            hh = lay.add_hatch(dxfattribs={'layer': 'TITLE'}); hh.set_solid_fill(color=dict(STATUS)[st])
            hh.paths.add_polyline_path([(x, yy), (x + 14, yy), (x + 14, yy + 8), (x, yy + 8)], is_closed=True)
            kind = 'L' if head.startswith('Pipes') else 'S'
            lay.add_text(f'{lab} (#N:{code}:{kind}:{st}#)', height=5, dxfattribs={'layer': 'TITLE'}).set_placement((x + 18, yy + 1.5))
            x += 230
        yy -= 16
    lay.add_text('Generated by the Site Progress app', height=4, dxfattribs={'layer': 'TITLE'}).set_placement((PW - 230, 20))
doc.layouts.delete('Layout1')
doc.set_modelspace_vport(height=view_h, center=(cx, cy))
out = os.path.join(ROOT, 'cad-template.dxf')
doc.saveas(out)
json.dump({'items': items, 'scale': round(view_h / VH * 1000 / 100) * 100}, open(os.path.join(ROOT, 'cad-items.json'), 'w'), separators=(',', ':'))
from collections import Counter
print(out, os.path.getsize(out) // 1024, 'KB', len(items), 'items', Counter((i[0], i[1]) for i in items))
