// Voice input: speak the progress instead of typing it (English).
// Uses the browser's speech recognition (Chrome on Android, Safari on iPhone). On most phones the
// speech is turned into text by Google / Apple servers, so it needs a signal; everything else works offline.
import { supa, isConfigured } from './sync.js';
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// iPhone app opened from the home-screen icon: Apple's speech recognition is not available there, so the app
// records the voice itself and the AI service (voice-progress function) writes it out.
const IOS_APP = navigator.standalone === true || (/iPhone|iPad/.test(navigator.userAgent) && matchMedia('(display-mode: standalone)').matches);
const CAN_RECORD = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
// The mic button is always shown: where the phone's speech service cannot be used from the app (iPhone apps
// added to the home screen often refuse it), a text box opens instead and the keyboard's own dictation mic works there.
export const voiceSupported = true;

// Fallback: a small box to type or dictate (keyboard mic) the sentence. Resolves with [text] or null.
const VT_CSS = `.sheet.vtype { margin: 10vh auto auto; border-radius: 16px; width: calc(100% - 24px); max-width: 520px; }
.sheet.vtype h2 { font-size: 17px; margin: 0; }
.sheet.vtype textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 16px; padding: 10px; border: 1px solid var(--line); border-radius: 10px; background: var(--card); color: var(--ink); }`;
function typeInstead(lang, reason) {
  const ar = lang.startsWith('ar');
  if (!document.getElementById('vtCss')) document.head.insertAdjacentHTML('beforeend', `<style id="vtCss">${VT_CSS}</style>`);
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'sheet vtype';
    d.innerHTML = `<form method="dialog" class="body" ${ar ? 'dir="rtl"' : ''}>
      <h2>${ar ? 'اكتب أو أملِ التقدم' : 'Say or type the progress'}</h2>
      <div class="hint">${reason ? reason + ' ' : ''}${ar ? 'اضغط على الميكروفون في لوحة المفاتيح وتكلم، ثم اضغط متابعة.' : 'Tap the microphone on the keyboard and speak, then tap Continue.'}</div>
      <textarea id="vtText" rows="3" ${ar ? 'lang="ar"' : ''} placeholder="${ar ? 'مثال: الحفر خلص امبارح والنظافة ٥٠٪' : 'e.g. excavation finished yesterday, PC 50 percent'}"></textarea>
      <div class="two"><button class="btn" value="cancel" type="submit">${ar ? 'إلغاء' : 'Cancel'}</button><button class="btn primary" value="ok" type="submit">${ar ? 'متابعة' : 'Continue'}</button></div>
    </form>`;
    document.body.appendChild(d);
    const ta = d.querySelector('#vtText');
    d.addEventListener('close', () => { const t = ta.value.trim(); d.remove(); resolve(d.returnValue === 'ok' && t ? [t.toLowerCase()] : null); });
    d.showModal(); setTimeout(() => ta.focus(), 50);
  });
}

// Longest recording for speaking progress. 5 minutes at 32 kbit/s is about 1.2 MB.
export const MAX_REC_SECONDS = 300;
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

