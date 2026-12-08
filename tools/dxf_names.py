"""Check and fix network element names / positions on the map against the annotated mechanical DXF.

Usage: python3 tools/dxf_names.py "<annotation-report.xlsx>"
Run after tools/infra_dxf.py (and before tools/cad_template.py) whenever the map is rebuilt.

The annotation report lists every chamber and pipe name written on the annotated drawing
("19- Mech ... 25-11-2026 - ANNOTATED.dxf"), with its position in plant-grid coordinates (= map).
Sheets "Added" (annotated by the script) and "Skipped (done by hand)" (Aly's own chemical labels).

For each Storm / Oily / Chemical / Sea water / Sewage element in network.json:
- the drawing has the same name: if the element is more than 2 m away (chambers) or the pipe line is
  more than 2 m from the label, the element is moved to the drawing position ("moved");
- the drawing has no such name but a chamber / pipe of the drawing sits on the element: if the app name
  is only a placeholder from the tracking sheet ("(no label)", "?", "P01 GRP ...", "P BC-30 to MH-1.1.5"),
  the element takes the drawing name ("renamed", the tracking-sheet name is kept in "n0");
  otherwise the drawing name is kept in "dn" and shown in the element popup ("differs").
Also writes app/data/dxf-names.json (all drawing names, shown as labels when zoomed in on the map)
and tools/dxf-names-check.csv (one row per element with what was found and done).
"""
import csv, json, math, os, re, sys, collections
import openpyxl

ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
NETF = os.path.join(ROOT, 'network.json')
N = json.load(open(NETF))
L = json.load(open(os.path.join(ROOT, 'layout.json')))

wb = openpyxl.load_workbook(sys.argv[1], read_only=True)
D = []
for sheet in ('Added', 'Skipped (done by hand)'):
    for r in list(wb[sheet].iter_rows(values_only=True))[1:]:
        if r[2] and '?' not in r[2]:
            D.append(dict(type=r[0], net=r[1], name=str(r[2]).strip(), x=float(r[3]), y=float(r[4])))

def fam(n):
    for k, v in (('Oily', 'Oily'), ('Chem', 'Chemical'), ('Storm', 'Storm'), ('Sea', 'Sea Water'), ('Sew', 'Sewage')):
        if k in n: return v
    return None
LNET = {'Oily': 'oily', 'Chemical': 'chem', 'Storm': 'storm', 'Sea Water': 'sea', 'Sewage': 'sewage'}
norm = lambda s: re.sub(r'[^A-Z0-9.\-]', '', str(s).upper().replace("'", '')).replace('-', '')
GROUP_LEVEL = {'Earthworks', 'Lines (pipes)', 'Manholes / chambers (structures)', 'Sump / pump station'}

def dseg(p, a, b):
    (x1, y1), (x2, y2) = a, b
    dx, dy = x2 - x1, y2 - y1; l2 = dx * dx + dy * dy
    t = 0 if l2 == 0 else max(0, min(1, ((p[0] - x1) * dx + (p[1] - y1) * dy) / l2))
    return math.dist(p, (x1 + t * dx, y1 + t * dy))
def dline(p, pts): return min(dseg(p, pts[i], pts[i + 1]) for i in range(len(pts) - 1)) if len(pts) > 1 else math.dist(p, pts[0])

# reference pipe lines from the drawing (infra_dxf.py), to give each pipe label its direction / segment
REF = collections.defaultdict(list)
for l in L['lines']:
    if l.get('src') == 'dxf':
        for i in range(len(l['pts']) - 1):
            REF[l['net']].append((l['pts'][i], l['pts'][i + 1]))
def ref_seg(d):
    segs = REF.get(LNET[d['net']], [])
    if not segs: return None, 99
    s = min(segs, key=lambda s: dseg((d['x'], d['y']), *s))
    return s, dseg((d['x'], d['y']), *s)

byname = collections.defaultdict(list)
for d in D: byname[(d['net'], d['type'], norm(d['name']))].append(d)

def placeholder(n):
    return bool(re.search(r'\(no label\)|^\?|^P\d{2} GRP|^P [A-Z]|^P-\(no label\)|^(MH|DP|CH)\d[\d.]*-\d+|^CH-\d+ \(|^DP60', n))

