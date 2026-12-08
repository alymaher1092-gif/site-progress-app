"""Yanbu Substation: build the app data from the P6 update and baseline .xer files.

Usage: python3 tools/yanbu_xer.py "<update .xer>" "<baseline .xer>" [YYYY-MM] [--lookahead "<target .xlsm>"] [--qs "<Master Sheet QS .xlsx>"]

Writes app/data/yanbu/activities.json, dashboard.json, network.json (empty) and tracking.json (empty).
- Activities: every construction task (WBS "Construction"). Area = WBS level 2, Building = the structure's
  WBS node (level 3, or level 4 under grouping nodes), Trade = activity code "CC5 - Sub.Trade",
  work group = "CC5 - Division". Quantity = the activity's material resource (planned qty and unit).
- Value of work = budgeted cost of resource "HE-P" (the project's unit-price resource), from the baseline.
- Manpower = baseline labour hours / planned duration hours, rounded up (same rule as Mourjan).
- Lookahead from the monthly target workbook (--lookahead, first sheet: P6 layout with Activity ID, Start,
  Finish, Schedule % Complete, Performance % Complete). Aly (8-Dec): Schedule % Complete is the target % at
  month end; start-of-month % = Performance %. Value = HE-P baseline value.
- Quantities (--qs, tab "Master sheet QS"): Aly (8-Dec) wants the QS quantities (more accurate) with progress
  from P6. Each BOQ line x QS building is linked to the P6 activities of the matching building and trade
  (QS_BLD / item rules below); the app works out done / planned quantity from their progress.
- Without --lookahead: every activity the current schedule plans in the month.
  Start-of-month % = P6 % at the data date; target % = 100 if it is planned to finish in the month,
  else the share of its remaining duration planned by month end.
"""
import json, math, os, sys, collections, datetime as dt

OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', 'yanbu')


def load(p):
    T, cur = {}, None
    for line in open(p, encoding='utf-8', errors='replace'):
        f = line.rstrip('\r\n').split('\t')
        if f[0] == '%T': cur = f[1]; T[cur] = {'f': None, 'r': []}
        elif f[0] == '%F': T[cur]['f'] = f[1:]
        elif f[0] == '%R': T[cur]['r'].append(dict(zip(T[cur]['f'], f[1:])))
    return T


AREA = {'Auxiliary Buildings and Ancillaries': 'Auxiliary Buildings', 'Cable Trenches': 'Cable Trenches',
        'Common Area': 'Common Area', 'Infrastructure Works': 'Infrastructure', 'Sleepers for piping & Cables': 'Sleepers',
        'Synchronous Condenser Area': 'Synchronous Condenser', 'Rest of Concrete Works': 'Common Area'}
# WBS level-3 nodes that group several structures: the building is the level-4 node below them.
GROUP = {'Fire Fighting System Foundations', 'Service/Potable Water System Foundations', 'Fin Fan Coolers Structure',
         'Generator Circuit Breaker (GCB) Foundation', 'Isolated Phase Busduct (IBP) Foundation', 'Cable Trenches',
         'Under Ground Piping', 'Guard Room including Finishing Works and Fence', 'Security Building including Finishing Works'}
