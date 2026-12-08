"""Build app/data/tracking.json: the site-input sheets of the two tracking workbooks, kept in their own
layout, so the P6 export can add them as tabs filled with the progress recorded in the app.

Usage: python3 tools/tracking_template.py <NN-MRJ_Infra_Tracking_Sheet.xlsx (now 11)> <01-Raceways_Part_03_...xlsx>

Each sheet keeps its title rows, header and every row in order. Formula columns are stored once as a
template ({r} = row number) so the file stays small; the export writes them back as live formulas.
"""
import json, os, re, sys, datetime
import openpyxl

INFRA, RACE = sys.argv[1], sys.argv[2]
OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', 'tracking.json')
SHEETS = [  # (workbook, sheet, tab name, element id col, activity id col, start col, finish col, % col, remarks col)
    (INFRA, 'Element Activities', 'Infra - Element Activities', 'Element ID', 'Activity ID', 'Actual Start', 'Actual Finish', '% Actual', 'Remarks'),
    (INFRA, 'Sumps & Valve Chambers', 'Infra - Sumps & Valve Ch', 'Element ID', 'Activity ID', 'Actual Start', 'Actual Finish', '% Actual', 'Remarks'),
    (RACE, 'Activity Tracker', 'Raceways - Activity Tracker', 'Element ID', 'XER Activity ID', 'Actual Start', 'Actual Finish', 'Progress %', 'Remarks'),
]
HEAD_ROW = 3  # header is row 3 in all three sheets; data starts at row 4


def val(v):
    if isinstance(v, datetime.datetime):
        return {'d': v.strftime('%Y-%m-%d')}
    return v


out = []
for wbf, sh, tab, ce, ca, cs, cf, cp, cr in SHEETS:
    ws = openpyxl.load_workbook(wbf, read_only=True)[sh]
    rows = list(ws.iter_rows(values_only=True))
    head = list(rows[HEAD_ROW - 1])
    while head and head[-1] is None:
        head.pop()
    n = len(head)
    data = [list(r[:n]) for r in rows[HEAD_ROW:] if any(v is not None for v in r[:n])]
    tmpl = {}
    for c in range(n):
        fs = [r[c] for r in data if isinstance(r[c], str) and r[c].startswith('=')]
        if fs and len(fs) == len(data):
            t = re.sub(r'(?<=[A-Z])%d(?!\d)' % (HEAD_ROW + 1), '{r}', data[0][c])
            if all(re.sub(r'(?<=[A-Z])%d(?!\d)' % (i + HEAD_ROW + 1), '{r}', r[c]) == t for i, r in enumerate(data)):
                tmpl[c] = t
    body = [[None if c in tmpl else val(r[c]) for c in range(n)] for r in data]
    for r in body:  # trim the columns that are templates
        while r and r[-1] is None:
            r.pop()
    ix = {h: i for i, h in enumerate(head)}
    out.append({'tab': tab, 'source': os.path.basename(wbf) + ' / ' + sh,
                'top': [[val(v) for v in r if v is not None] for r in rows[:HEAD_ROW - 1]],
                'head': head, 'formulas': {str(k): v for k, v in tmpl.items()},
                'cols': {k: ix[v] for k, v in (('el', ce), ('act', ca), ('s', cs), ('f', cf), ('p', cp), ('rem', cr))},
                'rows': body})
    print(tab, len(body), 'rows', len(tmpl), 'formula columns')
json.dump(out, open(OUT, 'w'), separators=(',', ':'), default=str)
print(OUT, os.path.getsize(OUT) // 1024, 'KB')
