"""Match the civil IR log (inspection requests) to the app's activities -> app/data/irs.json and an optional JSON for the report.

Usage: python3 tools/ir_log.py "<10 Inspection Request log Civil Scope.xlsx>" [--dump out.json]

Every activity (or activity + manhole / duct bank / chamber / pipe) whose work step is inspected gets one of:
  ok     an IR of the same step, for the same structure, is approved / closed
  open   the matching IRs are still waiting, open or rejected
  check  an IR of that step exists in the same place, but the log does not say clearly that it covers this structure or part
  none   no IR found
Whether the work is complete is NOT decided here: the app compares this list with the live progress.
Names of people in the log are not read into the output (the app's data files are public).
"""
import argparse, collections, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'app' / 'data'

# ---------- Work steps ----------
STEPS = {  # key: (label, needs an IR?)
    'exc': 'Excavation', 'pile': 'Pile heads', 'pc': 'Plain concrete', 'wph': 'Waterproofing on PC (horizontal)', 'scr': 'Protection screed',
    'rft': 'Steel reinforcement', 'form': 'Formwork', 'pour': 'Concrete pouring', 'wpv': 'Waterproofing (vertical)', 'anc': 'Anchors & rails', 'emb': 'Embedded parts',
    'grout': 'Grout', 'paint': 'Paint', 'epoxy': 'Epoxy paint', 'back': 'Backfilling', 'pipe': 'Pipes', 'cond': 'Conduits (electrical log)', 'pre': 'Precast installation', 'bed': 'Bedding',
    'leak': 'Leakage test', 'block': 'Block work',
}


def part_of(s):
    """Which parts of the structure a text speaks of."""
    p = set()
    if re.search(r'pedes|column|\bpads?\b', s): p.add('ped')
    if re.search(r'\bwalls?\b', s): p.add('wall')
    if re.search(r'deck|compressor pedestal foundation|\(0\.00\) to level \(\+', s): p |= {'deck'}
    if re.search(r'slab|\bsog\b|cover', s): p.add('slab')
    if re.search(r'found|footing|mesh|raft|skid|package|precast oily|pits?\b', s): p.add('fnd')
    if re.search(r'duct', s): p.add('duct')
    return p


def act_step(name):
    """P6 activity name -> (step, part) or None when that work is not inspected on its own in the log."""
    s = re.split(r'#|\s-\s|-\s|\s-(?=[A-Z])', name)[0].lower().strip()
    full = name.lower()
    if re.search(r'polyet|curing|desh|cover|ladder|warn|mesh|dewater|permit|trial|water ?stop|expansion|asphalt|fence|cables|delay|mobil|hanover|steel structure|precast slab|demolish|scaf', s): return None
    if re.search(r'(form ?work|formork|fw).*\bpc\b|for\s+pc|under pc', s): return None
    if re.search(r'^exc|excav|earth', s): return ('exc', None)
    if re.search(r'back?fil|bacfil', s): return ('back', None)
    if 'pile' in s: return ('pile', None)
    if re.search(r'screed', s): return ('scr', None)
    if re.search(r'insul|bitum|waterproof|primer', s):
        if re.search(r'vert|vr\b|block insul', s) or 'vertical surface' in full: return ('wpv', None)
        return ('wph', None)
    if 'epoxy' in s: return ('epoxy', None)
    if 'paint' in s or (re.match(r'(in|ex)ternal\b', s) and 'carpent' not in s): return ('paint', None)
    if 'grout' in s: return ('grout', None)
    if re.search(r'anchor|rails', s): return ('anc', None)
    if re.search(r'pouring.*\bpc\b|pc works', s): return ('pc', None)
    if re.search(r'rft|pouring|formwork|formork|carpent|^slabs', s):
        k = 'rft' if 'rft' in s and not s.startswith('formwork') else 'pour' if 'pour' in s else 'form'
        if s.startswith('formwork') and 'bottom rft' in s: k = 'rft'
        if s.startswith('slabs'): k = 'pour'
        if 'external carpent' in s: return ('form', 'wall')
        if re.search(r'wall', s): return (k, 'wall')
        if re.search(r'pedes|column', s): return (k, 'ped')
        if re.search(r'duct|upper layer|lower layer|bottom rft', s): return (k, 'duct')
        if re.search(r'slab|sog', s): return (k, 'slab')
        return (k, 'fnd')
    if re.search(r'embed|embd', s): return ('emb', None)
    if re.search(r'conduit|pipe works|pipes fix', s): return ('cond', None)
    if re.search(r'^pipes', s): return ('pipe', None)
    if re.search(r'precast', s): return ('pre', None)
    if 'bedding' in s: return ('bed', None)
    if 'leak' in s: return ('leak', None)
    if 'block work' in s: return ('block', None)
    return None


