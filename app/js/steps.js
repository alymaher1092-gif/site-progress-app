// The same work step is written differently from one structure to the next in P6:
// "Excavation #ST10.Group G25-Manholes", "Excavation - Lube Oil Package-GT-11", "Excavation Works".
// stepOf() finds the step inside an activity name, so that several structures can be updated together.

// Words that say a piece of the name is the work itself, not the structure it is for.
const WORK = /exca?v|b(ac|ack)k?fil|form?w?ork|carpent|scaff?old|pour|curing|deshut|de-shut|rft|rebar|steel fix|polyeth|insulat|primer|bitum|waterproof|screed|epoxy|paint|plaster|bedding|asphalt|install|erection|embd|embed|repa|wire mesh|warn|pull|pipe|fix|water ?stop|leak|cover|clean|compact|test|works?\b|worrks|tiles|concrete|grout|dewater|construct|removal|ladder|base course|fabricat|marker/i;
const SURFACE = /^(horizontal|vertical) surface/i;
const TYPOS = [[/excavtion|excvation|excavation02/g, 'excavation'], [/scafold/g, 'scaffold'], [/carpentary/g, 'carpentry'], [/formork|form ?works?|\bfw\b/g, 'formwork'], [/horizntal/g, 'horizontal'],
  [/de-?shut+e?ring/g, 'deshuttering'], [/bacfill|backfill\b/g, 'backfilling'], [/backfillinging/g, 'backfilling'], [/embdded|embded|embeded/g, 'embedded'], [/repaire?\b|reparing/g, 'repair'],
  [/leakge/g, 'leakage'], [/warnning/g, 'warning'], [/petedstal/g, 'pedestal'], [/\bvr\.?\s*insulation/g, 'vertical insulation'], [/\bp\.\s?c\b\.?/g, 'pc'], [/\br\.\s?c\b\.?/g, 'rc'],
  [/foundations\b/g, 'foundation'], [/pedestals\b/g, 'pedestal'], [/walls\b/g, 'wall'], [/slabs\b/g, 'slab'], [/columns\b/g, 'column'], [/ducts\b/g, 'duct'], [/covers\b/g, 'cover'], [/girders\b/g, 'girder'], [/pre cast/g, 'precast']];
const FILLER = new Set(['for', 'the', 'and', 'of', 'works', 'work', 'worrks', 'concrete']);

const evenOut = label => TYPOS.reduce((s, [re, to]) => s.replace(re, to), label.toLowerCase());

export function stepOf(name) {
  const parts = String(name || '').replace(/\b(de|pre)-(?=\w)/gi, '$1').split(/\s*#\s*|\s*-\s*/).map(s => s.trim()).filter(Boolean);
  let n = 1;
  if (parts.length > 1 && (SURFACE.test(parts[1]) || !WORK.test(parts[0]))) n = 2; // "Duct - Excavation Works" keeps both
  const label = parts.slice(0, n).join(' - ').replace(/\s+/g, ' ').trim();
  let s = evenOut(label).replace(/(\d(?:st|nd|rd|th))\s+([a-z]+)/g, '$1$2'); // "1st stage, 2nd side" is not "2nd stage, 1st side"
  const w = new Set(s.split(/[^a-z0-9]+/).filter(x => x && !FILLER.has(x)));
  if (w.has('pc')) { w.delete('manholes'); if (!/^duct -/.test(s)) w.delete('duct'); }
  if (w.has('foundation')) { w.delete('horizontal'); w.delete('rc'); }
  if (w.has('pouring') && ['wall', 'slab', 'pedestal', 'column', 'girder'].some(x => w.has(x))) w.delete('rc');
  if (w.has('polyethylene')) for (const x of ['sheet', 'horizontal', 'surface']) w.delete(x);
  return { key: [...w].sort().join(' ') || s, label };
}

// Work types, in work order, for the list of activities on the site map. A step belongs to the first match in TESTS.
export const WORK_TYPES = ['Excavation', 'Dewatering', 'Piles', 'Bedding, gravel & compaction', 'Plain concrete (PC)', 'Insulation & polyethylene', 'Screed', 'Reinforcement (RFT)',
  'Formwork & scaffolding', 'Pouring concrete', 'Curing & repair', 'Other concrete works', 'Pipes, conduits & embedded items', 'Water stop & expansion joints', 'Anchors, rails & steel', 'Grout', 'Leakage test',
  'Backfilling', 'Warning tape & wire mesh', 'Precast & covers', 'Ladder', 'Block works', 'Paint & epoxy', 'Finishes', 'Roads & fences', 'Other'];
const TESTS = [['Ladder', /ladder/], ['Backfilling', /back ?fill/], ['Excavation', /exc+a?v|earth ?works?|levelling|demoli|trial pit|permit/], ['Dewatering', /dewater/], ['Piles', /\bpiles?\b/],
  ['Insulation & polyethylene', /insul|insua|insuu|waterproof|bitum|polyeth|flashing/], ['Paint & epoxy', /paint|epoxy/],
  ['Finishes', /floor|skir|walling|ceiling|til(es|ing)\b|plaster|granite|vinyl|door|office desk|handrail|finish(es|ing)/],
  ['Screed', /screed/], ['Bedding, gravel & compaction', /bedding|gravel|compact|geotextile|sand bag|soil replac/], ['Precast & covers', /precast|cover|grating|chequered/],
  ['Water stop & expansion joints', /water ?stop|expansion joint/], ['Warning tape & wire mesh', /warning|mesh/], ['Leakage test', /leakage/], ['Grout', /grout/], ['Plain concrete (PC)', /\bpc\b/],
  ['Reinforcement (RFT)', /\brft\b|rebar|steel fix/], ['Pouring concrete', /pouring/], ['Curing & repair', /curing/], ['Formwork & scaffolding', /form|\bfw\b|carpen|scaff|deshut|desmant/],
  ['Anchors, rails & steel', /anchor|caisson|rails|steel structure|embedded plates/], ['Pipes, conduits & embedded items', /pipe|conduit|embed|\bmep\b/], ['Block works', /block ?works/],
  ['Roads & fences', /asphalt|base course|road|fence/], ['Other concrete works', /\brc\b|slab|parapet/]];
export const workType = label => { const s = evenOut(label); return (TESTS.find(([, re]) => re.test(s)) || ['Other'])[0]; };
