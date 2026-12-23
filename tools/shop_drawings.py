"""Shop drawing status per activity, from the engineering (E1) logs.

Usage:
  python3 tools/shop_drawings.py mrj   "<10-Al-mourjan - Engineering satus ....xlsx>" [YYYY-MM-DD]  (sheet "E1")
  python3 tools/shop_drawings.py yanbu "<... E1 Log - Yanbu.xlsx>" [YYYY-MM-DD]                (sheet "Engineering Log")

Writes app/data[/yanbu]/shopdrawings.json:
  { source, date, d: [[building in log, description, status, planned sub, submitted, reply, code]], a: {activity id: [drawing index, ...]} }
Status: A approved, B approved with comments, C revise & resubmit, D rejected, R submitted / under review, N not submitted.

Linking: each log building is mapped below (MAP) to the app building(s), optionally narrowed by a pattern on the
activity name and on the area (GT vs Steam turbine items). Within a building an activity gets the drawings for its
part of the work: columns / walls / pedestals -> column, wall, pedestal drawings; slabs -> slab, floor, roof drawings;
stairs -> stair drawings; other concrete and earthworks -> foundation drawings; finishes -> all of the building's drawings.
When the building has no drawing for that part, the activity gets all of the building's drawings.
Writes tools/shop-drawings-<project>.csv with how each log row was linked.
"""
import csv, json, os, re, sys, collections, datetime as dt
import openpyxl

PROJ, SRC = sys.argv[1], sys.argv[2]
DATE = sys.argv[3] if len(sys.argv) > 3 else None  # status date of the log (YYYY-MM-DD), else from the file
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', '' if PROJ == 'mrj' else PROJ)
acts = json.load(open(os.path.join(ROOT, 'activities.json')))['activities']

