"""Link outlines of the Mourjan map that lost (or never had) their tracked item, so that a tap opens that item.

Usage: python3 tools/link_shapes.py        Run after tools/layout_v45.py. Can be run again.

1. Valve chambers: the v45 package puts all six chambers of a GT on one spot (Valve Chamber 04). Each one goes to the outline
   with its own number. 13 / 14 / 15 are drawn at GT-13 only: GT-12 and GT-11 get the same place one / two units to the west,
   marked approximate. Valve Chamber 04 is not in the tracking sheet: its outline is marked "solo" (it opens its group and
   not the manhole next to it).
2. Pipe P-268 (Valve Chamber 03 -> sump) was a dot on the chamber: it takes its route from the drawing.
3. A second outline of an item that is already drawn (MH-08 / MH-8, drain points drawn twice) opens that item too.
"""
import json, math, os, re

ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
rd = lambda n: json.load(open(os.path.join(ROOT, n), encoding='utf-8'))
L, N = rd('layout.json'), rd('network.json')
E = {e['k']: e for e in N['elements']}
UNIT = {'GT-13': ('3', 0), 'GT-12': ('4', -55), 'GT-11': ('5', -110)}  # number after the dot, metres from GT-13
named = lambda ar, n: next(b for b in L['buildings'] if b['area'] == ar and b['name'] == n)


def centre(s):
    xs, ys = [p[0] for p in s['pts']], [p[1] for p in s['pts']]
    return [round((min(xs) + max(xs)) / 2, 2), round((min(ys) + max(ys)) / 2, 2)]


drawn13 = {s['label']: centre(s) for s in named('GT-13', 'Valve chambers')['shapes']}
for ar, (u, dx) in UNIT.items():
    shapes = {re.search(r'\d+', s['label']).group(): s for s in named(ar, 'Valve chambers')['shapes']}
    for no in ('01', '02', '03', '13', '14', '15'):
        e = E[f'{ar}-OILY-ValveChambers-VC-{no}.{u}']
        for f in ('l', 'ls', 'ps', 'ax'): e.pop(f, None)
        if no in shapes:
            shapes[no]['el'] = e['k']; e['p'] = centre(shapes[no])
        else:
            x, y = drawn13[f'Valve Chamber {no}']; e['p'] = [round(x + dx, 2), y]; e['ax'] = 1
    for no, s in shapes.items():
        if 'el' not in s: s['solo'] = 1; print('not in the tracking sheet:', s['label'])
    pipe = [p for s in named(ar, 'Oily network - Group 6')['shapes'] if s['label'] == 'Oily pipe (drawing)' and abs(centre(s)[1] - 10080.26) < .2 for p in s['pts']]
    e = E[f'{ar}-OILY-P06-P-268.{u}']; e.pop('p', None)
    e['l'] = [[max(p[0] for p in pipe), 10080.26], [min(p[0] for p in pipe), 10080.26]]

norm = lambda s: re.sub(r'\b0+(?=\d)', '', re.sub(r'^Drain point ', '', s or '')).upper()
for b in L['buildings']:
    own = [(s, centre(s)) for s in b['shapes'] if s.get('el')]
    for s in b['shapes']:
        if s.get('el') or s.get('ids') or not s.get('label'): continue
        c = centre(s)
        x = next((o for o, oc in own if norm(E[o['el']]['n']) == norm(s['label']) and math.dist(c, oc) < 1), None)
        if x: s['el'] = x['el']; print('second outline:', b['area'], b['name'], s['label'], '->', x['el'])

json.dump(L, open(os.path.join(ROOT, 'layout.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
json.dump(N, open(os.path.join(ROOT, 'network.json'), 'w'), separators=(',', ':'))
