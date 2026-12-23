"""Schedule links and baseline durations for the suggested dates (app/js/backdate.js).

Usage: python3 tools/links.py mrj|yanbu "<update .xer>" "<baseline .xer>"
Run it after activities.json is rebuilt from a new P6 update.

Writes app/data/[yanbu/]links.json:
  cals: [{off: [weekdays not worked, 0 = Sunday], hol: [days off], work: [worked days that are normally off]}]
  acts: {activity id: [duration in working days, calendar index, "predecessor:type:lag days;..."]}
Duration comes from the baseline, or from the update for activities that are not in the baseline. Links come from the
update, and only links inside one building are kept.
"""
import collections, datetime, json, os, re, sys

project, update, baseline = sys.argv[1:4]
DIR = os.path.join(os.path.dirname(__file__), '..', 'app', 'data', *(['yanbu'] if project == 'yanbu' else []))


def load(p):
    T, cur = collections.defaultdict(list), None
    for line in open(p, encoding='cp1252', errors='replace'):
        f = line.rstrip('\r\n').split('\t')
        if f[0] == '%T': cur = f[1]
        elif f[0] == '%F': F = f[1:]
        elif f[0] == '%R': T[cur].append(dict(zip(F, f[1:])))
    return T


def calendar(c):
    """Working days of a P6 calendar: '(0||1()(...))' is Sunday, '(0||3(d|46075)())' an exception day without hours."""
    s = c['clndr_data']
    week, _, exc = s.partition('Exceptions')
    part = re.split(r'\(0\|\|([1-7])\(\)', week)  # "(0||1()" opens Sunday, its hours follow as "(0||0(s|08:00|f|16:00)())"
    days = {int(d): 's|' in body for d, body in zip(part[1::2], part[2::2])}
    assert len(days) == 7, (c['clndr_name'], days)
    off = [d - 1 for d, on in sorted(days.items()) if not on]
    hol, work = [], []
    for m in re.finditer(r'\(0\|\|\d+\(d\|(\d+)\)\(\s*(\))?', exc):
        day = datetime.date(1899, 12, 30) + datetime.timedelta(int(m[1]))
        if day.year < 2025: continue
        wd = (day.weekday() + 1) % 7
        if m[2]:
            if wd not in off: hol.append(day.isoformat())
        elif wd in off: work.append(day.isoformat())
    return {'off': off, 'hol': hol, 'work': work}


U, B = load(update), load(baseline)
acts = {a['id']: a for a in json.load(open(os.path.join(DIR, 'activities.json')))['activities']}
hours = {c['clndr_id']: float(c['day_hr_cnt'] or 8) for T in (U, B) for c in T['CALENDAR']}
task = {t['task_code']: t for t in U['TASK']}
base = {t['task_code']: t for t in B['TASK']}
code = {t['task_id']: t['task_code'] for t in U['TASK']}
used = sorted({task[i]['clndr_id'] for i in acts if i in task})
cal_of = {c['clndr_id']: calendar(c) for c in U['CALENDAR'] if c['clndr_id'] in used}

place = lambda i: (acts[i]['a'], acts[i]['b'])
num = lambda x: int(x) if x == int(x) else round(x, 2)
preds, outside = collections.defaultdict(list), 0
for x in U['TASKPRED']:
    i, p = code.get(x['task_id']), code.get(x['pred_task_id'])
    if i not in acts: continue
    if p not in acts or place(p) != place(i): outside += 1; continue
    preds[i].append(f"{p}:{x['pred_type'][3:]}:{num(float(x['lag_hr_cnt'] or 0) / hours[task[p]['clndr_id']])}")

out = {}
for i in acts:
    if i not in task: continue
    t = base.get(i) or task[i]
    out[i] = [max(1, int(float(t['target_drtn_hr_cnt'] or 0) / hours[t['clndr_id']] + 0.5)), used.index(task[i]['clndr_id']), ';'.join(preds[i])]
json.dump({'cals': [cal_of[c] for c in used], 'acts': out}, open(os.path.join(DIR, 'links.json'), 'w'), separators=(',', ':'))
print(f"{len(out)} of {len(acts)} activities, {sum(map(len, preds.values()))} links inside a building, {outside} from elsewhere left out, "
      f"{sum(i not in base for i in out)} durations from the update")
for c in cal_of.values(): print(c)