rows, cnt = [], collections.Counter()
for e in N['elements']:
    f = fam(e['net'])
    if not f or e['t'] in GROUP_LEVEL or e.get('z') or e.get('ls') or e.get('ps'): continue
    pipe = bool(e.get('l')) or bool(re.search(r'pipe|line', e['t'], re.I)) and 'chamber' not in e['t'].lower()
    typ = 'Pipe' if pipe else 'Chamber'
    core = re.sub(r'^\? \(= (\S+).*', r'\1', e['n']) if e['n'].startswith('?') else re.split(r' \(', e['n'])[0]
    pos = e.get('l') or ([e['p']] if e.get('p') else None)
    dist = (lambda d: dline((d['x'], d['y']), pos)) if pos else (lambda d: 1e9)
    hits = byname.get((f, typ, norm(core)), [])
    e.pop('df', None)  # set again below if still far
    act, info = '', ''
    if hits:
        h = min(hits, key=dist); dd = dist(h)
        if dd <= 2: act = 'ok'
        elif dd > 20 and pos and not e['n'].startswith('?'):  # a named element far from its drawing label: list it, don't guess
            e['df'] = round(dd); act = 'far from drawing, left'; info = f'{dd:.1f} m away'
        elif len(hits) == 1 or (dd < 10 and sorted(map(dist, hits))[1] > 3 * dd):
            if pipe:
                seg, sd = ref_seg(h)
                if seg and sd < 1.0: e['l'] = [seg[0], seg[1]]; act = 'moved'
                else: act = 'name found, no drawn line to move to'
            else: e['p'] = [round(h['x'], 2), round(h['y'], 2)]; act = 'moved'
            if act == 'moved':
                for k in ('ax', 'm'): e.pop(k, None)
                e['dx'] = 1
            info = (f'{dd:.1f} m away' if pos else 'had no position') + ('' if len(hits) == 1 else f', nearest of {len(hits)} with this name')
        else: act = 'same name in several places, left'; info = f'nearest {dd:.1f} m'
    elif pos:
        cand = [d for d in D if d['net'] == f and d['type'] == typ]
        if cand:
            h = min(cand, key=dist); dd = dist(h)
            if dd <= 1.0:
                if placeholder(e['n']):
                    e.setdefault('n0', e['n'])
                    twin = re.match(r'^(P\d{2}) GRP', e['n'])
                    e['n'] = h['name'] + (f' ({twin.group(1)})' if twin else '')
                    e['dx'] = 1; act = 'renamed'
                else: e['dn'] = h['name']; act = 'differs'
                info = f'drawing: {h["name"]}'
            else: act = 'not on drawing'; info = f'nearest {typ.lower()} {h["name"]} {dd:.1f} m'
        else: act = 'not on drawing'
    else: act = 'no position, name not on drawing'
    cnt[act] += 1
    rows.append([e['k'], e['net'], typ, e.get('n0', e['n']), e['n'] if e.get('n0') else '', act, info])

# labels for the map
lab = {'c': [], 'p': []}
for d in D:
    if d['type'] == 'Chamber': lab['c'].append([round(d['x'], 2), round(d['y'], 2), d['name'], LNET[d['net']]])
    else:
        seg, sd = ref_seg(d)
        ang = math.degrees(math.atan2(seg[1][1] - seg[0][1], seg[1][0] - seg[0][0])) if seg and sd < 1.5 else 0
        if ang > 90: ang -= 180
        if ang <= -90: ang += 180
        lab['p'].append([round(d['x'], 2), round(d['y'], 2), round(ang, 1), d['name'], LNET[d['net']]])
json.dump(lab, open(os.path.join(ROOT, 'dxf-names.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
json.dump(N, open(NETF, 'w'), separators=(',', ':'), ensure_ascii=False)
with open(os.path.join(os.path.dirname(__file__), 'dxf-names-check.csv'), 'w', newline='') as fh:
    w = csv.writer(fh); w.writerow(['Element key', 'Network', 'Type', 'Name in app (tracking sheet)', 'New name', 'Result', 'Detail']); w.writerows(rows)
print(dict(cnt), 'labels', len(lab['c']), 'chambers', len(lab['p']), 'pipes')
