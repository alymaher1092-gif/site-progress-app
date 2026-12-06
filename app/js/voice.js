// Voice input: speak the progress instead of typing it (English).
// Uses the browser's speech recognition (Chrome on Android, Safari on iPhone). On most phones the
// speech is turned into text by Google / Apple servers, so it needs a signal; everything else works offline.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = Boolean(SR);

// Listen once; resolves with the best few transcripts (lower case).
export function listen({ onState } = {}) {
  return new Promise((resolve, reject) => {
    if (!SR) return reject(new Error('Voice input is not available in this browser.'));
    if (!navigator.onLine) return reject(new Error('Voice input needs a signal on most phones. Type it in, or try again when online.'));
    const r = new SR();
    r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 3; r.continuous = false;
    let got = null;
    r.onresult = e => { got = [...e.results[0]].map(x => x.transcript.toLowerCase().trim()); };
    r.onerror = e => reject(new Error(e.error === 'not-allowed' ? 'Allow the microphone for this app in the phone settings.' :
      e.error === 'no-speech' ? 'Nothing heard. Tap the mic and speak.' : e.error === 'network' ? 'Voice input needs a signal.' : 'Voice input failed: ' + e.error));
    r.onend = () => { onState?.('idle'); got ? resolve(got) : reject(new Error('Nothing heard. Tap the mic and speak.')); };
    onState?.('listening');
    try { r.start(); } catch (e) { reject(e); }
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
  if (sIdx >= 0) { out.start = parseDate(segment(sIdx, fIdx), today); }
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