RENAME = {
    'Guard Room including Finishing Works and Fence': 'Guard Room',
    'Synchronous Condenser Building Excavation & Foundation': 'Synchronous Condenser Building',
    'Synchronous Condenser Building Foundation - Slap on grade including Finishing Works': 'Synchronous Condenser Building',
    'Fire Fighting Pump Room -  including Finishing Works': 'Fire Fighting Pump Room',
    'Current Limiting Reactor (CLR) Foundation including Finishing': 'Current Limiting Reactor (CLR) Foundation',
    'Current Limiting Reactor (CLR) Foundation Works Unit 10': 'Current Limiting Reactor (CLR) Foundation',
    'Emergency Desil Generator Foundation': 'Emergency Diesel Generator (EDG)',
    'Isolated Phase Busduct (IBP)) - Unit 11': 'Isolated Phase Busduct (IBP) - Unit 11',
    'Service / Potable Water Pumps - Foundation (RFE)': 'Service / Potable Water Pumps',
    'Service Water / PotableTank - Foundation (RFE)': 'Service / Potable Water Tank',
    'Fire Fighting Water Storage Tank - Foundation (RFE)': 'Fire Fighting Water Tank',
    'Fin Fan Coolers Foundation (RFE) - Unit 11': 'Fin Fan Coolers - Unit 11',
    'Fin Fan Coolers Foundation (RFE) - Unit 12': 'Fin Fan Coolers - Unit 12',
    'GCB - Foundation (RFE) - Unit 11': 'GCB Foundation - Unit 11', 'GCB - Foundation (RFE) - Unit 12': 'GCB Foundation - Unit 12',
    'Sleepers for piping & Cables (Synchronous Area)': 'Sleepers (Synchronous Area)',
    'Sleepers for piping & Cables': 'Sleepers',
    'Cable Trenches - Around Air Compressed & Fire Pump Room': 'Cable Trenches - Compressed Air & Fire Pump Room',
    'Cable Trenches - Cable Duct Works / HV cable trench': 'Cable Trenches - HV Cable Duct',
    'Generator Step-up Transformer (GSUT)': 'Generator Step-up Transformer (GSUT)',
}
UNIT = {'tons': 'Ton', 'm': 'm', 'SQM': 'm2', 'CMT': 'm3', 'Other': 'No.'}
day = lambda s: s[:10] if s else None


def parse(p):
    T = load(p)
    wbs = {w['wbs_id']: w for w in T['PROJWBS']['r']}
    def path(i):
        out = []
        while i in wbs and wbs[i]['proj_node_flag'] != 'Y':
            out.append(wbs[i]); i = wbs[i]['parent_wbs_id']
        return out[::-1]
    ty = {t['actv_code_type_id']: t['actv_code_type'] for t in T['ACTVTYPE']['r']}
    code = {c['actv_code_id']: (ty[c['actv_code_type_id']], c['actv_code_name']) for c in T['ACTVCODE']['r']}
    tc = collections.defaultdict(dict)
    for a in T['TASKACTV']['r']:
        t, n = code[a['actv_code_id']]; tc[a['task_id']][t] = n
    units = {u['unit_id']: UNIT.get(u['unit_abbrev'], u['unit_abbrev']) for u in T['UMEASURE']['r']}
    rs = {r['rsrc_id']: r for r in T['RSRC']['r']}
    res = collections.defaultdict(lambda: {'v': 0.0, 'lab': 0.0, 'q': []})
    for r in T['TASKRSRC']['r']:
        x, rr = res[r['task_id']], rs.get(r['rsrc_id'])
        if not rr: continue
        if rr['rsrc_short_name'] == 'HE-P': x['v'] += float(r['target_cost'] or 0)
        elif rr['rsrc_type'] == 'RT_Labor': x['lab'] += float(r['target_qty'] or 0)
        elif rr['rsrc_type'] == 'RT_Mat' and float(r['target_qty'] or 0) > 0:
            x['q'].append((float(r['target_qty']), units.get(rr.get('unit_id'), '')))
    return T, path, tc, res