GT = r'^GT-1'; ST = r'^Steam'
# log building -> list of (app building, activity-name regex or None, area regex or None)
MAP = {'mrj': {
    'Gas turbine air intake': [('Air Intake', None, None)],
    'Power Control Center': [('PCC', None, None)],
    'Unit Auxiliary Transformer (GT)-UAT': [('UAT', None, GT)],
    'UNIT AUXILIARY TRANSFORMER (ST) - UAT': [('UAT', None, ST)],
    'Structure for GT GCB': [('GCB', None, GT)],
    'GENERATOR CIRCUIT BREAKER - ST-GCB': [('GCB', None, ST)],
    'Generator transformer (GT) -GSUT': [('GSUT', None, GT)],
    'GENERATOR TRANSFORMER (ST) -GSUT': [('GSUT', None, ST)],
    'GIS compartment support for GT GSUT': [('GIS', None, None)],
    'SFC/SEE packge packge': [('SFC -SEE Crossover', None, None)],
    'SFC Crossover Switch Cubicle (BAB40)': [('SFC -SEE Crossover', None, None)],
    'SFC Transformer': [('SFC Transformer', None, None)],
    'SEE transformer': [('SEE Transformer', None, None)],
    'Gt Exhaust Bypass Stack & Diverter Damper': [('Bypass Stack', None, None)],
    'Compressor Wash Skid': [('Compressor Wash Skid', None, None)],
    'Control Oil Skid': [('Control Oil Skid', None, None)],
    'Rotor Air Cooler': [('Rotor Air Cooler', None, None)],
    'Fire Protection Equipment': [('Fire Protection Equipment', None, None)],
    'Air Compressor Skid': [('Air Compressor Skid', None, None)],
    'GT Lube Oil Package': [('Lube Oil', None, None)],
    'GT Auxiliaries Piping Support and Platform': [('GT auxiliaries', None, None)],
    'Fuel oil Pump Skid': [('Fuel Oil Skids', None, None)],
    'GT IPB Supports': [('IPB', None, GT)],
    'Isolated Phase Busduct (IPB)': [('IPB', None, ST)],
    'Evaporative Cooler Tank': [('Evaporative', None, None)],
    'False startup Tank': [('False Start up', None, None)],
    'Fuel Transfer Bridge Structure': [('Pipe Bridge', None, None)],
    'Outdoor Auxiliary Transformer - for Unit Electrical': [('Out door transformer', r'Electrical Container', None)],
    'Outdoor Auxiliary Transformer - for CC-02&04': [('Out door transformer', r'Out door transformers', None)],
    'LV Aux. power transformer (for PCC)': [('LV.PCC', None, None)],
    'Structures for LV Auxillary Power Transformer': [('LV Auxiliary Transformer', None, None)],
    'Gas Turbine Unit Electrical Container': [('Unit Electrical Container', None, None)],
    'Intake Pump Station Electrical Container': [('CT-Unit electrical container', r'Intake Pump', None)],
    'Cooling Tower Electrical Building': [('CT-Unit electrical container', r'Unit Electrical Container', None)],
    'HRSG Electrical Container': [('HRSG Electrical Container', None, None)],
    'Neutral Earthing Resistor SKID': [('Neutral Earthing Resistor', None, None)],
    'NOx Water Injection Pumps': [('Nox', None, None)],
    'Heat Recovery Steam Generator (HRSG)': [('Heat Recovery Steam Generator', None, None)],
    'HRSG Auxiliares': [('HRSG AUXILIARY', None, None)],
    'Gt Fuel Gas Preheating & Metering': [('Gt Fuel Gas Preheating', None, None)],
    'Condensate Water Pumps': [('Condensate Water Pumps', None, None)],
    'FUEL GAS FILTER / SEPARATOR for turbine': [('FUEL GAS FILTER', None, None)],
    'Structure for Pipe bridge 10UHY': [('Pipe bridge UHY', None, ST)],
    'Extension Structure for Pipe bridge 10UHY': [('Pipe bridge UHY', None, ST)],
    'Structure for Pipe bridge 11UHY': [('Pipe bridge UHY', None, r'^HRSG-11')],
    'Structure for Pipe bridge 12UHY': [('Pipe bridge UHY', None, r'^HRSG-12')],
    'Structure for Pipe bridge 13UHY': [('Pipe bridge UHY', None, r'^HRSG-13')],
    'Structure for cable bridge 10UBY': [('Cable Rack Bridge', None, None)],
    'Structure For Common Pipe Bridge 10 Uey': [('Common trench', None, None)],
    'Fg Purge Compressor And Air Receiver Tank Foundations': [('Air Receiver Tank', None, None)],
    'Gt Condensate Tank': [('GT-Condensate Tank', None, None)],
    'Blowdown Tank': [('Below down tank', None, None)],
    'Piping sleepers for GT Area': [('Sleepers', None, None)],
    'PIPING TRENCH': [('L-Trench', None, None)],
    'ELECTRO CHLORINATION BUILDING': [('Electro Chlorination Building', None, None)],
    'STEAM TURBINE': [('Steam Turbine', None, None)],
    'HV Cable Trench': [('HV Cable Trench', None, None)],
    'HV Cable Sealing End Structure': [('HV Cable Trench', None, None)],
    '380 KV HV Duct Banks & Manholes': [('HV Cable Trench', r'Manhole|Duct', None)],
    'Structure for C.W Pumps': [('Structure for C.W Pumps', None, None)],
    'Common Electrical Building-02': [('Electrical Building Common', None, None)],
    'Fire Brigade Building': [('Fire Brigade Building', None, None)],
    'COOLING TOWER': [('Cooling Tower -Block10', None, None), ('Cooling Tower -Block 20', None, None)],
    'ADMIN BUILDING AND ANCILLARIES': [('Admin Building', None, None)],
    'CONSTRUCTION WORK (INCL. FINISHING WORK)-ADMIN BUILDING': [('Admin Building', None, None)],
    'CIVIL WORKS - STORM MAIN PUMP': [('Storm Main Pump', None, None)],
    'CIVIL WORKS - STRUCTURES FOR WATER SUPPLY AND DISPOSAL': [('Water Supply And Disposal', None, None)],
    'CIVIL WORKS - CONSTRUCTION WORK (INCL. FINISHING WORK)--GATE/SECURITY GUARD BUILDING': [('Gate/Security Guard Building', None, None)],
    'CIVIL WORKS - CONSTRUCTION WORK (INCL. FINISHING WORK)--X-RAY BUILDING': [('X-Ray Building', None, None)],
    'CIVIL WORKS - STRUCTURES FOR RAIN WATER': [('Structures For Rain Water', None, None)],
    'CIVIL WORKS -ROADS': [('Roads', None, None)],
    'BLOWDOWN PIPE LINE FROM COOLING TOWER TO OUTFALL': [],  # no blowdown line activities in the app list
    'GT Power Block Area': [],  # area-wide drawings (layouts / general), not one structure
    'CEMS Shelter': [], 'Chemical Pump': [], 'Industrial Oil Pump Station': [], 'Mv Busduct Supports': [('MV Busduct Supports', None, None)],
    'Gas Bottles Storage (Co2/Argon) & H2 generation plant': [], 'Storm 3way Catch basin': [],
}, 'yanbu': {
    'Air Compressors Area': [('Compressed Air Building', None, None)],
    'Current Limiting Reactor': [('Current Limiting Reactor (CLR) Foundation', None, None)],
    'Electrical Building': [('Main Electrical Building', None, None)],
    'Fire Fighting Pump Room': [('Fire Fighting Pump Room', None, None)],
    'Fire Fighting Tank': [('Fire Fighting Water Tank', None, None)],
    'Gate House': [('Guard Room', None, None)],
    'Hv - Duct Banks': [('Cable Trenches - HV Cable Duct', None, None)],
    'Trenches/Duct Banks': [('SC Area - Duct Banks and Manholes', None, None), ('SC Area - Trenches Works For the Remaining Area', None, None),
                            ('SC Area - Trenches Works Under GCB Area', None, None), ('Cable Trenches - Compressed Air & Fire Pump Room', None, None)],
    'Isolated Phase Bus': [('Isolated Phase Busduct (IBP) - Unit 11', None, None), ('Isolated Phase Busduct (IBP) - Unit 12', None, None)],
    'Oil Holding Pit': [('Oily and Chemical Pit Pump', None, None)],
    'Parking Shades': [('Parking Shed', None, None)],
    'SECURITY BUILDING': [('Security Building', None, None)],
    'STRUCTURE FOR AUX TRANSFORMER': [('LV Transformer Foundation', None, None)],
    'MV/LV Transformer': [('LV Transformer Foundation', None, None)],
    'STRUCTURE FOR FIN FAN COOLERS': [('Fin Fan Coolers - Unit 11', None, None), ('Fin Fan Coolers - Unit 12', None, None)],
    'STRUCTURE FOR Generator CIRCUIT BREAKER': [('GCB Foundation - Unit 11', None, None), ('GCB Foundation - Unit 12', None, None)],
    'Septic Tank': [('Septic Tank', None, None)],
    'Structure for Diesel Generator': [('Emergency Diesel Generator (EDG)', None, None)],
    'Structure for Diesel Generator Tank': [('Emergency Diesel Generator (EDG)', None, None)],
    'Synchronous Condesner Building': [('Synchronous Condenser Building', None, None)],
    'Synchronous Condesner Unit': [('Synchronous Condenser Foundation - Unit 11', None, None), ('Synchronous Condenser Foundation - Unit 12', None, None)],
    'Syncon Step-Up Transformer': [('Generator Step-up Transformer (GSUT)', None, None)],
    'External Fence': [], 'Layout': [], 'Lighting Mast': [],
}}[PROJ]