def ir_steps(kind, s, sheet):
    """IR item description + description -> set of steps."""
    k = kind.lower()
    if sheet == 'elec': return {'cond'} if re.search(r'pvc|rgs|conduit', k + s) else set()
    if re.search(r'compressive|test result|heat of|sample|mock|trial|as.?built|control point|formation|disposal|dewater', k) or re.search(r'mock.?up|compressive strength|^disposal|for sample', s): return set()
    out = set()
    if re.search(r'excavation|ngl|natural ground|level and bound', k) or re.search(r'^(border|level).*excav', s): out.add('exc')
    if re.search(r'pile', s) and re.search(r'treat|grout', s): out.add('pile')
    if re.search(r'density|compaction|plate load|placing and compact|backfill|crushed', k):
        if not re.search(r'under (the )?(plain|p\.?c)|under (rc|sog|slab)|sub-?base|natural ground', s) or re.search(r'around|beside|above|between', s): out.add('back')
        return out
    if re.search(r'reinforcement concrete|reinforced concrete|concrete plac|concrete pac|pouring|mass concrete|placing|plain concrete|\bconcrete\b', k + ' ' + s) and re.search(r'concrete|release|pouring', k):
        if re.search(r'\bp\.?c\b(?!c)|plain', s) and not re.search(r'\br\.?c\b|reinforc|\brc\b', s): out.add('pc')
        elif re.search(r'\br\.?\s?c\b|reinforc|mass|slope|deck|duct|wall', s) or 'reinf' in k or k.endswith(' rc') or 'mass' in k: out.add('pour')
        elif 'plain' in k or k.endswith(' pc'): out.add('pc')
        if 'grout' in k: out.discard('pour')
    if re.search(r'screed', k): out = {'scr'}
    if re.search(r'steel|rft', k) and 'testing' not in k: out = {'rft'}
    if re.search(r'form ?work', k): out = {'form'}
    if re.search(r'embed', k): out = {'emb', 'anc'}  # P6 calls the same step anchors in one structure and embedded items in another
    if re.search(r'anchor|rail', k) or re.search(r'anchors? .*(install|fix)|rails? install', s) and not out: out = {'anc', 'emb'}
    if re.search(r'grout', k) and 'pile' not in s: out = {'grout'}
    if re.search(r'paint', k) or re.search(r'putty', s): out = {'epoxy', 'paint'} if 'epoxy' in s else {'paint'}
    if re.search(r'waterproof|water proof|primer|protection board|protection membrane|surface prep', k):
        v = re.search(r'vertical|walls?\b|around|r\.?c\.? found|\brc\b|reinforc|sides|pedestal|above (the )?(rc|r\.c)|\brc ducts?|precast|removal', s)
        h = re.search(r'plain|\bp\.?c\.?\b(?! ?c)|horizontal', s)
        if re.search(r'paint|putty|fire wall', s) and 'membrane' not in s: out = {'paint'} if 'prep' not in k else set()
        elif 'surface prep' in k: out = set()  # preparation only: the membrane has its own IR
        else:
            out = set()
            if h: out.add('wph')
            if v and not (h and re.search(r'above (the )?(plain|p\.?c)', s) and not re.search(r'vertical|walls|\band r\.?c|rc found', s)): out.add('wpv')
            if not out: out = {'wph?', 'wpv?'}
    if re.search(r'grp|upvc|hdpe', k) or re.search(r'^installation.*(grp|upvc|hdpe).*pipe', s): out = {'pipe'} | ({'leak'} if 'test' in s else set())
    if re.search(r'precast', k): out = {'pre'}
    if re.search(r'bedding|sand around', k): out = {'bed'}
    if re.search(r'leak|leackage|water test', k): out = {'leak'}
    if re.search(r'block work', k): out = {'block'}
    return out


