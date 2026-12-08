"""Split the HRSG Oily / Storm zone items of the infra tracking sheet into one element per pipe and chamber.

Usage: python3 tools/split_hrsg_zones.py "<11-MRJ_Infra_Tracking_Sheet.xlsx>" "<12-MRJ_Infra_Tracking_Sheet.xlsx>"
Then rebuild the app from the new sheet: tools/infra_tracking.py → infra_dxf.py → dxf_names.py → cad_template.py →
tracking_template.py (see tools/infra_tracking.py).

Sheet 11 tracks the Oily and Storm networks of each HRSG zone (G13–G15 Oily, G14–G15 Storm) as three items:
EW (earthworks), LINES (pipes) and MH-CH (manholes / chambers). This splits LINES and MH-CH into the pipes and
chambers drawn in that zone (names from the mechanical drawing, as placed by tools/infra_dxf.py: network.json
zone items "ln" / "pn"; Storm pipes from the annotated drawing: "BC-94.x - BC-95.x" in G15, "BC-95.x - BC-96.x" in G14).
Each piece gets every activity of its zone item with Share and Amount divided equally, so the zone activity
(the P6 update) = the plain average of its pipes (or chambers). Progress already entered on the zone item is
copied to each piece. EW stays one item per zone. Formulas, ranges, filters and validations are carried over.
"""
import copy, json, math, os, re, sys
import openpyxl
from openpyxl.formula.translate import Translator

SRC, DST = sys.argv[1], sys.argv[2]
ROOT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data')
NET = {e['k']: e for e in json.load(open(os.path.join(ROOT, 'network.json')))['elements']}
length = lambda c: sum(math.dist(c[i], c[i + 1]) for i in range(len(c) - 1))


def chamber_type(n):
    return 'Manhole MH' if n.startswith('MH') else 'Catch basin' if re.match(r'(BC|CB)-', n) else 'Inspection / drain chamber DP'


def pieces(zid):
    """[(name, type, qty, unit)] for a zone LINES / MH-CH item, or None to keep it as one item."""
    e = NET.get(zid)
    m = re.match(r'HRSG-1([123])-(OILY|STOR)-\w+Zone(G1\d)-(LINES|MH-CH)$', zid)
    if not m: return None
    u = {'1': '5', '2': '4', '3': '3'}[m.group(1)]
    if m.group(4) == 'MH-CH':
        return [(n, chamber_type(n), 1, 'ECH') for n in (e or {}).get('pn') or [] if n] or None
    if m.group(2) == 'STOR':  # storm pipes join the catch basins: BC-94 → BC-95 (G15), BC-95 → BC-96 (G14)
        a, b = (94, 95) if m.group(3) == 'G15' else (95, 96)
        return [(f'BC-{a}.{u} - BC-{b}.{u}', 'Pipe line (HRSG part)', None, 'MTR')]
    out = [(n, 'Pipe line (HRSG part)', round(length(l), 2), 'MTR') for n, l in zip(e.get('ln') or [], e.get('ls') or []) if n] if e else []
    return out or None


wb = openpyxl.load_workbook(SRC)
EA, ET = wb['Element Activities'], wb['Element Tracker']
ea_end0, et_end0 = EA.max_row, ET.max_row
keys = [str(c.value) for ws in (EA, wb['Sumps & Valve Chambers']) for c in ws['A'][3:] if c.value]
nextkey = [max(int(k[3:]) for k in keys if re.match(r'EL-\d+$', k)) + 1]
split = {}  # zone element id -> [(new id, name, type, qty, unit, key)]
for c in ET['D'][3:]:
    p = pieces(c.value) if c.value else None
    if not p: continue
    zone = re.match(r'(HRSG-1\d-(OILY|STOR))-\w+Zone(G1\d)', c.value)
    rows = []
    for n, t, q, un in p:
        rows.append((f'{zone.group(1)}-{zone.group(3)}-{n.replace(" ", "")}', n, t, q, un, f'EL-{nextkey[0]:04d}')); nextkey[0] += 1
    split[c.value] = rows