# QS building -> P6 buildings (activities.json "b")
QS_BLD = {
    'Access Road (900m)': ['Main Roads'], 'Roads': ['Main Roads'], 'Air compressor sunshade': ['Compressed Air Building'],
    'Car Park': ['Parking Shed'], 'Chemical Holding Pit': ['Oily and Chemical Pit Pump'], 'Oil Holding Pit': ['Oily and Chemical Pit Pump'],
    'CIRCUIT BREAKER': ['GCB Foundation - Unit 11', 'GCB Foundation - Unit 12'],
    'CURRENT LIMITING REACTOR': ['Current Limiting Reactor (CLR) Foundation'], 'DIESEL GENERATOR': ['Emergency Diesel Generator (EDG)'],
    'ELECTRICAL BUILDING': ['Main Electrical Building'], 'FIN FAN COOLERS': ['Fin Fan Coolers - Unit 11', 'Fin Fan Coolers - Unit 12'],
    'Fire Fighting Pump Room': ['Fire Fighting Pump Room'], 'Fire Fighting Tank': ['Fire Fighting Water Tank'], 'Gate House': ['Guard Room'],
    'x-ray building': ['Security Building'], 'GSUT': ['Generator Step-up Transformer (GSUT)'],
    'HV Cables Direct buired & Ducts': ['Cable Trenches - HV Cable Duct'],
    'IPB Supports': ['Isolated Phase Busduct (IBP) - Unit 11', 'Isolated Phase Busduct (IBP) - Unit 12'],
    'Isolated Phase Bus': ['Isolated Phase Busduct (IBP) - Unit 11', 'Isolated Phase Busduct (IBP) - Unit 12'],
    'Miscellaneous': ['Other concrete works'], 'Pipe Way': ['Sleepers', 'Sleepers (Synchronous Area)'],
    'POTABLE WATER PUMPS': ['Service / Potable Water Pumps'], 'SERVICE WATER PUMPS': ['Service / Potable Water Pumps'],
    'SERVICE POTABLE WATER TANK': ['Service / Potable Water Tank'], 'Septic Tank': ['Septic Tank'], 'Service Transformer': ['LV Transformer Foundation'],
    'Synchronous Condenser Building': ['Synchronous Condenser Building'],
    'SYNCON UNIT': ['Synchronous Condenser Foundation - Unit 11', 'Synchronous Condenser Foundation - Unit 12'],
    'Trenches & Ducts': ['Cable Trenches - Compressed Air & Fire Pump Room', 'SC Area - Trenches Works For the Remaining Area',
                         'SC Area - Trenches Works Under GCB Area', 'SC Area - Duct Banks and Manholes'],
    'Networks': ['Chemical Networks', 'Oily Networks', 'Sewage Networks', 'Storm Networks', 'Irrigation Networks', 'Potable water Networks', 'Service Networks'],
}
QS_UNIT = {'CBM': 'm3', 'SQM': 'm2', 'MTR': 'm', 'TON': 'Ton', 'ECH': 'No.'}


def qs_line(item, desc, unit):
    """(dashboard line name, test on a P6 activity) for one BOQ line."""
    d = (desc or '').lower(); t = lambda *ts: (lambda a: a['t'] in ts)
    if item == 'Concrete':
        if unit == 'CBM': return ('Concrete', t('Pc -Pouring') if 'plain' in d else t('RC -Pouring'))
        if 'screed' in d: return ('Screed', t('Screed'))
        if 'lightweight' in d: return ('Lightweight concrete', lambda a: 'light' in a['n'].lower() or a['w'] == 'lightweight concrete')
        return ('Waterstops & joints', t('RC -Pouring'))
    if item in ('Excavation', 'Disp'): return ('Excavation' if item == 'Excavation' else 'Disposal', t('Excavation'))
    if item and item.endswith('Network'): return (item, lambda a: a['b'].lower().startswith(item.split()[0].lower()))
    R = {'RFT.': ('Reinforcement', t('RFT')), 'Embedded': ('Embedded items', t('Empded')), 'Misc. Embedded': ('Embedded items', t('Empded')),
         'Backfilling': ('Backfilling', t('Back Filling', 'compaction')), 'Insulation': ('Insulation', t('Insulation')),
         'Roof System': ('Roof system', t('Insulation')), 'Epoxy': ('Epoxy', t('EPOXY PAINT')), 'Int.Plaster': ('Plaster', t('Plaster')),
         'EXt.Plaster': ('Plaster', t('Plaster')), 'BLockWorks': ('Blockworks', t('Masonary')),
         'Flooring': ('Flooring', t('Ceramic', 'Cement Tiles', 'Granite', 'Finishing')), 'Wall Finishing': ('Wall finishing', t('Ceramic', 'Paint')),
         'Raised Floor': ('Raised floor', t('RAISED FLOOR')), 'False Ceiling': ('False ceiling', t('gypsum board panels')),
         'Doors': ('Doors', t('Openings')), 'Windows': ('Windows', t('Openings')), 'Misc. Metal': ('Misc. metal', t('Metals')),
         'Conduit': ('Conduits & earthing', t('MEP', 'Electrical', 'Empded')), 'Plumbing': ('Plumbing', t('MEP')),
         'Roads': ('Roads', lambda a: True), 'Fence': ('Fence', lambda a: True)}
    return R.get(item, (item or 'Other', lambda a: True))


