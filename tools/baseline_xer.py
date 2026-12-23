"""Read the planned data straight from a P6 baseline .xer into app/data/dashboard.json.

Usage: python3 tools/baseline_xer.py "<baseline .xer>" [--fallback "<older baseline .xer>"] [--update "<update .xer>"]

Keeps the lookahead part of dashboard.json (tools/dashboard_data.py) and replaces:
- values: {activity id: [value SAR, baseline start, baseline finish]} for every activity of the app that
  is in the baseline. Value = budgeted cost of the unit-price resource (MRJ.UNIT PRICE-1), 0 if none.
- mp: {activity id: average required manpower per day} = baseline hours of all labour resources
  / planned duration in hours (one person working the activity's calendar day), rounded UP.
- baseline: name and file of the baseline, and how many activities came from the fallback.
--fallback: activities of the app that are not in the new baseline (for example re-coded in it) take their
  dates, value and manpower from this older baseline until the app's activity list has the new codes.
--update: activities of the app that are in no baseline take the same dates as in this update XER (current start / finish,
  actual when done), with the update's manpower (Aly, 23-Dec-2026). The value of every activity is the update's: P6 shares
  the same contract total (275.26M SAR) over the new activities, so mixing it with the baseline's shares would count work twice.
"""
import json, math, os, sys, collections

ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
args = [a for a in sys.argv[1:]]
fallback = update = None
if '--update' in args:
    i = args.index('--update'); update = args[i + 1]; del args[i:i + 2]
if '--fallback' in args:
    i = args.index('--fallback'); fallback = args[i + 1]; del args[i:i + 2]
src = args[0]


def load(p):
    T, cur = {}, None
    for line in open(p, encoding='cp1252', errors='replace'):
        f = line.rstrip('\r\n').split('\t')
        if f[0] == '%T': cur = f[1]; T[cur] = {'f': None, 'r': []}
        elif f[0] == '%F': T[cur]['f'] = f[1:]
        elif f[0] == '%R': T[cur]['r'].append(dict(zip(T[cur]['f'], f[1:])))
    return T


def read(p):
    T = load(p)
    rs = {r['rsrc_id']: r for r in T['RSRC']['r']}
    by_tid, A = {}, {}
    for r in T['TASK']['r']:
        a = {'s': (r['target_start_date'] or r['early_start_date'])[:10], 'f': (r['target_end_date'] or r['early_end_date'])[:10],
             'd': float(r['target_drtn_hr_cnt'] or 0), 'v': 0.0, 'lab': 0.0}
        A[r['task_code']] = by_tid[r['task_id']] = a
    for r in T['TASKRSRC']['r']:
        a = by_tid.get(r['task_id']); res = rs.get(r['rsrc_id'])
        if not a or not res: continue
        if res['rsrc_type'] == 'RT_Labor': a['lab'] += float(r['target_qty'] or 0)
        elif 'UNIT PRICE' in res['rsrc_short_name'].upper(): a['v'] += float(r['target_cost'] or 0)
    return T['PROJECT']['r'][0]['proj_short_name'], A


acts = json.load(open(os.path.join(ROOT, 'activities.json')))['activities']
name, A = read(src)
fname, F = read(fallback) if fallback else (None, {})
uname, U = read(update) if update else (None, {})
values, mp, used_fb, used_up = {}, {}, 0, 0
for x in acts:
    a = A.get(x['id'])
    if not a and x['id'] in F: a = F[x['id']]; used_fb += 1
    if not a and x['id'] in U:  # not in the baseline: planned = the update's dates
        a = {**U[x['id']], 's': x['ps'], 'f': x['pf']}; used_up += 1
    if not a: continue
    values[x['id']] = [round((U.get(x['id']) or a)['v'], 2), a['s'], a['f']]
    if a['lab'] > 0 and a['d'] > 0:
        mp[x['id']] = math.ceil(a['lab'] / a['d'] - 1e-9)

path = os.path.join(ROOT, 'dashboard.json')
D = json.load(open(path))
D['values'] = values
D['mp'] = mp
D['baseline'] = {**D.get('baseline', {}), 'baseline_name': name, 'baseline_file': os.path.basename(src),
                 'fallback_name': fname, 'fallback_count': used_fb, 'update_count': used_up}
if update:
    D['baseline'].update(update_name=uname, update_file=os.path.basename(update), data_date=json.load(open(os.path.join(ROOT, 'activities.json')))['dataDate'])
json.dump(D, open(path, 'w'), separators=(',', ':'))
print(name, 'activities', len(values), 'of', len(acts), '| from fallback', used_fb, '| dates from the update', used_up, '| with value', sum(1 for v in values.values() if v[0]),
      round(sum(v[0] for v in values.values())), 'SAR | manpower', len(mp), collections.Counter(min(v, 10) for v in mp.values()))
