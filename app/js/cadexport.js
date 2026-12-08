import { dataUrl, PROJECT } from './project.js';
// AutoCAD status drawing (DXF): one file with 7 layouts (buildings substructure / superstructure, raceways,
// oily, chemical, storm, sea water networks). The drawing itself is prepared by tools/cad_template.py;
// here each shape is put on the layer of its current status and the legend counts and date are filled in.
//
// o = { byId (Map id -> activity), net {byKey}, actPct(a) -> %, elPct(el, actId) -> %, dataDate, today }
const EXC = a => a.t === 'Excavation' && !/screed/i.test(a.n);
// Yanbu activities carry the P6 element code (a.e): its RC pours are split into foundations / walls / slabs by element.
const PC = a => a.t === 'PC Concrete' || a.t === 'Pc -Pouring';
const SCR = a => /screed/i.test(a.n);
const RCF = a => a.e != null ? a.t === 'RC -Pouring' && /raft|trench|duct bank/i.test(a.e) : a.t === 'RC-Foundation';
const WALL = a => a.e != null ? a.t === 'RC -Pouring' && /pedestal|wall|column/i.test(a.e) : a.t === 'RC-Wall/Pedestal' || a.t === 'Girder' || a.t === 'Precast';
const SLAB = a => a.e != null ? a.t === 'RC -Pouring' && /slab|sog/i.test(a.e) : a.t === 'RC -Slab';
const done = g => g.length > 0 && g.every(x => x.p >= 99.9);
const started = g => g.some(x => x.p > 0);

// Substructure / pits: grey -> red (excavation complete) -> cyan (PC started) -> yellow (after screed) -> green (concrete complete)
function subStatus(list, structureAllConcrete) {
  const pick = f => list.filter(x => f(x.a));
  const exc = pick(EXC), pc = pick(PC), scr = pick(SCR);
  const conc = pick(structureAllConcrete ? a => RCF(a) || WALL(a) || SLAB(a) : RCF);
  if (!exc.length && !pc.length && !conc.length) return null;
  if (conc.length ? done(conc) : done(pc) && (!scr.length || done(scr))) return 'GREEN';
  if (pc.length && (scr.length ? done(scr) : done(pc))) return 'YELLOW';
  if (started(pc) || started(scr) || started(conc)) return pc.length ? 'CYAN' : 'YELLOW';
  if (exc.length && done(exc)) return 'RED';
  return 'GREY';
}
function supStatus(list) {
  const pick = f => list.filter(x => f(x.a));
  const walls = pick(WALL), slabs = pick(SLAB), rcf = pick(RCF);
  if (!walls.length && !slabs.length) return null;
  if (done([...walls, ...slabs])) return 'GREEN';
  if (started(slabs)) return 'YELLOW';
  if (started(walls)) return 'CYAN';
  if (!rcf.length || done(rcf)) return 'RED';
  return 'GREY';
}
// Pipes / duct banks: grey, red (excavation), yellow (in progress), green (completed)
function lineStatus(list) {
  if (!list.length) return null;
  if (done(list)) return 'GREEN';
  if (list.some(x => !EXC(x.a) && x.p > 0)) return 'YELLOW';
  if (list.some(x => EXC(x.a) && x.p > 0)) return 'RED';
  return 'GREY';
}

export async function exportCad(o) {
  const [tpl, meta] = await Promise.all([
    fetch(dataUrl('cad-template.dxf')).then(r => { if (!r.ok) throw new Error('Drawing template not found'); return r.text(); }),
    fetch(dataUrl('cad-items.json')).then(r => r.json()),
  ]);
  const counts = {};
  const layerFor = meta.items.map(([theme, kind, ref]) => {
    let list = [], st;
    if (kind === 'b' || kind === 'nl' || kind === 'ns') {
      list = ref.map(id => o.byId.get(id)).filter(Boolean).map(a => ({ a, p: o.actPct(a) }));
      // nl / ns: a network kept as plain activities (Yanbu): its pipes / chambers take the network's status
      st = kind === 'nl' ? lineStatus(list) : kind === 'ns' ? (subStatus(list, true) || lineStatus(list)) : theme === 'BSUB' ? subStatus(list, false) : supStatus(list);
    } else {
      const el = o.net.byKey.get(ref);
      list = el ? el.a.map(x => o.byId.get(x[0])).filter(Boolean).map(a => ({ a, p: o.elPct(el, a.id) })) : [];
      st = kind === 'l' ? lineStatus(list) : subStatus(list, true);
    }
    if (!st) return 'NOT-APPLICABLE';
    const k = `${theme}:${kind === 'l' || kind === 'nl' ? 'L' : 'S'}:${st}`;
    counts[k] = (counts[k] || 0) + 1;
    return `${theme}-${st}`;
  });
  const lines = tpl.split(/\r?\n/);
  for (let i = 0; i < lines.length - 1; i += 2) {
    if (lines[i].trim() === '8' && lines[i + 1][0] === 'Q') { const n = Number(lines[i + 1].slice(1)); if (layerFor[n]) lines[i + 1] = layerFor[n]; }
  }
  const fmt = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
  let out = lines.join('\r\n')
    .replace(/#N:(\w+):(\w):(\w+)#/g, (_, t, k, s) => String(counts[`${t}:${k}:${s}`] || 0))
    .replace(/#DATE#/g, fmt(o.today)).replace(/#P6DATE#/g, fmt(o.dataDate)).replace(/#SCALE#/g, String(meta.scale));
  const blob = new Blob([out], { type: 'application/dxf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `${PROJECT.name} site status ${o.today}.dxf`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return counts;
}