day = lambda v: v.date().isoformat() if isinstance(v, dt.datetime) else None
norm = lambda s: re.sub(r'\s+', ' ', str(s or '')).strip()
wb = openpyxl.load_workbook(SRC, read_only=True, data_only=True)
D = []
if PROJ == 'mrj':
    rows = list(wb['E1'].iter_rows(values_only=True))
    H = {}
    for j, v in enumerate(rows[0]):
        if v: H.setdefault(norm(v), j)  # the sheet repeats some headers further right; the first one is the log
    for r in rows[1:]:
        b, desc = norm(r[H['Building Name']]), norm(r[H['Description']])
        if not b or not desc: continue
        code = norm(r[H['Action Code']]).upper()
        sub = day(r[H['Submitted By contractor']])
        st = code if code in ('A', 'B', 'C', 'D') else 'R' if (code == 'SUBMITTED' or sub) else 'N'
        D.append([b, desc, st, day(r[H['REV. Planned Sub.date']]) or day(r[H['Planned Sub.date']]), sub,
                  day(r[H['last Rev. Reply date']]) or day(r[H['First Rev. Reply date']]), norm(r[H['Type of Submittal']])])
    date = None
    for ws in wb:
        if ws.title == 'Summary':
            for r in ws.iter_rows(max_row=5, values_only=True):
                if r and r[0] == 'Data date': date = day(r[1])
