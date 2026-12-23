"""Rebuild the Mourjan activity list (app/data/activities.json) from a P6 update .xer.

Usage: python3 tools/mrj_xer.py "<update .xer>" [--out FILE]
Then run, in this order: tools/tracker_mrj.py (elements), tools/layout_v45.py (map), tools/baseline_xer.py
(planned dates, value, manpower), tools/shop_drawings.py mrj, tools/cad_template.py, tools/tracking_template.py.

Takes the activities under the WBS branch "Construction works" that have the civil Area code, plus the lump activities of
the admin buildings without drawings yet ("... All Works (No IFC)"): they have no codes, so area = Admin, building = WBS. For each: status, % complete (duration %, as in P6), current start / finish, actual
dates, quantity from the material resources (QTY-...), WBS code and path, remaining duration in days.
Dewatering and approval activities that the app never listed stay out (SKIP), unless they are already in the app.
Prints the activities that were added / removed against the present list.
"""
import json, os, re, sys, collections

src = sys.argv[1]
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
FP = os.path.join(ROOT, 'activities.json')
OUT = sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv else FP
UNIT = {'CBM': 'm3', 'SQM': 'm2', 'MTR': 'm', 'TON': 'Ton', 'ECH': 'No.', 'DAY': 'Day', 'LS': 'Lump Sum'}

# building names the app (and the shop drawing links) already use for the admin lump activities
LUMP = {'A2750': 'Roads', 'A2760': 'Structures For Rain Water', 'A2790': 'Water Supply And Disposal', 'A3020': 'Central electrical building'}
SKIP = lambda t, c: (c.get('Trade') == 'Dewatering' and re.search(r'\.(113|237)$', t['task_code'])) or 'ARC.Sub' in t['task_code'] or t['task_code'].endswith(('.APP', '.QLC22'))


def load(p):
    T, cur = {}, None
    for line in open(p, encoding='cp1252', errors='replace'):
        f = line.rstrip('\r\n').split('\t')
        if f[0] == '%T': cur = f[1]; T[cur] = []; F = []
        elif f[0] == '%F': F = f[1:]
        elif f[0] == '%R': T[cur].append(dict(zip(F, f[1:] + [''] * (len(F) - len(f) + 1))))
    return T


T = load(src)
W = {w['wbs_id']: w for w in T['PROJWBS']}
cal = {c['clndr_id']: float(c.get('day_hr_cnt') or 8) or 8 for c in T['CALENDAR']}
types = {t['actv_code_type_id']: t['actv_code_type'].split('-')[-1].strip() for t in T['ACTVTYPE']}
cv = {c['actv_code_id']: (types.get(c['actv_code_type_id']), ' '.join(c['actv_code_name'].split())) for c in T['ACTVCODE']}
codes = collections.defaultdict(dict)
for r in T['TASKACTV']:
    if r['actv_code_id'] in cv:
        k, v = cv[r['actv_code_id']]; codes[r['task_id']][k] = v
rs = {r['rsrc_id']: r for r in T['RSRC']}
qty = {}
for r in T['TASKRSRC']:
    m = re.match(r'(?:MRJ\.)?QTY-(\w+)', (rs.get(r['rsrc_id']) or {}).get('rsrc_short_name', ''))
    if m and m.group(1) in UNIT and r['task_id'] not in qty:
        qty[r['task_id']] = (float(r['target_qty'] or 0), UNIT[m.group(1)])


def chain(w):
    out = []
    while w in W:
        out.append(W[w]); w = W[w]['parent_wbs_id']
    return out[::-1]


CH = {w: chain(w) for w in W}
day = lambda s: s[:10] or None
prev = {a['id'] for a in json.load(open(FP))['activities']}
acts, wp, left = [], {}, []
for t in T['TASK']:
    ch = CH[t['wbs_id']]; c = codes[t['task_id']]
    below = [w for w in ch if w['proj_node_flag'] != 'Y']
    if not below or not below[0]['wbs_name'].strip().lower().startswith('construction'): continue
    if not c.get('Area') and below[1:] and below[1]['wbs_name'].startswith('Admin'):
        c.update(Area='Admin', Building=LUMP.get(t['task_code'], ' '.join(ch[-1]['wbs_name'].split())), Trade='General')
    if not c.get('Area') or (t['task_code'] not in prev and SKIP(t, c)):
        left.append((t['task_code'], t['task_name'], c.get('Trade'))); continue
    hrs, rem = float(t['target_drtn_hr_cnt'] or 0), float(t['remain_drtn_hr_cnt'] or 0)
    st = {'TK_Complete': 'C', 'TK_Active': 'I'}.get(t['status_code'], 'N')
    p = 100.0 if st == 'C' else 0.0 if st == 'N' or not hrs else round(min(max(1 - rem / hrs, 0), 1) * 100, 1)
    q = qty.get(t['task_id'], (None, None)); wc = '.'.join(w['wbs_short_name'] for w in ch)
    acts.append({'id': t['task_code'], 'n': t['task_name'].strip(), 'a': c['Area'], 'b': c.get('Building', ''), 't': c.get('Trade', ''),
                 'w': ch[-1]['wbs_name'].strip(), 's': st, 'p': p,
                 'ps': day(t['act_start_date'] or t['early_start_date'] or t['target_start_date']),
                 'pf': day(t['act_end_date'] or t['early_end_date'] or t['target_end_date']),
                 'as': day(t['act_start_date']), 'af': day(t['act_end_date']),
                 'q': q[0], 'u': q[1], 'wc': wc, 'rd': round(rem / cal.get(t['clndr_id'], 8), 1)})
    wp[wc] = ' › '.join(' '.join(w['wbs_name'].split()) for w in below)

P = T['PROJECT'][0]
out = {'dataDate': P['last_recalc_date'][:10], 'activities': acts, 'project': P['proj_short_name'], 'wbsPath': wp}
json.dump(out, open(OUT, 'w'), separators=(',', ':'), ensure_ascii=False)
new = {a['id'] for a in acts}
print(P['proj_short_name'], 'data date', out['dataDate'], '| activities', len(acts), '| added', len(new - prev), 'removed', len(prev - new),
      '|', dict(collections.Counter(a['s'] for a in acts)), '| left out', left[:60])