# ---------- Buildings ----------
GTB = [  # pattern in the IR -> building name in the app (GT areas)
    (r'lube ?oil', 'Lube Oil'), (r'lv.?\s?aux|pcc transf|transformer for \(?pcc|lv transformer', 'LV.PCC'), (r'outdoor|out door|1250|500 ?kva|750 ?kva', 'Out door transformer'),
    (r'unit aux|auxil\w+ transf|\buat\b|aux\.? ?transf', 'UAT'), (r'gis', 'GIS'), (r'\bsa ?& ?reactor|generator transf|gsut|step.?up', 'GSUT'), (r'ipb|1pb', 'IPB'), (r'\bgcb\b', 'GCB'),
    (r'evaporative', 'Evaporative'), (r'false ?start', 'False Start up'), (r'by.?pass|exhaust', 'Bypass Stack'), (r'main trench|l-? ?trench|(?:for|of) trench', 'L-Trench'),
    (r'cable ?(rack )?bridge|\buby\b', 'Cable Rack Bridge'), (r'pipe ?brid|\buey\b|\buhy\b', 'Pipe Bridge'), (r'electrical container|unit electrical', 'Unit Electrical Container'),
    (r'power control|\bpcc\b', 'PCC'), (r'sleeper', 'Sleepers'), (r'condensate', 'GT-Condensate Tank'), (r'wash skid', 'Compressor Wash Skid'), (r'nox', 'Nox'), (r'purge', 'Turbine Compressor skid'),
    (r'fuel oil pump|fuel oil skid', 'Fuel Oil Skids'), (r'fire prot', 'Fire Protection Equipment'), (r'control oil', 'Control Oil Skid'), (r'receiver', 'Air Receiver Tank'), (r'rotor air', 'Rotor Air Cooler'),
    (r'fuel gas', 'FUEL GAS FILTER'), (r'auxiliar\w+ pip', 'GT auxiliaries'), (r'sfc.{0,3}(transf)', 'SFC Transformer'), (r'see.{0,3}transf', 'SEE Transformer'), (r'sfc.{0,5}see', 'SFC -SEE Crossover'),
    (r'compressor skid', 'Air Compressor Skid'), (r'air.?intake', 'Air Intake'), (r'neutral earth', 'Neutral Earthing Resistor'), (r'busduct', 'MV Busduct Supports'),
    (r'generator deck|foundation (of|at|for) (the )?gt|gas turbine\b(?!.*(air|elec|unit))|\bgt-1[123] foundation|gtg|sides (at|of) gt|compressor pedestal', 'Gas Turbine and Generator'),
]
LOC_GT = re.compile(r'^gt-1[123]$')
STB = [(r'gis', ('GSUT', 'GIS')), (r'gsut|generator transf', ('GSUT', 'UBF2')), (r'aux', ('UAT', '')), (r'steam', ('Steam Turbine', '')), (r'condensate', ('Condensate Water Pumps', ''))]
BLK = r'(?:1[0-3]|2[0-3])'


def blocks_in(s):
    """Blocks named in a text: 'power block-(12&13)', 'GT-13', 'UAT -12', '12GMB21'."""
    out = set()
    for m in re.finditer(rf'(?:block|unit|gt|area|cooling tower|steam|hrsg|tank|skid|supports?|transformer|package|intake|bypass|trench|gsut\)?|uat\)?|ipb|gcb|\(uey\)|\(uby\)|compartment|container|pumps?|sleeper|cooler)\s*(?:areas?)?\s*(?:no\.?)?\s*[-–(:\s]*((?:{BLK}\)?\s*(?:&|and|,)?\s*[(-]?\s*)+)(?![\d.]|\s*mm)', s):
        out |= {int(x) for x in re.findall(rf'(?<![\d.]){BLK}(?![\d.])', m.group(1))}
    out |= {int(x) for x in re.findall(rf'\b({BLK})(?:gm[ab]|uey|uhy)', s)}
    return out


NUM = r'\d+(?:\s?\.?\s?a(?![a-z])\.?\s?\d*)?(?:\.\s?\d+)*'
COUNT = r'(?!\d|\)?\s*(?:mm|m\b|kva|kv|mhs?\b|ducts?|precast|pedest|cast|layer))'


def run(words): return rf'((?:{NUM}{COUNT}|[\s,;:&()/\-.]|to\b|and\b|no\b|from\b|{words})+)'


RUN_VC, RUN_DP, RUN_BC, RUN_MH = run('valve|chamber'), run('dp|oily|ch\\b'), run('b\\.?c|cb|mh'), run('m\\.?\\s?h\\.?s?|h\\.h')


def norm(x): return re.sub(r'[.\s]', '', x.upper()).lstrip('0')


def mentions(s):
    """[(class, [numbers])] for manholes, ducts, pits, valve chambers, catch basins and pipes in a text."""
    out, duct = [], False
    rx = (r'(ducts?\b)|((?:walls?|found\w*|slabs?|precast)\s*(?:of|for)?\s*(?:\(?\d+\)?\s*)?(?:r\.?c\s*)?(?:precast\s*)?(?=m\.?\s?h|manhole))'
          rf'|(valve\s*chambers?\s*(?:no\.?)?)\s*{RUN_VC}'
          rf'|((?:sea-)?(?:ch-?)?dp[\s\-_]*(?:oily)?|(?:oily|chemical|storm)?\s*pits?(?:\s*walls?\s*&?\s*found\w*)?|\bcp-oily)\s*{RUN_DP}'
          rf'|((?<![a-z])b\.?c|cb)[\s\-(]*{RUN_BC}|((?<![a-z])(?:m\.?\s?h\.?\s?s?|h\.\s?h|manholes?)(?:\s*no)?)\s*{RUN_MH}|(\bp(?:ipes?)?)[\s\-(]*(?=\d)(\d[\d.&,\s;p\-]*)')
    for m in re.finditer(rx, s):
        g = m.groups()
        if g[0]: duct = True; continue
        if g[1]: duct = False; continue
        for c, n in ((g[2], g[3]), (g[4], g[5]), (g[6], g[7]), (g[8], g[9]), (g[10], g[11])):
            if c is None: continue
            nums = [norm(x) for x in re.findall(NUM, n or '')]
            cls = 'VC' if c.startswith('valve') else 'P' if re.match(r'p(ipes?)?$', c.strip()) else 'BC' if re.match(r'b\.?c|cb', c) else 'DP' if re.search(r'dp|pit|oily|chem|storm', c) else 'MH'
            if nums: out.append(('DUCT' if cls == 'MH' and duct else cls, nums))
    return out


