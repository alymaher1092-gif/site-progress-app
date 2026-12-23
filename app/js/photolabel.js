// Photo of a building with its name written on it: "Area - Building - Activity".
// The camera photo and its label become one picture, saved to the phone. Nothing is uploaded.
import { loadImage } from './photos.js';
import { saveFile, voiceFileName } from './voicenote.js';
import { stepOf } from './steps.js';

const MAX_SIDE = 2400; // stays on the phone, so it can be sharper than the photos sent with updates
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const labelText = (area, building, activity) => [area, building, activity].map(x => String(x || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' - ');

function wrap(ctx, text, width) {
  const lines = [];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last !== undefined && ctx.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

// Navy band along the bottom of the photo with a crimson line on top, white text. Three lines at most: longer text gets smaller.
export function drawLabel(ctx, w, h, text) {
  const side = Math.min(w, h), pad = side * 0.035;
  let size = side * 0.046, lines;
  for (;;) {
    ctx.font = `600 ${size}px Poppins, "Segoe UI", system-ui, sans-serif`;
    lines = wrap(ctx, text, w - pad * 2);
    if ((lines.length <= 3 && lines.every(l => ctx.measureText(l).width <= w - pad * 2)) || size < side * 0.02) break;
    size *= 0.92;
  }
  const lh = size * 1.32, band = lines.length * lh + pad * 1.5, rule = side * 0.008;
  ctx.fillStyle = 'rgba(25,52,89,.88)'; ctx.fillRect(0, h - band, w, band);
  ctx.fillStyle = '#a11731'; ctx.fillRect(0, h - band - rule, w, rule);
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  lines.forEach((l, i) => ctx.fillText(l, pad, h - band + pad * 0.75 + lh * (i + 0.5)));
}

// Opens the photo with its label. `activities` are the building's P6 activity names, work still to do first.
export async function openPhotoLabel(file, { area, building, activities, toast }) {
  const img = await loadImage(file);
  await document.fonts?.load('600 40px Poppins').catch(() => {});
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d'), at = new Date().toISOString();
  const steps = [...new Map(activities.map(n => stepOf(n)).filter(s => s.label).map(s => [s.key, s.label])).values()];

  const d = document.createElement('dialog');
  d.className = 'sheet plabel';
  d.innerHTML = `<div class="head"><div style="flex:1"><h2>Photo of ${esc(building)}</h2><div class="hint">The text is written on the photo.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <form class="body" novalidate><div class="plpic"></div>
      ${steps.length ? `<label class="field">Activity<select id="plPick"><option value="">Choose from this building's activities</option>${steps.map(s => `<option>${esc(s)}</option>`).join('')}</select></label>` : ''}
      <label class="field"><span>${steps.length ? 'Or write it yourself' : 'Activity'} <span class="hint">optional</span></span><input type="text" id="plAct" maxlength="120" dir="auto" placeholder="e.g. Pouring RC Foundations"></label>
      <div class="savebar"><div class="err" role="alert"></div><button class="btn primary block" type="submit">⬇ Save photo to phone</button></div></form>`;
  canvas.setAttribute('role', 'img');
  d.querySelector('.plpic').append(canvas);
  const act = d.querySelector('#plAct'), pick = d.querySelector('#plPick'), btn = d.querySelector('[type=submit]');
  let saved = null; // the text of the picture last saved
  const text = () => labelText(area, building, act.value);
  const draw = () => {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    drawLabel(ctx, canvas.width, canvas.height, text());
    canvas.setAttribute('aria-label', text());
  };
  const close = () => { if (saved === text() || confirm('Close without saving this photo?')) d.close(); };
  act.oninput = () => { if (pick) pick.value = ''; draw(); };
  if (pick) pick.onchange = () => { act.value = pick.value; draw(); };
  d.querySelector('.close').onclick = close;
  d.addEventListener('cancel', e => { if (e.target === d) { e.preventDefault(); close(); } });
  d.addEventListener('close', () => { d.remove(); img.close?.(); });
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const label = text(), blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.88));
      if (!blob) throw new Error('The photo could not be saved. Please try again.');
      if (await saveFile(blob, voiceFileName(label, at, '').replace(/\.\w+$/, '.jpg'))) { saved = label; toast('Photo saved.'); d.close(); }
    } catch (err) { d.querySelector('.err').textContent = err.message; }
    btn.disabled = false;
  };
  draw();
  document.body.append(d);
  d.showModal();
}