def read_qs(xlsx, acts):
    import openpyxl
    ws = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)['Master sheet QS']
    R = list(ws.iter_rows(values_only=True))
    hdr = next(i for i, r in enumerate(R) if r[1] == 'Item Code')
    H = R[hdr]
    cols = {j: str(H[j]).strip() for j in range(6, len(H)) if H[j] and str(H[j]).strip() in QS_BLD}
    item_col = next(j for j, v in enumerate(H) if v and str(v).strip() == 'Items') if 'Items' in [str(v).strip() for v in H if v] else 52
    byb = collections.defaultdict(list)
    for a in acts: byb[a['b']].append(a)
    sets, key_of, rows, skipped = [], {}, collections.defaultdict(lambda: [0.0, 0.0]), collections.Counter()
    for r in R[hdr + 1:]:
        if not r[2] or not isinstance(r[5], (int, float)): continue
        unit = QS_UNIT.get(str(r[3]).strip().upper())
        if not unit or unit == 'No.': continue
        name, test = qs_line(r[item_col], r[2], str(r[3]).strip().upper())
        for j, bld in cols.items():
            q = r[j]
            if not isinstance(q, (int, float)) or q <= 0: continue
            pool = [a for b in QS_BLD[bld] for a in byb.get(b, [])]
            if not pool: skipped[bld] += q * r[5]; continue
            ids = sorted(a['id'] for a in pool if test(a)) or sorted(a['id'] for a in pool)
            k = tuple(ids)
            if k not in key_of: key_of[k] = len(sets); sets.append(list(k))
            x = rows[(name, unit, key_of[k])]; x[0] += q; x[1] += q * r[5]
    out = [[n, u, round(q, 3), round(v, 2), k] for (n, u, k), (q, v) in rows.items()]
    print('QS lines', len(out), 'id sets', len(sets), 'BOQ amount', round(sum(x[3] for x in out)), 'not in P6 (SAR)', {k: round(v) for k, v in skipped.items()})
    return {'source': os.path.basename(xlsx), 'rows': out, 'sets': sets}


def target_rows(xlsx):
    import openpyxl
    ws = openpyxl.load_workbook(xlsx, read_only=True, data_only=True).worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    H = {str(v).strip(): j for j, v in enumerate(rows[0]) if v}
    def d(v):
        if isinstance(v, dt.datetime): return v.date()
        if isinstance(v, str):
            try: return dt.datetime.strptime(v.replace(' A', '').replace('*', '').strip(), '%d-%b-%y').date()
            except ValueError: return None
    out = {}
    for r in rows[1:]:
        aid = str(r[H['Activity ID']] or '').strip()
        if not aid.startswith('YA.'): continue
        out[aid] = (d(r[H['Start']]), d(r[H['Finish']]), float(r[H['Performance % Complete']] or 0) * 100,
                    float(r[H['Schedule % Complete']] or 0) * 100)
    return out