def rewrite(ws, expand):
    """Rewrite rows 4.. of ws; expand(values) -> list of (values, n) to write in place of that row."""
    old = [[(c.value, copy.copy(c._style)) for c in r] for r in ws.iter_rows(min_row=4, max_row=ws.max_row)]
    heights = {i: ws.row_dimensions[i].height for i in range(4, ws.max_row + 1)}
    out = []
    for i, row in enumerate(old):
        for vals in expand([v for v, _ in row]):
            out.append((i + 4, vals, [s for _, s in row]))
    ws.delete_rows(4, ws.max_row)
    for j, (src, vals, styles) in enumerate(out):
        r = j + 4
        for k, (v, st) in enumerate(zip(vals, styles)):
            if isinstance(v, str) and v.startswith('='):
                v = Translator(v, origin=f'{openpyxl.utils.get_column_letter(k + 1)}{src}').translate_formula(f'{openpyxl.utils.get_column_letter(k + 1)}{r}')
            cell = ws.cell(r, k + 1, v); cell._style = st
    return len(out) + 3


H = [c.value for c in EA[3]]
ci = {h: i for i, h in enumerate(H)}
def ea_expand(v):
    rows = split.get(v[ci['Element ID']])
    if not rows: return [v]
    out = []
    for nid, n, t, q, un, key in rows:
        w = list(v); w[ci['Key']] = key; w[ci['Element']] = n; w[ci['Element ID']] = nid; w[ci['Type']] = t
        w[ci['Share of activity']] = (v[ci['Share of activity']] or 0) / len(rows)
        w[ci['Amount']] = round((v[ci['Amount']] or 0) / len(rows), 2)
        out.append(w)
    return out

HT = [c.value for c in ET[3]]
ct = {h: i for i, h in enumerate(HT)}
def et_expand(v):
    rows = split.get(v[ct['Element ID']])
    if not rows: return [v]
    out = []
    for nid, n, t, q, un, key in rows:
        w = list(v); w[ct['Element ID']] = nid; w[ct['Type']] = t; w[ct['Qty']] = q; w[ct['Unit']] = un
        w[ct['Key']] = key; w[ct['Element']] = n
        if isinstance(v[ct['Item cost']], (int, float)): w[ct['Item cost']] = round(v[ct['Item cost']] / len(rows), 2)
        w[ct['Notes']] = f"{v[ct['Notes']] or ''} | Split from {v[ct['Element']]} into {len(rows)} (equal share each)".strip(' |')
        out.append(w)
    return out

ea_end = rewrite(EA, ea_expand)
et_end = rewrite(ET, et_expand)
# whole-column ranges that end at the old last row
fix = [(f"'Element Activities'!", ea_end0, ea_end), (f"'Element Tracker'!", et_end0, et_end)]
for ws in wb.worksheets:
    for row in ws.iter_rows():
        for c in row:
            if isinstance(c.value, str) and c.value.startswith('='):
                v = c.value
                for name, a, b in fix:
                    if name in v or ws.title == name.strip("'!"):
                        v = re.sub(r'(\$[A-Z]{1,3}\$)' + str(a) + r'(?!\d)', lambda m: m.group(1) + str(b), v)
                c.value = v
EA.auto_filter.ref = f'A3:W{ea_end}'; ET.auto_filter.ref = f'A3:AJ{et_end}'
for dv in EA.data_validations.dataValidation:
    dv.sqref = openpyxl.worksheet.cell_range.MultiCellRange(f'S4:S{ea_end}')
wb.save(DST)
n = sum(len(r) for r in split.values())
print('split', len(split), 'zone items into', n, 'pipes / chambers | Element Activities rows', ea_end0, '->', ea_end, '| Element Tracker rows', et_end0, '->', et_end)
for k, r in split.items(): print(' ', k, '->', ', '.join(x[1] for x in r))