# ---------- Log ----------
SHEETS = {  # sheet name: (key, first data row, cols: type, no, location, block, description, remarks/status, QC/client status columns, received col)
    'Civil IR Log': ('civil', 4, 5, 9, 10, 11, 13, 44, (41, 42), 39),
    'Internal Civil IR To PSP': ('internal', 3, 5, 8, 9, 10, 12, 36, (35, 35), 33),
    'Release IR': ('release', 4, 5, 9, 10, 11, 13, 44, (41, 42), 39),
    'Elec IR Log': ('elec', 3, 5, 9, 10, 11, 13, 43, (41, 42), 39),
    'Internal Elec IR To PSP': ('elec', 3, 5, 9, 10, 11, 13, 31, (29, 30), 16),
}
TYPO = [(r'\s+', ' '), (r'–|‐', '-'), (r'auxil\w*', 'auxiliary'), (r'\bbride\b', 'bridge'), (r'r\.\s?c\.?(?=[\s)])', 'rc'), (r'p\.\s?c\.?(?=[\s)])', 'pc'), (r'\bpowe?r? ?blo?ck', 'power block'),
        (r'manole|man hole', 'manhole'), (r'(between|from|for|of|to)(?=m\.?h)', r'\1 '),
        # the area's own name, written after the structure: 'at GT power block areas & MHs unit-12', 'power block area Ducts Bank, MH and main trenches'
        (r'\bducts? banks?,? ?&? ?m\.?h\.?s?( and| ?&|,)* ?(main )?trenches', ' '), (r'(power block areas?) ?&? ?m\.?h\.?s? ?(?=unit)', r'\1 '), (r'(power block areas?) ducts? banks?', r'\1'), (r'\bstart ?up\b', 'startup'), (r'reunforc|renforc', 'reinforc')]


def read_log(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, data_only=True)
    rows = []
    for title, (key, first, ct, cn, cl, cb, cd, cr, cs, cdate) in SHEETS.items():
        if title not in wb.sheetnames: sys.exit(f'Sheet missing in the log: {title}')
        for i, r in enumerate(wb[title].iter_rows(values_only=True), 1):
            if i <= first or not r[cn] or not r[cd]: continue
            raw = ' '.join(str(r[cd]).split()); s = raw.lower()
            for a, b in TYPO: s = re.sub(a, b, s)
            st = str(r[cr] or '').strip().lower(); q = [str(r[c] or '').strip().lower() for c in cs]
            status = 'cancelled' if 'cancl' in st else 'rejected' if 'rejected' in q else 'ok' if st == 'closed' or q[1].startswith('approved') else 'open'
            d = r[cdate]
            rows.append({'no': str(r[cn]).strip(), 'sheet': key, 'row': i, 'type': str(r[ct] or '').strip(), 'loc': str(r[cl] or '').strip(), 'blk': str(r[cb] or '').strip(), 'desc': raw, 's': s, 'st': status,
                         'd': d.date().isoformat() if hasattr(d, 'date') else None})
    return rows


# ---------- What one IR covers ----------
def segments(s, col):
    """Cut 'MHs(01&32) at power block-(13) & MHs(15&17) power block-11' into (text, blocks) pieces."""
    cuts = [m.end() for m in re.finditer(rf'(?:power )?block\s*[-(\s]*(?:{BLK}\)?\s*(?:&|and|,)?\s*[(-]?\s*)+\)?', s)]
    pieces, a = [], 0
    if len(cuts) > 1:
        for c in cuts: pieces.append(s[a:c]); a = c
        if s[a:].strip(' .)'): pieces[-1] += s[a:]
    else: pieces = [s]
    return [(p, blocks_in(p) or (blocks_in(s) if len(pieces) == 1 else set()) or col) for p in pieces]