else:
    rows = list(wb['Engineering Log'].iter_rows(values_only=True))
    hi = next(i for i, r in enumerate(rows) if r and 'Building' in [norm(c) for c in r])
    H = {}
    for j, v in enumerate(rows[hi]):
        if v: H.setdefault(norm(v), j)
    for r in rows[hi + 1:]:
        b, el = norm(r[H['Building']]), norm(r[H['Element']])
        if not b or not el: continue
        code = norm(r[H['Action Code']]).upper()
        sub = day(r[H['Submitted By contractor']])
        st = code if code in ('A', 'B', 'C', 'D') else 'R' if (code == 'PENDING' or sub) else 'N'
        D.append([b, el, st, day(r[H['Replanned Sub.date']]) or day(r[H['Planned Sub. date']]), sub,
                  day(r[H['Returned By A/E']]), norm(r[H['Type of Submittal']])])
    date = None
date = DATE or date or dt.date.fromtimestamp(os.path.getmtime(SRC)).isoformat()

# part of the work a drawing / an activity is about
def part_of_drawing(s):
    s = s.lower()
    if re.search(r'stair', s): return 'stair'
    if re.search(r'column|wall|pedestal|beam', s): return 'wall'
    if re.search(r'slab|floor|roof', s): return 'slab'
    if re.search(r'foundation|footing|raft|concrete dim|reinforcement|plan and section|pit|base|anchor', s): return 'fdn'
    return 'all'
def part_of_activity(a):
    t, n = a.get('t') or '', (a.get('n') or '').lower()
    if 'stair' in n: return 'stair'
    if t in ('RC-Wall/Pedestal', 'Girder', 'Precast') or re.search(r'column|pedestal|wall', n): return 'wall'
    if t in ('RC -Slab',) or re.search(r'slab|roof', n) and t not in ('SOG',): return 'slab'
    if t in ('Blocks', 'Painting', 'Epoxy', 'Finishes', 'Doors & Windows', 'Concrete Tiles', 'Metal Works', 'Plaster', 'Tiles'): return 'all'
    return 'fdn'

link = collections.defaultdict(list)  # activity id -> drawing indexes
report = []
by_b = collections.defaultdict(list)
for a in acts: by_b[a['b']].append(a)
used = set()
for i, d in enumerate(D):
    rules = MAP.get(d[0])
    if rules is None:
        report.append([d[0], d[1], d[2], 'building not in the mapping', '', 0]); continue
    hits = [a for (b, nre, are) in rules for a in by_b.get(b, [])
            if (not nre or re.search(nre, a['n'], re.I)) and (not are or re.search(are, a.get('a') or ''))]
    for a in hits: link[a['id']].append(i)
    used.add(i)
    report.append([d[0], d[1], d[2], ' + '.join(b for b, _, _ in rules) or 'not linked (no matching structure in the app)', part_of_drawing(d[1]), len(hits)])

# narrow each activity to the drawings for its part of the work
out_acts = {}
act_by_id = {a['id']: a for a in acts}
for aid, idx in link.items():
    p = part_of_activity(act_by_id[aid])
    if p != 'all':
        mine = [i for i in idx if part_of_drawing(D[i][1]) == p]
        if mine: idx = mine
    out_acts[aid] = sorted(set(idx))
json.dump({'source': os.path.basename(SRC), 'date': date, 'd': D, 'a': out_acts}, open(os.path.join(ROOT, 'shopdrawings.json'), 'w'),
          separators=(',', ':'), ensure_ascii=False)
with open(os.path.join(os.path.dirname(__file__), f'shop-drawings-{PROJ}.csv'), 'w', newline='') as fh:
    w = csv.writer(fh); w.writerow(['Building in log', 'Drawing', 'Status', 'Linked to app building', 'Part', 'Activities']); w.writerows(report)
linked = [r for r in report if r[5] > 0]
print(PROJ, 'drawings', len(D), '| linked', len(linked), '| not linked', len(D) - len(linked),
      '| activities with drawings', len(out_acts), 'of', len(acts), '| status', dict(collections.Counter(d[2] for d in D)))
print('not linked buildings:', sorted({r[0] for r in report if r[5] == 0}))