def main():
    args = sys.argv[1:]
    la_file = qs_file = None
    if '--qs' in args:
        i = args.index('--qs'); qs_file = args[i + 1]; del args[i:i + 2]
    if '--lookahead' in args:
        i = args.index('--lookahead'); la_file = args[i + 1]; del args[i:i + 2]
    sys.argv = [sys.argv[0]] + args
    upd, base = sys.argv[1], sys.argv[2]
    T, path, tc, res = parse(upd)
    proj = T['PROJECT']['r'][0]
    data_date = day(proj['last_recalc_date'])
    acts = []
    for t in T['TASK']['r']:
        p = path(t['wbs_id'])
        if not p or p[0]['wbs_name'] != 'Construction' or t['task_type'] != 'TT_Task': continue
        names = [w['wbs_name'] for w in p]
        area = AREA.get(names[1] if len(names) > 1 else '', 'General')
        if len(names) > 3 and names[2] in GROUP: b = names[3]
        elif len(names) > 2: b = names[2]
        else: b = (tc[t['task_id']].get('CC5 - Building') or 'General')
        if names[1:3] == ['Synchronous Condenser Area', 'Synchronous Condenser Building'] and len(names) > 3: b = names[3]
        if names[1:3] == ['Infrastructure Works', 'Under Ground Piping'] and len(names) > 3: b = names[3]
        if names[1:3] == ['Synchronous Condenser Area', 'Cable Trenches'] and len(names) > 3: b = 'SC Area - ' + names[3]
        if names[1] == 'Sleepers for piping & Cables': b = 'Sleepers'
        b = RENAME.get(b, b)
        if b in ('OTHER', 'Rest of Concrete Works'): b = 'Other concrete works'
        if b == 'Main Electrical Building' and area == 'Auxiliary Buildings': area = 'Common Area'
        r = res[t['task_id']]
        q, u = (max(r['q']) if r['q'] else (None, None))
        st = {'TK_NotStart': 'N', 'TK_Active': 'A', 'TK_Complete': 'C'}[t['status_code']]
        pct = 100.0 if st == 'C' else float(t['phys_complete_pct'] or 0) if t['complete_pct_type'] == 'CP_Phys' else (
            0.0 if st == 'N' else max(0.0, min(99.0, round(100 * (1 - float(t['remain_drtn_hr_cnt'] or 0) / max(1.0, float(t['target_drtn_hr_cnt'] or 1))), 1))))
        acts.append({'id': t['task_code'], 'n': t['task_name'].strip(), 'a': area, 'b': b,
                     't': tc[t['task_id']].get('CC5 - Sub.Trade') or tc[t['task_id']].get('CC5 - Division') or 'Other',
                     'w': tc[t['task_id']].get('CC5 - Division') or '', 'e': tc[t['task_id']].get('CC5 - Element') or '', 's': st, 'p': pct,
                     'ps': day(t['act_start_date'] or t['early_start_date'] or t['target_start_date']),
                     'pf': day(t['act_end_date'] or t['early_end_date'] or t['target_end_date']),
                     'as': day(t['act_start_date']), 'af': day(t['act_end_date']),
                     'q': round(q, 3) if q else None, 'u': u, 'wc': '.'.join(w['wbs_short_name'] for w in p),
                     '_rem': float(t['remain_drtn_hr_cnt'] or 0), '_es': day(t['early_start_date'] or t['target_start_date']),
                     '_ef': day(t['early_end_date'] or t['target_end_date'])})
    acts.sort(key=lambda a: (a['a'], a['b'], a['ps'] or '', a['id']))

    # baseline
    B, bpath, btc, bres = parse(base)
    bl = {}
    for t in B['TASK']['r']:
        r = bres[t['task_id']]
        bl[t['task_code']] = (r['v'], day(t['target_start_date'] or t['early_start_date']), day(t['target_end_date'] or t['early_end_date']),
                              float(t['target_drtn_hr_cnt'] or 0), r['lab'])
    values, mp = {}, {}
    for a in acts:
        x = bl.get(a['id'])
        if not x: continue
        values[a['id']] = [round(x[0], 2), x[1], x[2]]
        if x[4] > 0 and x[3] > 0: mp[a['id']] = math.ceil(x[4] / x[3] - 1e-9)

    # lookahead from the current schedule
    month = sys.argv[3] if len(sys.argv) > 3 else data_date[:7]
    m0 = dt.date.fromisoformat(month + '-01')
    m1 = (m0.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)
    rows = []
    TG = target_rows(la_file) if la_file else None
    for a in (acts if TG else []):
        if a['id'] not in TG: continue
        s0, f0, p0, tgt = TG[a['id']]
        v = values.get(a['id'], [0])[0]
        if not s0 or not f0 or tgt <= p0: continue
        tgt = round(tgt, 1)
        rows.append([a['id'], v, round(p0, 1), tgt, max(s0, m0).isoformat(), min(f0, m1).isoformat(), a['a'], a['b'], a['t']])
    for a in ([] if TG else acts):
        v = values.get(a['id'], [0])[0]
        if a['s'] == 'C' or not v or not a['_es'] or not a['_ef']: continue
        es = max(dt.date.fromisoformat(a['_es']), dt.date.fromisoformat(data_date))
        ef = dt.date.fromisoformat(a['_ef'])
        if es > m1 or ef < m0: continue
        if ef <= m1: tgt = 100.0
        else:
            share = max(0.0, ((m1 - es).days + 1) / max(1, (ef - es).days + 1))
            tgt = round(a['p'] + (100 - a['p']) * share, 1)
        if tgt <= a['p']: continue
        rows.append([a['id'], v, a['p'], tgt, max(es, m0).isoformat(), min(ef, m1).isoformat(), a['a'], a['b'], a['t']])
    for a in acts:
        for k in ('_rem', '_es', '_ef'): a.pop(k)

    os.makedirs(OUT, exist_ok=True)
    json.dump({'dataDate': data_date, 'project': proj['proj_short_name'], 'activities': acts},
              open(os.path.join(OUT, 'activities.json'), 'w'), separators=(',', ':'))
    json.dump({'baseline': {'data_date': data_date, 'update_name': proj['proj_short_name'], 'update_file': os.path.basename(upd),
                            'baseline_name': B['PROJECT']['r'][0]['proj_short_name'], 'baseline_file': os.path.basename(base)},
               'values': values, 'mp': mp,
               'lookahead': {'name': m0.strftime('%b') + (' - Target' if TG else ' - Schedule lookahead'), 'month': month, 'target_date': m1.isoformat(),
                             'source': (f'the {os.path.basename(la_file)} sheet (target = Schedule % Complete at month end, from Performance %)'
                                        if TG else 'the P6 update of ' + data_date + ' (activities planned this month)'),
                             'eng_label': 'By building', 'rows': rows},
               # Quantities section: concrete trades merged into one line; Formwork / curing carry the
               # concrete volume again, so they are left out of m3.
               **({'boq': read_qs(qs_file, acts)} if qs_file else {}),
               'qty': {'concrete': ['Pc -Pouring', 'RC -Pouring'], 'drop': {'m3': ['Formwork', 'Curring', 'Civil', 'Other'], 'Ton': ['Formwork', 'Other'], 'm2': ['Other', 'RC -Pouring']},
                       'insulation': True}},
              open(os.path.join(OUT, 'dashboard.json'), 'w'), separators=(',', ':'))
    json.dump({'elements': []}, open(os.path.join(OUT, 'network.json'), 'w'))
    json.dump([], open(os.path.join(OUT, 'tracking.json'), 'w'))
    c = collections.Counter((a['a'], a['b']) for a in acts)
    for k, n in sorted(c.items()): print(n, k)
    print(len(acts), 'activities;', len(values), 'with baseline; value', round(sum(v[0] for v in values.values())),
          '; lookahead rows', len(rows), round(sum(r[1] * (r[3] - r[2]) / 100 for r in rows)))
    print(collections.Counter(a['t'] for a in acts).most_common(40))
    print(collections.Counter((a['t'], a['u']) for a in acts if a['u']).most_common(40))


main()
