"""Add the WBS path and the P6 remaining duration from a P6 .xer to an app activities.json.

Usage: python3 tools/xer_wbs.py mrj|yanbu "<update .xer>"
Adds to every activity found in the XER:
- wbsPath (top level): {WBS code (activity field wc): WBS path}, the WBS names from below the project node
  down to the activity's WBS, joined with " › " (kept once per WBS so the file stays small).
- rd: P6 remaining duration in days (remain_drtn_hr_cnt / hours per day of the activity's calendar).
  The P6 export uses it for activities with no remaining duration entered on site, so P6 keeps its value.
Run again after every new update XER (after the tool that rebuilds activities.json).
"""
import json, os, sys

proj, src = sys.argv[1], sys.argv[2]
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', *([] if proj == 'mrj' else [proj]))


def load(p):
    T, cur = {}, None
    for line in open(p, encoding='utf-8', errors='replace'):
        f = line.rstrip('\r\n').split('\t')
        if f[0] == '%T': cur = f[1]; T[cur] = {'f': None, 'r': []}
        elif f[0] == '%F': T[cur]['f'] = f[1:]
        elif f[0] == '%R': T[cur]['r'].append(dict(zip(T[cur]['f'], f[1:])))
    return T


T = load(src)
W = {w['wbs_id']: w for w in T['PROJWBS']['r']}
cal = {c['clndr_id']: float(c.get('day_hr_cnt') or 8) or 8 for c in T.get('CALENDAR', {'r': []})['r']}


def path(wid):
    out = []
    while wid in W and W[wid].get('proj_node_flag') != 'Y':
        out.append(' '.join(W[wid]['wbs_name'].split())); wid = W[wid]['parent_wbs_id']
    return ' › '.join(reversed(out))


X = {}
for r in T['TASK']['r']:
    hrs = float(r.get('remain_drtn_hr_cnt') or 0)
    X[r['task_code']] = (r['wbs_id'], round(hrs / cal.get(r['clndr_id'], 8), 1))

fp = os.path.join(ROOT, 'activities.json')
D = json.load(open(fp))
hit, WP = 0, {}
for a in D['activities']:
    x = X.get(a['id'])
    if not x: continue
    hit += 1; a['rd'] = x[1]
    if a.get('wc'): WP[a['wc']] = path(x[0])
D['wbsPath'] = WP
json.dump(D, open(fp, 'w'), separators=(',', ':'), ensure_ascii=False)
print(proj, 'WBS path for', hit, 'of', len(D['activities']), 'activities')
