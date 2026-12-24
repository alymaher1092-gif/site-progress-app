import { PID } from './project.js';
// Tracking-sheet export: fills the team's own tracking workbook (Mourjan "Tracking sheet almourjan Civil") with the
// progress recorded in the app and gives back the same workbook: same tabs, columns, colours, formulas, slicers, charts.
// The workbook itself is not part of the app (this site is public): reviewers upload it once, it is kept in the private
// Supabase bucket "tracking-sheets", and a newer one replaces it at any time.
//
// Only site-input cells are written (Actual Start, Actual Finish, %, and the Buildings "Daily Activity date"), straight in
// the workbook's XML; every other cell is left as it is. Excel works the formulas out again when it opens the file.
export const TS_BUCKET = 'tracking-sheets';

// ---------- Zip (an .xlsx is a zip) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u => { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const pipe = async (u, stream) => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(stream)).arrayBuffer());

export function readZip(buf) {
  const u = new Uint8Array(buf), d = new DataView(u.buffer, u.byteOffset, u.byteLength);
  let e = u.length - 22;
  while (e >= 0 && d.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This is not an Excel .xlsx file');
  const files = new Map();
  for (let i = 0, p = d.getUint32(e + 16, true), n = d.getUint16(e + 10, true); i < n; i++) {
    const nl = d.getUint16(p + 28, true), at = d.getUint32(p + 42, true), size = d.getUint32(p + 20, true);
    const data = at + 30 + d.getUint16(at + 26, true) + d.getUint16(at + 28, true);
    files.set(new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl)), { method: d.getUint16(p + 10, true), crc: d.getUint32(p + 16, true), size: d.getUint32(p + 24, true), raw: u.subarray(data, data + size) });
    p += 46 + nl + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
  }
  return files;
}
const readText = async f => new TextDecoder().decode(f.method ? await pipe(f.raw, new DecompressionStream('deflate-raw')) : f.raw);
async function putText(files, name, s) {
  const u = new TextEncoder().encode(s);
  files.set(name, { method: 8, crc: crc32(u), size: u.length, raw: await pipe(u, new CompressionStream('deflate-raw')) });
}
function writeZip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, f] of files) {
    const nm = new TextEncoder().encode(name);
    const common = v => { v.setUint16(0, 20, true); v.setUint16(2, 0x800, true); v.setUint16(4, f.method, true); v.setUint32(6, 0x00210000, true); v.setUint32(10, f.crc, true); v.setUint32(14, f.raw.length, true); v.setUint32(18, f.size, true); v.setUint16(22, nm.length, true); };
    const h = new Uint8Array(30), hv = new DataView(h.buffer); hv.setUint32(0, 0x04034b50, true); common(new DataView(h.buffer, 4));
    const c = new Uint8Array(46), cv = new DataView(c.buffer); cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); common(new DataView(c.buffer, 6)); cv.setUint32(42, at, true);
    parts.push(h, nm, f.raw); dir.push(c, nm); at += 30 + nm.length + f.raw.length;
  }
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.size, true); ev.setUint16(10, files.size, true);
  ev.setUint32(12, dir.reduce((t, x) => t + x.length, 0), true); ev.setUint32(16, at, true);
  return new Blob([...parts, ...dir, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------- Workbook XML ----------
const unesc = s => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, x) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[x] ?? String.fromCodePoint(/^#x/i.test(x) ? parseInt(x.slice(2), 16) : Number(x.slice(1)))));
const texts = s => [...s.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unesc(m[1])).join('');
const colNo = c => { let n = 0; for (const x of c) n = n * 26 + x.charCodeAt(0) - 64; return n; };
const serial = d => Math.round(Date.parse(d + 'T00:00:00Z') / 86400000) + 25569;
const fromSerial = n => new Date((Math.floor(n) - 25569) * 86400000).toISOString().slice(0, 10);
const nrm = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const ROW = /<row r="(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
const CELL = /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

async function openBook(files) {
  if (!files.has('xl/workbook.xml')) throw new Error('This is not an Excel .xlsx file');
  const wb = await readText(files.get('xl/workbook.xml')), rels = await readText(files.get('xl/_rels/workbook.xml.rels'));
  const target = new Map([...rels.matchAll(/<Relationship\s[^>]*>/g)].map(m => [m[0].match(/\bId="([^"]+)"/)[1], m[0].match(/\bTarget="([^"]+)"/)[1]]));
  const sheets = [...wb.matchAll(/<sheet\s[^>]*>/g)].map(m => {
    const t = target.get(m[0].match(/r:id="([^"]+)"/)[1]);
    return { name: unesc(m[0].match(/\bname="([^"]+)"/)[1]), path: t.startsWith('/') ? t.slice(1) : 'xl/' + t };
  });
  const ss = files.has('xl/sharedStrings.xml') ? [...(await readText(files.get('xl/sharedStrings.xml'))).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map(m => texts(m[1] || '')) : [];
  const st = await readText(files.get('xl/styles.xml'));
  const custom = new Map([...st.matchAll(/<numFmt\s[^>]*>/g)].map(m => [m[0].match(/numFmtId="(\d+)"/)[1], unesc(m[0].match(/formatCode="([^"]*)"/)[1])]));
  const isDate = id => (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[ymdhs]/i.test((custom.get(String(id)) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').replace(/General/gi, ''));
  const dateStyle = [...(st.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0] || '').matchAll(/<xf\s[^>]*?>/g)].map(m => isDate(Number(m[0].match(/numFmtId="(\d+)"/)?.[1] || 0)));
  return { wb, rels, sheets, ss, dateStyle };
}
function cellValue(attrs, inner, ss) {
  if (!inner) return null;
  const t = attrs.match(/\bt="(\w+)"/)?.[1];
  if (t === 'inlineStr') return texts(inner);
  const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
  if (v == null || v === '') return null;
  return t === 's' ? ss[Number(v)] ?? null : t === 'str' || t === 'e' ? unesc(v) : Number(v);
}
function rowCells(inner, ss) {
  const o = new Map();
  for (const m of (inner || '').matchAll(CELL)) o.set(m[1], cellValue(m[2], m[3], ss));
  return o;
}

// The sheets that hold site input, found by their column titles (so a renamed tab or a moved column still works).
const LAYOUTS = [
  { kind: 'element', el: ['element id'], act: ['xer activity id', 'activity id'], s: ['actual start'], f: ['actual finish'], p: ['progress %', '% actual'] },
  { kind: 'activity', act: ['activity id_div', 'activity id'], s: ['(actual / expected)start'], f: ['(actual / expected)finish'], p: ['actual%'], day: ['daily activity date'] },
];
function findLayout(xml, ss) {
  let n = 0;
  for (const m of xml.matchAll(ROW)) {
    if (++n > 15) return null;
    const cells = [...rowCells(m[3], ss)].map(([c, v]) => [c, nrm(v)]);
    for (const L of LAYOUTS) {
      const col = {};
      // Buildings has two "Activity ID_DIV" columns: the last one holds the P6 ID.
      for (const k of Object.keys(L)) if (k !== 'kind') for (const t of L[k]) { const hit = cells.filter(([, v]) => v === t); if (hit.length) { col[k] = hit[hit.length - 1][0]; break; } }
      if (Object.keys(L).every(k => k === 'kind' || k === 'day' || col[k])) return { kind: L.kind, col, head: Number(m[1]) };
    }
  }
  return null;
}

// ---------- Progress for one row ----------
// The value a row should get, or null when the app has no update for it.
// ctx: { latest (Map from latestByActivity), stateFor(activity), acts (Map), net {byAct, byKey} }
function makeSource(ctx, used) {
  const dayOf = t => { const d = new Date(t); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const of = e => ({ p: Math.min(100, Number(e.pct_complete)), s: e.actual_start || null, f: e.actual_finish || null, at: e.recorded_at, day: dayOf(e.recorded_at) });
  // HRSG Oily / Storm: the sheet follows a whole zone in one row, the app its pipes and chambers one by one.
  const zones = new Map();
  const zone = el => {
    if (zones.has(el)) return zones.get(el);
    const m = String(el).match(/^(HRSG-1\d-(?:OILY|STOR))-\w+Zone(G1\d)-(LINES|MH-CH)$/);
    const list = m ? [...ctx.net.byKey.values()].filter(e => e.k.startsWith(`${m[1]}-${m[2]}-`) && e.t.startsWith('Pipe') === (m[3] === 'LINES')) : [];
    zones.set(el, list); return list;
  };
  return {
    element(act, el, now) {
      const k = `${act}|${el}`, e = ctx.latest.get(k);
      if (e) { used.add(k); return of(e); }
      const vs = [];
      for (const z of zone(el)) {
        const b = z.a.find(x => x[0] === act); if (!b) continue;
        const u = ctx.latest.get(`${act}|${z.k}`);
        if (u) used.add(`${act}|${z.k}`);
        vs.push(u ? of(u) : b[2] >= now.p ? { p: b[2], s: b[3], f: b[4], at: '' } : { ...now, at: '' }); // a piece without an update keeps the sheet's progress
      }
      const last = vs.map(v => v.at).sort().pop();
      if (!last) return null;
      const all = vs.every(v => v.p >= 100);
      return { p: vs.reduce((t, v) => t + v.p, 0) / vs.length, s: vs.map(v => v.s).filter(Boolean).sort()[0] || null, f: all ? vs.map(v => v.f).filter(Boolean).sort().pop() || null : null, at: last, day: dayOf(last) };
    },
    activity(act) {
      if (ctx.net.byAct.has(act)) { // a network activity that also has a line of its own: worked out from its elements
        const a = ctx.acts.get(act), st = a && ctx.stateFor(a, ctx.latest);
        return st?.upd ? { p: st.p, s: st.s, f: st.f, at: st.last.recorded_at, day: dayOf(st.last.recorded_at) } : null;
      }
      const e = ctx.latest.get(act);
      if (!e) return null;
      used.add(act); return of(e);
    },
  };
}

function fillSheet(xml, L, src, ss, dateStyle, savedAt, stat) {
  const { col, kind } = L, inputs = { s: col.s, f: col.f, p: col.p, day: col.day };
  // Usual style of each input column, for blank or wrongly formatted cells (a % shown as a time, for example).
  const usual = {};
  for (const [k, c] of Object.entries(inputs)) {
    if (!c) continue;
    const n = new Map();
    for (const m of xml.matchAll(new RegExp(`<c r="${c}(\\d+)"[^>]*? s="(\\d+)"`, 'g'))) if (Number(m[1]) > L.head && !!dateStyle[m[2]] === (k !== 'p')) n.set(m[2], (n.get(m[2]) || 0) + 1);
    usual[k] = [...n].sort((x, y) => y[1] - x[1])[0]?.[0];
  }
  const broken = new Set(); // shared formulas whose first cell gets a value
  let out = xml.replace(ROW, (row, r, attrs, inner) => {
    if (Number(r) <= L.head || !inner) return row;
    const v = rowCells(inner, ss), act = String(v.get(col.act) ?? '').trim();
    if (!act) return row;
    const num = x => typeof x === 'number' ? x : 0, date = x => typeof x === 'number' && x > 40000 && x < 60000 ? fromSerial(x) : null;
    const now = { p: Math.round(num(v.get(col.p)) * 1000) / 10, s: date(v.get(col.s)), f: date(v.get(col.f)) };
    const u = kind === 'element' ? src.element(act, String(v.get(col.el) ?? '').trim(), now) : src.activity(act);
    if (!u) return row;
    const p = Math.round(u.p * 10) / 10;
    // The sheet was saved after this update and is not behind it: the sheet stays as it is.
    if (savedAt && u.at < savedAt && (p < now.p - 0.05 || (Math.abs(p - now.p) <= 0.05 && (now.s || !u.s) && (now.f || !u.f)))) { stat[p < now.p - 0.05 ? 'kept' : 'same']++; return row; }
    const w = {};
    if (Math.abs(p - now.p) > 0.05 || v.get(col.p) == null) w.p = p / 100;
    if (u.s && u.s !== now.s) w.s = serial(u.s);
    if (u.f && u.f !== now.f) w.f = serial(u.f);
    const none = kind === 'activity' ? '-' : null; // how the sheet shows "no date"
    if (!u.f && p < 100 && now.p >= 100 && now.f) w.f = none;       // reopened
    if (p === 0 && !u.s && now.s && now.p > 0) { w.s = none; w.f = none; } // set back to not started
    if (!Object.keys(w).length) { stat.same++; return row; }
    if (col.day) w.day = serial(u.day);
    stat.filled++;
    let body = inner;
    for (const [k, val] of Object.entries(w)) {
      const c = inputs[k], re = new RegExp(`<c r="${c}${r}"([^>]*?)(?:/>|>([\\s\\S]*?)</c>)`), old = body.match(re);
      const f = old?.[2]?.match(/<f t="shared"[^>]*\bref="[^"]*"[^>]*\bsi="(\d+)"/); if (f) broken.add(f[1]);
      let s = old?.[1].match(/\bs="(\d+)"/)?.[1];
      if (s == null || (typeof val === 'number' && !!dateStyle[s] !== (k !== 'p'))) s = usual[k] ?? s;
      const cell = `<c r="${c}${r}"${s != null ? ` s="${s}"` : ''}${val == null ? '/>' : typeof val === 'string' ? ` t="inlineStr"><is><t>${val}</t></is></c>` : `><v>${val}</v></c>`}`;
      if (old) body = body.replace(re, () => cell);
      else { // the cell does not exist yet: put it in column order
        const next = [...body.matchAll(CELL)].find(m => colNo(m[1]) > colNo(c));
        body = next ? body.slice(0, next.index) + cell + body.slice(next.index) : body + cell;
      }
    }
    return `<row r="${r}"${attrs}>${body}</row>`;
  });
  for (const si of broken) out = out.replace(new RegExp(`<f t="shared"[^>]*\\bsi="${si}"[^>]*?(?:/>|>[^<]*</f>)`, 'g'), ''); // the other cells keep their value
  return out;
}

// Fills the workbook. Returns { blob, stat: { filled, same, kept, sheets, missing: [{ act, el }] } }.
export async function fillTracking(buf, ctx) {
  const files = readZip(buf), B = await openBook(files), used = new Set(), src = makeSource(ctx, used);
  const stat = { filled: 0, same: 0, kept: 0, sheets: [], missing: [] };
  const savedAt = files.has('docProps/core.xml') ? (await readText(files.get('docProps/core.xml'))).match(/<dcterms:modified[^>]*>([^<]+)</)?.[1] || '' : '';
  stat.savedAt = savedAt;
  const savedMs = Date.parse(savedAt) ? new Date(savedAt).toISOString() : '';
  for (const sh of B.sheets) {
    if (!files.has(sh.path)) continue;
    const xml = await readText(files.get(sh.path)), L = findLayout(xml.slice(0, 400000), B.ss);
    // Filters left on in the sheet hide rows the update may have filled: show every row again.
    const relPath = sh.path.replace(/([^/]+)$/, '_rels/$1.rels');
    const tables = files.has(relPath) ? [...(await readText(files.get(relPath))).matchAll(/Target="([^"]*tables\/[^"]+)"/g)].map(m => 'xl/' + m[1].replace(/^\.\.\/|^\/xl\//, '')) : [];
    let filtered = /<filterColumn/.test(xml);
    for (const t of tables) {
      const tx = await readText(files.get(t));
      if (!/<filterColumn/.test(tx)) continue;
      filtered = true;
      await putText(files, t, tx.replace(/<filterColumn[\s\S]*?<\/filterColumn>/g, ''));
    }
    let out = xml;
    if (L) { stat.sheets.push(sh.name); out = fillSheet(out, L, src, B.ss, B.dateStyle, savedMs, stat); }
    if (filtered) out = out.replace(/<filterColumn[\s\S]*?<\/filterColumn>/g, '').replace(/ filterMode="1"/, '').replace(/(<row [^>]*?) hidden="1"/g, '$1');
    if (out !== xml) await putText(files, sh.path, out);
  }
  if (!stat.sheets.length) throw new Error('No tracking tab was found in this file (Buildings, R.Activity Tracker, Element Activities)');
  for (const [k, e] of ctx.latest) if (!used.has(k) && !(e.element_id == null && ctx.net.byAct.has(e.activity_id))) stat.missing.push({ act: e.activity_id, el: e.element_id || '' });
  // Let Excel work everything out again when it opens the file; its stored calculation order no longer fits.
  const calc = B.wb.replace(/<calcPr[^>]*\/>/, m => m.replace(/ fullCalcOnLoad="[^"]*"/, '').replace('/>', ' fullCalcOnLoad="1"/>'));
  await putText(files, 'xl/workbook.xml', calc);
  if (files.delete('xl/calcChain.xml')) {
    await putText(files, 'xl/_rels/workbook.xml.rels', B.rels.replace(/<Relationship\s[^>]*calcChain[^>]*\/>/, ''));
    await putText(files, '[Content_Types].xml', (await readText(files.get('[Content_Types].xml'))).replace(/<Override\s[^>]*calcChain[^>]*\/>/, ''));
  }
  return { blob: writeZip(files), stat };
}
export async function checkWorkbook(buf) { // tab names that can be filled; throws when it is not a tracking sheet
  const files = readZip(buf), B = await openBook(files), names = [];
  for (const sh of B.sheets) if (files.has(sh.path) && findLayout((await readText(files.get(sh.path))).slice(0, 400000), B.ss)) names.push(sh.name);
  if (!names.length) throw new Error('No tracking tab was found in this file (Buildings, R.Activity Tracker, Element Activities)');
  return names;
}

// ---------- Stored workbook ----------
const safe = n => n.normalize('NFKD').replace(/[^\w .()-]+/g, '_').replace(/\s+/g, ' ').slice(-120);
const fail = (what, error) => { if (error) throw new Error(`${what}: ${error.message}`); };
async function stored(supa) { // newest first: [{ path, name, at }]
  const { data, error } = await supa.storage.from(TS_BUCKET).list(PID, { limit: 100 });
  fail('Could not read the stored tracking sheet', error);
  return (data || []).filter(f => /^\d+_/.test(f.name)).map(f => ({ path: `${PID}/${f.name}`, name: f.name.replace(/^\d+_/, ''), at: Number(f.name.match(/^\d+/)[0]) })).sort((x, y) => y.at - x.at);
}
async function store(supa, file) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Please choose the tracking sheet as an .xlsx file');
  const names = await checkWorkbook(await file.arrayBuffer());
  const { error } = await supa.storage.from(TS_BUCKET).upload(`${PID}/${Date.now()}_${safe(file.name)}`, file, { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', upsert: false });
  fail('Upload failed', error);
  const old = (await stored(supa)).slice(2); // keeps the one before, in case the new one is wrong
  if (old.length) await supa.storage.from(TS_BUCKET).remove(old.map(o => o.path));
  return names;
}

// ---------- Screen block, shared by the office page and the phone app ----------
export const trackingHtml = () => `<h3>Tracking sheet</h3>
  <div class="hint">Your own tracking sheet, with the same tabs, colours, formulas and charts, and the app's progress filled in. A newer site update replaces the sheet's value; a row the sheet already has ahead stays as it is. Uses the cut-off date and review choice of the P6 file.</div>
  <div class="hint" id="tsNow">Checking the stored sheet…</div>
  <button class="btn primary" id="tsGo" type="button" disabled>Download tracking sheet</button>
  <button class="btn" id="tsUp" type="button">Upload a newer sheet…</button>
  <input type="file" id="tsFile" accept=".xlsx" hidden>
  <div class="hint" id="tsInfo"></div>`;
// getCtx: async () => ({ latest, stateFor, acts, net, label }) with the newest progress.
export function bindTracking({ root, supa, getCtx }) {
  const $ = s => root.querySelector(s), info = $('#tsInfo'), go = $('#tsGo'), up = $('#tsUp');
  let cur = null;
  const show = async () => {
    try {
      cur = (await stored(supa))[0] || null;
      $('#tsNow').textContent = cur ? `Sheet in use: ${cur.name}, uploaded ${new Date(cur.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.` : 'No tracking sheet uploaded yet. Upload it once; after that the download always uses it.';
    } catch (e) { cur = null; $('#tsNow').textContent = navigator.onLine ? e.message : 'No internet. The tracking sheet is kept on the server.'; }
    go.disabled = !cur;
  };
  const busy = async fn => {
    go.disabled = up.disabled = true;
    try { await fn(); } catch (e) { info.textContent = e.message; } finally { up.disabled = false; go.disabled = !cur; }
  };
  up.onclick = () => $('#tsFile').click();
  $('#tsFile').onchange = ev => {
    const f = ev.target.files[0]; ev.target.value = '';
    if (f) busy(async () => { info.textContent = 'Checking and uploading…'; const n = await store(supa, f); await show(); info.textContent = `Uploaded. Progress will be filled in: ${n.map(x => x.trim()).join(', ')}.`; });
  };
  go.onclick = () => busy(async () => {
    info.textContent = 'Loading the tracking sheet and the newest progress…';
    const [file, ctx] = await Promise.all([supa.storage.from(TS_BUCKET).download(cur.path), getCtx()]);
    fail('Could not load the tracking sheet', file.error);
    info.textContent = 'Filling in the progress…';
    const { blob, stat } = await fillTracking(await file.data.arrayBuffer(), ctx);
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `${cur.name.replace(/\.xlsx$/i, '').replace(/ - app progress \d{4}-\d\d-\d\d$/, '')} - app progress ${ctx.label}.xlsx`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    const n = (x, w) => `${x.toLocaleString()} ${w}${x === 1 ? '' : 's'}`;
    info.textContent = `${n(stat.filled, 'row')} filled from the app. ${n(stat.same, 'row')} already matched${stat.kept ? `, ${n(stat.kept, 'row')} kept because the sheet is ahead` : ''}.`
      + (stat.missing.length ? ` ${n(stat.missing.length, 'update')} ${stat.missing.length === 1 ? 'has' : 'have'} no row in this sheet: ${stat.missing.slice(0, 5).map(m => m.act + (m.el ? ` (${m.el})` : '')).join(', ')}${stat.missing.length > 5 ? '…' : ''}.` : '')
      + ' If Excel opens it in Protected View, press Enable Editing so the formulas update.';
  });
  show();
}