// Record from the microphone until the user taps Done (pauses do not stop it), send it to the AI to be written out.
// If the AI does not answer, the recording is kept in the box so it can be sent again.
// Resolves with [text], null when cancelled, or with the keyboard box when recording or the AI is not possible.
async function recordAndTranscribe(lang) {
  const ar = lang.startsWith('ar');
  if (!CAN_RECORD) return typeInstead(lang, '');
  if (!isConfigured || !navigator.onLine) return typeInstead(lang, ar ? 'لا توجد إشارة.' : 'No signal for the AI service.');
  const { data: ses } = await supa.auth.getSession();
  if (!ses?.session) return typeInstead(lang, ar ? 'سجّل الدخول أولاً.' : 'Sign in first to use the AI voice.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { return typeInstead(lang, ar ? 'الميكروفون غير مسموح للتطبيق.' : 'The microphone is not allowed for this app (phone Settings › Safari or the app).'); }
  if (!document.getElementById('vtCss')) document.head.insertAdjacentHTML('beforeend', `<style id="vtCss">${VT_CSS}</style>`);
  const d = document.createElement('dialog');
  d.className = 'sheet vtype';
  d.addEventListener('cancel', e => e.preventDefault()); // the back button must not lose a recording
  document.body.appendChild(d);
  // Shows a box and resolves with the value of the button tapped.
  const box = (title, info, buttons) => {
    d.innerHTML = `<form method="dialog" class="body" ${ar ? 'dir="rtl"' : ''}><h2>${title}</h2>${info}
      <div class="two">${buttons.map(([v, l, main]) => `<button class="btn${main ? ' primary' : ''}" value="${v}" type="submit">${l}</button>`).join('')}</div></form>`;
    d.returnValue = '';
    if (!d.open) d.showModal();
    return new Promise(r => d.addEventListener('close', () => r(d.returnValue), { once: true }));
  };
  let blob, lock = null, tick;
  try {
    // AAC first (iPhone and most Android phones); plain audio/mp4 can hold Opus in Chrome, which the AI may not read
    const mime = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
    const chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const stopped = new Promise(r => { rec.onstop = r; rec.onerror = r; });
    rec.start(1000);
    const t0 = Date.now();
    const closed = box(`🎙 ${ar ? 'تكلم الآن…' : 'Recording… speak now'}`,
      `<div class="vtime"><i></i><b id="vrSec">0:00</b> <span class="hint">${ar ? 'من' : 'of'} ${mmss(MAX_REC_SECONDS)}</span></div>
      <div class="hint">${ar ? 'خذ وقتك، التوقف عن الكلام لا ينهي التسجيل. اضغط تم عند الانتهاء.' : 'Take your time: pausing does not stop the recording. Tap Done when you finish.'}</div>`,
      [['cancel', ar ? 'إلغاء' : 'Cancel'], ['ok', ar ? 'تم' : 'Done', true]]);
    tick = setInterval(() => { const n = Math.min(MAX_REC_SECONDS, (Date.now() - t0) / 1000); d.querySelector('#vrSec').textContent = mmss(n); if (n >= MAX_REC_SECONDS) d.close('ok'); }, 250);
    navigator.wakeLock?.request('screen').then(l => { if (tick) lock = l; else l.release(); }).catch(() => { /* the screen may switch off by itself */ });
    // a phone call can stop the recording: keep what was said until then
    const how = await Promise.race([closed, stopped.then(() => 'ok')]);
    clearInterval(tick); tick = null;
    if (rec.state !== 'inactive') { rec.stop(); await stopped; }
    if (how !== 'ok') { d.remove(); return null; }
    blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/mp4' });
  } catch {
    d.remove(); return typeInstead(lang, ar ? 'تعذر التسجيل.' : 'Recording failed.');
  } finally {
    clearInterval(tick); tick = null; lock?.release().catch(() => { /* already released */ });
    stream.getTracks().forEach(t => t.stop());
  }
  if (d.open) d.close();
  const nothing = () => new Error(ar ? 'لم يُسمع شيء.' : 'Nothing heard. Tap the mic and speak.');
  if (!blob.size) { d.remove(); throw nothing(); }
  const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
  for (;;) {
    box(ar ? 'جارٍ كتابة ما قلته…' : 'Writing out what you said…', '', []);
    let data = null, error = null;
    try { ({ data, error } = await supa.functions.invoke('voice-progress', { body: { audio: b64, mime: blob.type, lang } })); } catch (e) { error = e; }
    await new Promise(r => { d.addEventListener('close', r, { once: true }); d.close(); });
    if (!error) {
      d.remove();
      const text = String(data?.text || '').trim();
      if (!text) throw nothing();
      return [text.toLowerCase()];
    }
    const reason = error.context?.status === 429 ? (ar ? 'انتهى الحد المجاني للذكاء الاصطناعي حالياً.' : 'The AI free limit is used up for now.') : (ar ? 'لم تستجب خدمة الذكاء الاصطناعي.' : 'The AI service did not answer.');
    const next = await box(ar ? 'لم يُرسل التسجيل' : 'Your recording was not written out',
      `<div class="hint">${reason} ${ar ? 'التسجيل ما زال محفوظاً هنا.' : 'The recording is still here, so you can send it again.'}</div>`,
      [['type', ar ? 'اكتب بدلاً من ذلك' : 'Type instead'], ['again', ar ? 'أرسل مرة أخرى' : 'Send again', true]]);
    if (next !== 'again') { d.remove(); return typeInstead(lang, ''); }
  }
}

// Listen once; resolves with the best few transcripts (lower case), the text the AI wrote out from a
// recording, or the typed text from the keyboard box.
// long: a whole building is being described. The phone's speech service stops at the first pause, so the app
// records by itself until the user taps Done.
export function listen({ onState, lang = 'en-US', long = false } = {}) {
  if (!SR || IOS_APP || long) return recordAndTranscribe(lang);
  return new Promise((resolve, reject) => {
    if (!navigator.onLine) return reject(new Error('Voice input needs a signal on most phones. Type it in, or try again when online.'));
    const r = new SR();
    r.lang = lang; r.interimResults = false; r.maxAlternatives = 3; r.continuous = false;
    let got = null, done = false, heardAudio = false;
    const finish = f => { if (done) return; done = true; clearTimeout(tmr); onState?.('idle'); f(); };
    const fallback = () => finish(() => { try { r.abort(); } catch { /* already stopped */ } recordAndTranscribe(lang).then(resolve, reject); });
    // Some phones never start the speech service from an installed app: no sound event within 5 s means it is not coming.
    const tmr = setTimeout(() => { if (!heardAudio && !got) fallback('The phone did not start listening.'); }, 5000);
    r.onaudiostart = r.onstart = () => { heardAudio = true; };
    r.onresult = e => { got = [...e.results[0]].map(x => x.transcript.toLowerCase().trim()).filter(Boolean); };
    r.onerror = e => {
      if (e.error === 'service-not-allowed' || e.error === 'language-not-supported' || e.error === 'audio-capture') return fallback('The phone\'s speech service is not available to the app.');
      if (e.error === 'not-allowed') return fallback('The microphone is not allowed for this app (phone Settings).');
      finish(() => reject(new Error(e.error === 'no-speech' ? 'Nothing heard. Tap the mic and speak.' : e.error === 'network' ? 'Voice input needs a signal.' : e.error === 'aborted' ? 'Voice input stopped.' : 'Voice input failed: ' + e.error)));
    };
    r.onend = () => finish(() => got?.length ? resolve(got) : reject(new Error('Nothing heard. Tap the mic and speak.')));
    onState?.('listening');
    try { r.start(); } catch { fallback('The phone did not start listening.'); }
  });
}

// ---- parsing ----
const SMALL = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
  thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// "seventy five" -> "75", "one hundred" -> "100", "twenty first" -> "21st"
export function wordsToDigits(t) {
  t = t.replace(/-/g, ' ').replace(/\bhalf\b/g, '50').replace(/\bquarter\b/g, '25');
  t = t.replace(/\b(twenty|thirty)\s+(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b/g, (_, a, b) => `${TENS[a] + ORD[b]}th`);
  t = t.replace(new RegExp(`\\b(${Object.keys(ORD).join('|')})\\b`, 'g'), m => `${ORD[m]}th`);
  t = t.replace(/\b(one\s+)?hundred\b/g, '100');
  t = t.replace(new RegExp(`\\b(${Object.keys(TENS).join('|')})(?:\\s+(${Object.keys(SMALL).filter(k => SMALL[k] > 0 && SMALL[k] < 10).join('|')}))?\\b`, 'g'),
    (_, a, b) => String(TENS[a] + (b ? SMALL[b] : 0)));
  t = t.replace(new RegExp(`\\b(${Object.keys(SMALL).join('|')})\\b`, 'g'), m => String(SMALL[m]));
  return t.replace(/(\d+)\s*(st|nd|rd|th)\b/g, '$1');
}

const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// A date phrase -> YYYY-MM-DD (never in the future: a day/month without a year is taken as the latest one not after today).
export function parseDate(t, today) {
  const T = new Date(today + 'T00:00:00');
  const back = n => { const d = new Date(T); d.setDate(d.getDate() - n); return iso(d); };
  if (/\bday before yesterday\b/.test(t)) return back(2);
  if (/\byesterday\b/.test(t)) return back(1);
  if (/\btoday\b|\bnow\b/.test(t)) return today;
  let m = t.match(/\b(\d+)\s+days?\s+ago\b/); if (m) return back(Number(m[1]));
  if (/\blast week\b/.test(t)) return back(7);
  m = t.match(new RegExp(`\\b(?:last\\s+|on\\s+)?(${DAYS.join('|')})\\b`));
  if (m) { const diff = (T.getDay() - DAYS.indexOf(m[1]) + 7) % 7 || 7; return back(diff); }
  const mon = `(${MONTHS.join('|')}|${MONTHS.map(x => x.slice(0, 3)).join('|')})`;
  m = t.match(new RegExp(`\\b(\\d{1,2})\\s+(?:of\\s+)?${mon}\\b`)) || t.match(new RegExp(`\\b${mon}\\s+(?:the\\s+)?(\\d{1,2})\\b`));
  if (m) {
    const [day, name] = /\d/.test(m[1]) ? [Number(m[1]), m[2]] : [Number(m[2]), m[1]];
    const mi = MONTHS.findIndex(x => x.startsWith(name.slice(0, 3)));
    let d = new Date(T.getFullYear(), mi, day);
    if (d > T) d = new Date(T.getFullYear() - 1, mi, day);
    return iso(d);
  }
  m = t.match(/\b(?:on\s+the|on|the)\s+(\d{1,2})\b(?!\s*(?:percent|%|days?))/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31) { // "on the 3rd" = this month, else last month
    let d = new Date(T.getFullYear(), T.getMonth(), Number(m[1]));
    if (d > T) d = new Date(T.getFullYear(), T.getMonth() - 1, Number(m[1]));
    return iso(d);
  }
  return null;
}

// Whole sentence -> { pct, start, finish, note, rest }. rest = words left over (used to find the activity or element).
export function parseProgress(text, today) {
  let t = ' ' + wordsToDigits(text.toLowerCase()).replace(/[,.]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const out = { pct: null, start: null, finish: null, note: null, rest: '' };
  let m = t.match(/\b(?:note|remark|comment)s?\b:?\s*(.*)$/);
  if (m) { out.note = m[1].trim(); t = t.slice(0, m.index); }
  m = t.match(/(\d+(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)/);
  if (m) { out.pct = Math.min(100, Number(m[1])); t = t.replace(m[0], ' '); }
  // split into the part about starting and the part about finishing
  const sIdx = t.search(/\bstart(?:ed|s|ing)?\b|\bbegan\b|\bcommenced\b/);
  const fIdx = t.search(/\bfinish(?:ed|es)?\b|\bcomplet(?:ed|e)\b|\bdone\b|\bended\b/);
  const segment = (i, other) => t.slice(i, other > i ? other : undefined);
  if (sIdx >= 0) { out.start = parseDate(segment(sIdx, fIdx), today) || today; }
  if (fIdx >= 0) {
    const seg = segment(fIdx, sIdx);
    // "fully complete", "finished yesterday", "completed" (no date = today); "50% complete" keeps the %
    if (out.pct == null || out.pct >= 100) { out.finish = parseDate(seg, today) || today; out.pct = 100; }
  }
  if (out.pct > 0 && out.pct < 100 && out.finish) out.finish = null;
  const mon = `(?:${MONTHS.join('|')}|${MONTHS.map(x => x.slice(0, 3)).join('|')})`;
  t = t.replace(new RegExp(`\\b\\d{1,2}\\s+(?:of\\s+)?${mon}\\b|\\b${mon}\\s+(?:the\\s+)?\\d{1,2}\\b`, 'g'), ' ')
    .replace(/\b(?:on\s+the|on|the)\s+\d{1,2}\b|\b\d+\s+days?\s+ago\b|\bfully\b/g, ' ');
  out.rest = t.replace(/\b(?:start(?:ed|s|ing)?|began|commenced|finish(?:ed|es)?|complet(?:ed|e)|done|ended|today|yesterday|day before|days? ago|last week|on|the|of|at|is|was|and|it|progress|percent|set|to|for|activity|element|(?:last\s+)?(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b/g, ' ')
    .replace(new RegExp(`\\b(\\d{1,2}\\s+)?(${MONTHS.join('|')})\\b`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  return out;
}

// ---- Arabic -> the English words the parser understands ----
const AR = [
  [/قبل\s+(امبارح|إمبارح|أمس|امس)/g, ' day before yesterday '],
  [/(امبارح|إمبارح|أمس|امس|البارح|البارحة)/g, ' yesterday '],
  [/(النهارده|النهاردة|انهارده|اليوم|الحين|دلوقتي)/g, ' today '],
  [/(في|ف|بال)\s*(المية|الميه|المائة|المئة|مية|ميه|مائة|مئة)/g, ' percent '],
  [/(بالمية|بالميه|بالمائة|بالمئة|٪)/g, ' percent '],
  [/(^|\s)(ربع)(?=\s|$)/g, '$1 25 percent '], [/(^|\s)(نص|نصف|النص|النصف)(?=\s|$)/g, '$1 50 percent '],
  [/(^|\s)(بالكامل|كامل|كله|كلها)(?=\s|$)/g, '$1 finished '],
  [/(^|\s)(مية|ميه|مائة|مئة)(?=\s|$)/g, '$1 100 '],
  [/(تسعين)/g, ' 90 '], [/(ثمانين|تمانين)/g, ' 80 '], [/(سبعين)/g, ' 70 '], [/(ستين)/g, ' 60 '], [/(خمسين)/g, ' 50 '],
  [/(اربعين|أربعين)/g, ' 40 '], [/(ثلاثين|تلاتين)/g, ' 30 '], [/(عشرين)/g, ' 20 '], [/(عشره|عشرة)/g, ' 10 '], [/(^|\s)(خمسه|خمسة)(?=\s|$)/g, '$1 5 '],
  [/(^|\s)(خلص|خلصنا|خلصت|خلصوا|خلاص|انتهى|انتهينا|انتهت|اكتمل|اكتملت|تم|خالص|مخلص|منتهي)(?=\s|$)/g, '$1 finished '],
  [/(^|\s)(بدأ|بدا|بدأنا|بدانا|بدينا|ابتدى|ابتدينا|بدأت|بدات|بدينا في|شغالين|شغال|ماشي)(?=\s|$)/g, '$1 started '],
  [/(^|\s)(ملاحظه|ملاحظة)(?=\s|$)/g, '$1 note '],
];
const AR_WORDS = { حفر: 'excavation', ردم: 'backfilling', دك: 'compaction', خرسانه: 'concrete', خرسانة: 'concrete', صب: 'concrete', نظافه: 'blinding', نظافة: 'blinding',
  حديد: 'rebar', تسليح: 'reinforcement', شده: 'formwork', شدة: 'formwork', طوبار: 'formwork', عزل: 'waterproofing', قواعد: 'footing', قاعده: 'footing', قاعدة: 'footing',
  ميدات: 'beam', ميده: 'beam', ميدة: 'beam', اعمده: 'column', أعمدة: 'column', اعمدة: 'column', عواميد: 'column', عمود: 'column', بلاطه: 'slab', بلاطة: 'slab', سقف: 'roof',
  حوائط: 'wall', جدران: 'wall', حيطان: 'wall', بلوك: 'block', مباني: 'block', لياسه: 'plaster', لياسة: 'plaster', محاره: 'plaster', دهان: 'paint', بلاط: 'tiling',
  ارضيات: 'floor', أرضيات: 'floor', مواسير: 'pipe', ماسوره: 'pipe', غرف: 'manhole', غرفة: 'chamber', تفتيش: 'manhole', بيارة: 'sump', بياره: 'sump', اساسات: 'foundation', أساسات: 'foundation',
  ارضية: 'floor', خوازيق: 'pile', ردميات: 'backfilling', تسويه: 'grading', تسوية: 'grading', عازل: 'waterproofing', بيتومين: 'bitumen', انكور: 'anchor', مسامير: 'anchor', جراوت: 'grout',
  عمال: '', الشغل: '', شغل: '' };
const ARDIG = '٠١٢٣٤٥٦٧٨٩';
export function arabicToEnglish(t) {
  t = t.replace(/[٠-٩]/g, d => String(ARDIG.indexOf(d))).replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا');
  t = t.replace(/(^|\s)و(?=[؀-ۿ])/g, '$1 and ');   // "والردم" -> "and الردم"
  for (const [re, en] of AR) t = t.replace(re, en);
  return t.replace(/[؀-ۿ]+/g, w => { const x = w.replace(/^(بال|وال|ال|لل)/, ''); return AR_WORDS[w] ?? AR_WORDS[x] ?? AR_WORDS[x.replace(/ات$|ه$|ة$/, '')] ?? w; });
}

// Building level (keyword rules, used when the AI service is not available): split the speech into phrases,
// read the progress in each and apply it to the building's activities whose name or trade has the phrase's words.
export function parseBuilding(text, acts, today) {
  const t = arabicToEnglish(text.toLowerCase());
  const clauses = t.split(/,|،|;|؛|\.(?!\d)|\band\b|\bthen\b|\balso\b/).map(x => x.trim()).filter(Boolean);
  const updates = new Map(), unclear = [];
  const STOP = new Set(['the', 'all', 'for', 'with', 'work', 'works', 'this', 'that', 'building', 'percent', 'are', 'has', 'have', 'been', 'yesterday', 'today', 'ago', 'days', 'from', 'about']);
  for (const c of clauses) {
    const p = parseProgress(c, today);
    if (p.pct == null && !p.start && !p.finish) { if (/[a-z؀-ۿ]{3}/.test(c)) unclear.push(c); continue; }
    const words = p.rest.split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
    if (!words.length) { unclear.push(c); continue; }
    const score = a => { const hay = `${a.n} ${a.t || ''} ${a.w || ''}`.toLowerCase(); return words.filter(w => hay.includes(w) || (w.length >= 5 && hay.includes(w.slice(0, 5)))).length; };
    const scored = acts.map(a => [a, score(a)]).filter(([, s]) => s > 0);
    const top = Math.max(0, ...scored.map(([, s]) => s));
    const hit = scored.filter(([, s]) => s === top).map(([a]) => a);
    if (!hit.length) { unclear.push(c); continue; }
    for (const a of hit) updates.set(a.id, { id: a.id, pct: p.pct, start: p.start, finish: p.finish, why: c });
  }
  return { updates: [...updates.values()], unclear };
}