def targets(ir):
    """Structures an IR is for: ('net', network, GT, class, number) and ('b', area kind, building, block, sub)."""
    s, loc = ir['s'], ir['loc'].lower()
    col = {int(x) for x in re.findall(rf'\b{BLK}\b', ir['blk'])}
    T, vague = set(), set()
    if '380' in ir['blk'] or '380' in loc or '380' in s:
        for c, nums in mentions(s):
            for n in nums:
                if c in ('MH', 'DUCT') and n.isdigit() and 1 <= int(n) <= 8: T.add(('hv', 'DUCT' if c == 'DUCT' else 'MH', int(n)))
        if 'duct' in s:
            for b in re.findall(rf'block\s*-?\s*({BLK})', s): T.add(('hv', 'DUCT', {10: 1, 11: 2, 12: 3, 13: 4, 20: 5, 21: 6, 22: 7, 23: 8}[int(b)]))
        for m in re.finditer(r'jb\s*-?\s*0?(\d)', s): T.add(('hv', 'JB', int(m.group(1))))
        for x in ('14', '15', '19'):
            if re.search(rf'sec\w*[\s\-(]*{x}|sec.*[&\-\s]{x}\b', s) and 'culvert' in s: T.add(('hv', 'CU', int(x)))
        if not T: vague.add(('hv',))
        return T, vague
    for p, blocks in segments(s, col):
        infra = 'OILY' if re.search(r'oil[yw]? ?(waste|pit|sump|network|mh|pump|manhole|grp)|dp-oily|gmb|oily', p + ' ' + (loc if 'network' in loc else '')) or loc.startswith('oil waste') else \
                'CHEM' if re.search(r'chem|gma', p + ' ' + loc) else 'STORM' if re.search(r'storm|\bb\.?c[-\s(]*\d|catch', p + ' ' + loc) else None
        found = False
        for c, nums in mentions(p):
            for n in nums:
                if c in ('MH', 'DUCT') and not infra or c in ('MH', 'DUCT') and '.' not in n and infra and c == 'DUCT':
                    if len(n) <= 2:
                        for b in blocks or {0}: T.add(('net', 'RW', b, c, n))
                        found = True
                elif infra:
                    T.add(('net', infra, 0, c, n)); found = True
        if infra:  # pit / chamber numbers written away from their word: 'oily (dp 93.3, ...) and 84.4'
            seen = {t[4] for t in T if t[0] == 'net'}
            for n in {norm(x) for x in re.findall(r'(?<![\d.])\d{2,3}\.[345](?![\d.])(?!\s*(?:m\b|mm))', p)} - seen:
                for c, w in (('DP', r'dp|pit|chem'), ('MH', r'mh|m\.h|manhole'), ('VC', 'valve')):
                    if re.search(w, p): T.add(('net', infra, 0, c, n)); found = True
        if infra and re.search(r'sump|pump|gm[ab]', p):
            for b in blocks or {0}: T.add(('net', infra, b, 'SUMP', 'GSUT' if re.search(r'gmb(21|01)|gsut', p) else 'GT')); found = True
        hits = []
        q = p if any(re.search(r, p) for r, _ in GTB) else p + ' ' + loc
        if 10 in blocks or 20 in blocks or 'steam' in q:
            for r, (b, sub) in STB:
                if re.search(r, q): hits.append(('st', b, 10, sub)); break
            if 'cooling tower' in q: hits = [('ct', 'CT', b, x) for b in blocks & {10, 20} for x in (re.findall(r'part[\s\-(]*0?(\d)', p) or [''])]
            if 'common elec' in q: hits = [('co', 'Electrical Building Common', 10, '')]
            if not hits and re.search(r'uhy|uey', q): hits.append(('st', 'Pipe bridge', 10, ''))
        gt = {b for b in blocks if b in (11, 12, 13)}
        if gt or not blocks:
            if 'hrsg' in q or 'heat recovery' in q: hits += [('hr', 'Heat Recovery Steam Generator', b, '') for b in gt]
            else:
                # inside a duct IR the building names only say where the duct goes
                names = [b for r, b in GTB if re.search(r, p)] if not (found and 'duct' in p) else []
                if not names and not found: names = [b for r, b in GTB if re.search(r, loc)][:1]
                if not names and not found and not infra and (LOC_GT.match(loc) or re.search(r'\bgt-? ?\(?1[123]\)?', p)) and loc not in ('power block', 'gt power block area duct banks'): names = ['Gas Turbine and Generator']
                if 'LV.PCC' in names: names = [n for n in names if n not in ('PCC', 'UAT')]
                if 'Out door transformer' in names: names = [n for n in names if n not in ('UAT', 'Unit Electrical Container', 'GSUT')]
                if 'GIS' in names: names = [n for n in names if n != 'GSUT']
                if 'Gas Turbine and Generator' in names and len(names) > 1: names.remove('Gas Turbine and Generator')
                if 'Air Compressor Skid' in names and 'Air Intake' in names: names.remove('Air Intake')
                if any(n in names for n in ('SFC Transformer', 'SEE Transformer')) and 'SFC -SEE Crossover' in names: names.remove('SFC -SEE Crossover')
                if 'Pipe Bridge' in names and '13uhy' in p: hits += [('hr', 'Pipe bridge UHY', 13, '')]; names.remove('Pipe Bridge')
                sub = ''
                if re.search(r'\bsa ?&|reactor', p): sub = 'SL'
                elif 'UAT' in names and re.search(r'part.?-?\(?2|extension', p): sub = 'SL'
                elif 'Pipe Bridge' in names:
                    ax = re.findall(r'x\s*0?(\d)', p); sub = ax[0] if len(set(ax)) == 1 else ''
                elif 'Out door transformer' in names: sub = '1250' if '1250' in p else '500' if re.search(r'500|750', p) else ''
                hits += [('gt', n, b, sub) for n in names for b in (gt or {0})]
        for h in hits: T.add(('b',) + h)
        if not found and not hits and re.search(r'm\.?h\.?s?\b|manhole|duct', p + (' duct' if 'duct banks' in loc else '')):
            for b in blocks or {0}: vague.add(('RW', b, 'DUCT' if 'duct' in p else 'MH'))
        if infra and not found:
            for b in blocks or {0}: vague.add((infra, b))
    return T, vague


