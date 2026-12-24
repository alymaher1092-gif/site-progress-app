// Photo of a structure (building, manhole, duct bank, pipe...) with its name written on it: "Activity - Structure - Area".
// The camera photo and its label become one picture, saved to the phone and shared with the team at the next sync (photolist.js).
import { loadImage } from './photos.js';
import { saveFile } from './voicenote.js';
import { keepPhoto, photoFileName } from './photolist.js';
import { stepOf } from './steps.js';

const MAX_SIDE = 2400; // the phone's own copy is sharper than the one shared with the team
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const labelText = (activity, name, area) => [activity, name, area].map(x => String(x || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' - ');

function wrap(ctx, text, width) {
  const lines = [];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last !== undefined && ctx.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

// Draws the photo with a navy band under it, so nothing of the photo is covered: the text (three lines at most,
// longer text gets smaller), the date and time below it, and the logo on the right.
export function drawLabelled(canvas, img, w, h, { text, when, logo }) {
  const ctx = canvas.getContext('2d'), side = Math.min(w, h), pad = side * 0.035, rule = side * 0.008;
  const logoW = logo ? side * 0.21 : 0, logoH = logo ? logoW * logo.height / logo.width : 0, room = w - pad * 2 - (logo ? logoW + pad : 0);
  const font = size => `600 ${size}px Poppins, "Segoe UI", system-ui, sans-serif`;
  let size = side * 0.042, lines;
  for (;;) {
    ctx.font = font(size);
    lines = wrap(ctx, text, room);
    if ((lines.length <= 3 && lines.every(l => ctx.measureText(l).width <= room)) || size < side * 0.02) break;
    size *= 0.92;
  }
  const lh = size * 1.3, small = side * 0.029, inner = Math.max(lines.length * lh + small * 1.7, logoH), band = Math.round(rule + inner + pad * 1.6);
  canvas.width = w; canvas.height = h + band; // also clears the canvas and its settings
  ctx.drawImage(img, 0, 0, w, h);
  ctx.fillStyle = '#193459'; ctx.fillRect(0, h, w, band);
  ctx.fillStyle = '#a11731'; ctx.fillRect(0, h, w, rule);
  const top = h + rule + pad * 0.8;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillStyle = '#fff'; ctx.font = font(size);
  lines.forEach((l, i) => ctx.fillText(l, pad, top + lh * (i + 0.5)));
  ctx.fillStyle = '#c9d4e4'; ctx.font = `400 ${small}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillText(when, pad, top + lines.length * lh + small * 1.1);
  if (logo) ctx.drawImage(logo, w - pad - logoW, top + (inner - logoH) / 2, logoW, logoH);
}
const loadLogo = () => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = 'icons/logo-white.png'; });

// Opens the photo with its label. `activities` are the structure's P6 activity names, work still to do first.
export async function openPhotoLabel(file, { id, area, name, activities, toast, onKept }) {
  const img = await loadImage(file);
  await document.fonts?.load('600 40px Poppins').catch(() => {});
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale), logo = await loadLogo();
  const at = new Date().toISOString(), when = new Date(at).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const steps = [...new Map(activities.map(n => stepOf(n)).filter(s => s.label).map(s => [s.key, s.label])).values()];

  const d = document.createElement('dialog');
  d.className = 'sheet plabel';
  d.innerHTML = `<div class="head"><div style="flex:1"><h2>Photo of ${esc(name)}</h2><div class="hint">Saved on this phone, shared with the team when there is internet.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <form class="body" novalidate><div class="plpic"></div>
      ${steps.length ? `<label class="field">Activity<select id="plPick"><option value="">Choose from its activities</option>${steps.map(s => `<option>${esc(s)}</option>`).join('')}</select></label>` : ''}
      <label class="field"><span>${steps.length ? 'Or write it yourself' : 'Activity'} <span class="hint">optional</span></span><input type="text" id="plAct" maxlength="120" dir="auto" placeholder="e.g. Pouring RC Foundations"></label>
      <div class="savebar"><div class="err" role="alert"></div><button class="btn primary block" type="submit">⬇ Save photo</button></div></form>`;
  canvas.setAttribute('role', 'img');
  d.querySelector('.plpic').append(canvas);
  const act = d.querySelector('#plAct'), pick = d.querySelector('#plPick'), btn = d.querySelector('[type=submit]');
  const text = () => labelText(act.value, name, area);
  const draw = () => {
    drawLabelled(canvas, img, w, h, { text: text(), when, logo });
    canvas.setAttribute('aria-label', text());
  };
  const close = () => { if (confirm('Close without saving this photo?')) d.close(); };
  act.oninput = () => { if (pick) pick.value = ''; draw(); };
  if (pick) pick.onchange = () => { act.value = pick.value; draw(); };
  d.querySelector('.close').onclick = close;
  d.addEventListener('cancel', e => { if (e.target === d) { e.preventDefault(); close(); } });
  d.addEventListener('close', () => { d.remove(); img.close?.(); });
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.88));
      if (!blob) throw new Error('The photo could not be saved. Please try again.');
      const p = { id, name, area, activity: act.value.replace(/\s+/g, ' ').trim(), taken_at: at };
      // both at once: the iPhone share sheet has to open straight after the tap
      const [kept, onPhone] = await Promise.allSettled([keepPhoto(p, blob), saveFile(blob, photoFileName(p))]);
      if (kept.status === 'rejected') throw new Error('The photo could not be kept in the app. The phone may be out of space.');
      onKept();
      toast(onPhone.value ? 'Photo saved. The team sees it once it has uploaded.' : 'Kept in the app only. The team sees it once it has uploaded.');
      d.close();
    } catch (err) { d.querySelector('.err').textContent = err.message; }
    btn.disabled = false;
  };
  draw();
  document.body.append(d);
  d.showModal();
}