# ---------- Structures of the app ----------
def element_keys(e, gt_numbers=frozenset()):
    k, n = e['k'], e['n']
    m = re.match(r'(GT|HRSG)-(1[123])-(?:G\d+-)?(CHEM|OILY|STORM)?', k)
    if not m: return []
    b, net = int(m.group(2)), m.group(3)
    if net is None:
        x = re.search(r'MH-0*(\d+)', n)
        if m.group(1) != 'GT' and (not x or (b, x.group(1)) in gt_numbers): return []  # the log gives only the block, so the number must be HRSG's alone
        return [('net', 'RW', b, 'DUCT' if n.startswith('DB') else 'MH', x.group(1))] if x else []
    if 'sump' in n.lower() and 'SUMP' in n: return [('net', net, b, 'SUMP', 'GSUT' if 'GSUT' in n else 'GT')]
    if n.startswith('P'):
        out = []
        vc = re.search(r'valve chamber 0?([\d.]+)', n, re.I)
        if vc: out.append(('net', net, 0, 'VC', norm(vc.group(1))))  # its own concrete steps are the valve chamber's
        x = re.match(r'P-([\d.]+\d) \(', n)
        if x: out.append(('net', net, 0, 'P', norm(x.group(1))))
        ends = re.search(r'\((.*) -> (.*)\)', n)
        if ends:
            E = [re.search(r'(MH|DP|BC|CHAMBER)\D*([\dA.]+)$', z.strip()) for z in ends.groups()]
            if all(E): out.append(('ends', net, tuple((('VC' if z.group(1) == 'CHAMBER' else z.group(1)), norm(z.group(2))) for z in E)))
        return out
    m2 = re.search(r'(MH|DP|BC|Chamber)[\s\-A-Z]*([\dA.]+)$', n)
    if not m2: return []
    c = 'VC' if m2.group(1) == 'Chamber' else m2.group(1)
    # storm manholes and catch basins are both called manholes in the log
    return [('net', net, 0, x, norm(m2.group(2))) for x in ((c, 'MH', 'DP') if net == 'STORM' and c == 'BC' else (c,))]


def building_key(a):
    m = re.match(r'(GT|HRSG)-(1[123]) Area', a['a'])
    i = a['id']
    if m and m.group(1) == 'GT':
        if a['b'] == 'HV Cable Trench': return ('hv', 'MH', int(m.group(2)) - 9), ''
        sub = 'SL' if '.SL.' in i else ''
        if a['b'] == 'Pipe Bridge': x = re.search(r'\.N0(\d)\.', i); sub = x.group(1) if x else ''
        return ('b', 'gt', a['b'], int(m.group(2))), sub
    if m: return ('b', 'hr', a['b'], int(m.group(2))), ''
    if a['a'] == 'Steam Area':
        return ('b', 'st', a['b'], 10), 'GIS' if '.GIS.' in i else 'UBF2' if '.UBF2.' in i else ''
    if a['a'] == 'Common' and a['b'] == 'Electrical Building Common': return ('b', 'co', a['b'], 10), ''
    x = re.search(r'\.C(10|20)\.P(\d)\.', i)
    if x: return ('b', 'ct', 'CT', int(x.group(1))), x.group(2)
    if a['a'] == 'High Voltage':
        x = re.search(r'\(\s*(1[0-3]|2[0-3])\.DB', a['n'])
        if x: return ('hv', 'DUCT', {10: 1, 11: 2, 12: 3, 13: 4, 20: 5, 21: 6, 22: 7, 23: 8}[int(x.group(1))]), ''
        x = re.search(r'\.JB0(\d)\.', i)
        if x: return ('hv', 'JB', int(x.group(1))), ''
        x = re.search(r'Culvert \(?Axis (1[459])', a['n'])
        if x: return ('hv', 'CU', int(x.group(1))), ''
        return ('hv',), ''
    return None, ''


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('log'); ap.add_argument('--dump')
    o = ap.parse_args()
    acts = json.loads((DATA / 'activities.json').read_text())['activities']
    els = json.loads((DATA / 'network.json').read_text())['elements']
    irs = [r for r in read_log(o.log) if r['st'] != 'cancelled']
    gt_numbers = {(k[2], k[4]) for e in els if e['k'].startswith('GT-') for k in element_keys(e) if k[0] == 'net' and k[1] == 'RW'}
    ekeys = {e['k']: element_keys(e, gt_numbers) for e in els}
    known = {k for v in ekeys.values() for k in v if k[0] == 'net'}
    by_no = collections.defaultdict(set)
    for k in known:
        if k[2] == 0 and k[3] != 'P': by_no[k[4]].add(k)
    exact, loose, wide = (collections.defaultdict(list) for _ in range(3))
    for i, r in enumerate(irs):
        r['steps'] = ir_steps(r['type'], r['s'], r['sheet']); r['parts'] = part_of(r['s']); r['used'] = False
        r['T'], r['V'] = targets(r) if r['steps'] else (set(), set())
        for t in list(r['T']):  # 'chemical pit' written as oily, or a manhole as a pit: the number tells, but it stays 'to check'
            if t[0] == 'net' and t[2] == 0 and t[3] != 'P' and t not in known:
                same_net = {k for k in by_no[t[4]] if k[1] == t[1]} or by_no[t[4]]
                for k in same_net:
                    for st in r['steps']: loose[(st.rstrip('?'), k)].append((i, ''))
            elif t[0] == 'net' and t[2] == 0 and t[3] in ('DP', 'MH'):  # the same number as a pit and as a manhole in one network
                for k in by_no[t[4]]:
                    if k[1] == t[1] and k != t and k not in r['T']:
                        for st in r['steps']: loose[(st.rstrip('?'), k)].append((i, ''))
        for t in r['T']:
            key = t[:4] if t[0] == 'b' else t
            for st in r['steps']: (exact if not st.endswith('?') else loose)[(st.rstrip('?'), key)].append((i, t[4] if t[0] == 'b' else ''))
        for v in r['V']:
            for st in r['steps']: wide[(st.rstrip('?'), v)].append(i)

    def part_ok(want, r):
        """True: the IR names the part; None: it names no part, or only a neighbour; False: it is for another part."""
        if want is None: return True
        p = r['parts'] - {'duct'} if want != 'duct' else r['parts']
        if want in p: return True
        if want == 'fnd' and 'deck' in p: return False
        if not p: return None if want != 'fnd' else True  # 'Steel reinforcement for GCB-12' is the foundation
        if want in ('slab', 'ped') and p == {'fnd'}: return None
        return False

    def look(step, part, key, sub, siblings):
        """-> (state, [IR indexes]) for one structure."""
        good, unsure = [], []
        for src, sure in ((exact, True), (loose, False)):
            for i, s in src.get((step, key), []):
                r, ok = irs[i], part_ok(part, irs[i])
                if ok is False: continue
                same = s == sub or (not s and not sub)
                if key[0] == 'b' and key[2] in ('GSUT', 'UAT') and (s == 'SL') != (sub == 'SL'): continue
                (good if ok and sure and (same or siblings == 1) else unsure).append(i)
        good, unsure = sorted(set(good)), sorted(set(unsure) - set(good))
        if siblings > 1 and not sub and len(good) + len(unsure) < siblings: unsure, good = sorted(set(good + unsure)), []  # fewer IRs than parts
        elif siblings > 1 and not good and len(unsure) >= siblings: good, unsure = unsure, []
        if good:
            for i in good: irs[i]['used'] = True
            return ('ok' if any(irs[i]['st'] == 'ok' for i in good) else 'open'), good
        if unsure:
            for i in unsure: irs[i]['used'] = True
            return 'check', unsure
        return 'none', []

    in_net = {x[0] for e in els for x in e['a']}
    byid = {a['id']: a for a in acts}
    items = []  # (activity, element or None, step, part, state, irs)

    def ends_irs(step, net, ends):
        res = []
        for (st, t), v in exact.items():
            if st == step and t[0] == 'net' and t[1] == net and (t[3], t[4]) == ends[0]: res += [i for i, _ in v if ('net', net, 0) + ends[1] in irs[i]['T']]
        return sorted(set(res))

    for e in els:
        keys = ekeys[e['k']]
        for x in e['a']:
            a = byid.get(x[0]); sp = a and act_step(a['n'])
            if not sp: continue
            step, part = sp
            if e['n'].startswith('DB') and step in ('rft', 'pour', 'form'): part = 'duct'
            if not keys: items.append((a, e, step, part, 'na', [])); continue
            best = ('none', [])
            for k in keys:
                if e['n'].startswith('P') and k[0] == 'net' and (k[3] == 'VC') == (step in ('pipe', 'bed', 'back', 'leak')): continue
                if k[0] == 'ends':
                    f = ends_irs(step, k[1], k[2]); r = (('ok' if any(irs[i]['st'] == 'ok' for i in f) else 'open') if f else 'none', f)
                    for i in f: irs[i]['used'] = True
                else: r = look(step, part, k, '', 1)
                if ['none', 'check', 'open', 'ok'].index(r[0]) > ['none', 'check', 'open', 'ok'].index(best[0]): best = r
            if best[0] == 'none':
                k = next((k for k in keys if k[0] == 'net'), None)
                b = int(re.search(r'-(1[123])-', e['k']).group(1))
                v = []
                if k:
                    v = wide.get((step, ('RW', b, k[3])), []) if k[1] == 'RW' else wide.get((step, (k[1], b)), [])
                    if not v and k[1] == 'RW': v = [i for i, _ in exact.get((step, ('net', 'RW', 0, k[3], k[4])), [])]  # block not given
                    v = [i for i in v if part_ok(part, irs[i]) is not False]
                if v: best = ('check', sorted(set(v)))
            items.append((a, e, step, part) + best)

    subs = collections.defaultdict(set)
    for a in acts:
        if a['id'] in in_net: continue
        sp = act_step(a['n']); key, sub = building_key(a)
        if sp and key: subs[(sp, key)].add(a['id'])
    groups = collections.defaultdict(list)
    for e in els:
        m = re.match(r'GT-(1[123])-G(\d+)-', e['k'])
        if m: groups[(int(m.group(1)), int(m.group(2)), 'D' if e['n'].startswith('DB') else 'M')].append(ekeys[e['k']])
    for a in acts:
        if a['id'] in in_net: continue
        sp = act_step(a['n'])
        if not sp: continue
        step, part = sp
        g = re.search(r'GT(1[123])\.Group G0*(\d+)-(Duct|Manhole)', a['n'])
        if g:
            if g.group(3) == 'Duct' and step in ('rft', 'pour', 'form'): part = 'duct'
            ks = [k[0] for k in groups[(int(g.group(1)), int(g.group(2)), g.group(3)[0])] if k]
            R = [look(step, part, k, '', 1) for k in ks]
            f = sorted({i for r in R for i in r[1]})
            st = [r[0] for r in R]
            state = 'none' if not f else 'ok' if all(x == 'ok' for x in st) else 'open' if all(x in ('ok', 'open') for x in st) else 'check'
            items.append((a, None, step, part, state if ks else 'na', f)); continue
        key, sub = building_key(a)
        if key is None or key == ('hv',):
            items.append((a, None, step, part, 'na', [])); continue
        n = len(subs[(sp, key)]) if key[0] == 'b' and key[2] in ('Out door transformer', 'IPB', 'Sleepers', 'Pipe Bridge', 'GSUT', 'CT') or key[:2] == ('hv', 'CU') else 1
        if key[0] == 'b' and key[2] in ('GSUT', 'UAT') and step not in ('form', 'rft', 'pour'): n = 1
        items.append((a, None, step, part) + look(step, part, key, sub, n))

    # Work the log never has IRs for: left out until the team says whether it needs one.
    def asked(e, step): return step == 'epoxy' or e and (step == 'emb' or step == 'bed' and not e['n'].startswith('P'))
    items = [(a, e, s, p, 'ask' if asked(e, s) and st == 'none' else st, f) for a, e, s, p, st, f in items]

    # ---------- Output ----------
    latest = lambda f: sorted(f, key=lambda i: irs[i]['d'] or '')[-4:]
    shown = [(a['id'] + ('|' + e['k'] if e else ''), step, state, latest(f)) for a, e, step, part, state, f in items if state not in ('na', 'ask')]
    ref = sorted({i for it in shown for i in it[3]})
    pos = {i: n for n, i in enumerate(ref)}
    code = ['none', 'check', 'open', 'ok']
    out = {'log': max((r['d'] for r in irs if r['d'] and r['d'] < '2100'), default=None), 'steps': STEPS, 'states': code,
           'irs': [[irs[i]['no'], irs[i]['st'], irs[i]['d'], irs[i]['type']] for i in ref],
           'items': {k: [step, code.index(state)] + [pos[i] for i in f] for k, step, state, f in shown}}
    if o.dump:
        Path(o.dump).write_text(json.dumps({'items': [[a['id'], e['k'] if e else None, s, p, st, f] for a, e, s, p, st, f in items],
                                            'irs': [{**{k: v for k, v in r.items() if k != 's'}, 'steps': sorted(r['steps']), 'parts': sorted(r['parts']), 'T': sorted(map(str, r['T'])), 'V': sorted(map(str, r['V']))} for r in irs]}))
    (DATA / 'irs.json').write_text(json.dumps(out, separators=(',', ':')))
    print('IRs', len(irs), 'items', len(items), collections.Counter(i[4] for i in items))


if __name__ == '__main__': main()
