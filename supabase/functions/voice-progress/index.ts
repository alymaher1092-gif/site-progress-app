// Building-level voice progress: turns what a site engineer said (Arabic, English or mixed)
// into proposed updates for the activities of one building. The phone shows the proposal
// and nothing is saved until the user confirms it there.
// Also writes out a voice recording (body.audio, base64, body.mime) and returns {text}.
// Secrets (Supabase > Edge Functions > Secrets): GEMINI_API_KEY (required), GEMINI_MODEL (optional).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const MAX_TEXT = 8000; // five minutes of speech is about 4,500 characters

type Act = { id: string; name: string; trade?: string; wbs?: string; pct?: number; start?: string | null; finish?: string | null };

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  // Only signed-in app users (the gateway has already checked the token's signature; the public anon key is not enough).
  try {
    const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const claims = JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (claims.role !== 'authenticated') return json({ error: 'sign in first' }, 401);
  } catch { return json({ error: 'sign in first' }, 401); }
  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) return json({ error: 'nokey' }, 503);
  let body: { text?: string; lang?: string; today?: string; building?: string; activities?: Act[]; audio?: string; mime?: string };
  try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const models = [...new Set([Deno.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite', 'gemini-flash-latest'])];

  // Recording from the phone (iPhone home-screen apps cannot use the phone's own speech recognition):
  // write out what was said, word for word, and return the text. The phone then carries on as with spoken text.
  if (body.audio) {
    if (body.audio.length > 8_000_000) return json({ error: 'recording too long' }, 413);
    const m0 = String(body.mime || '').split(';')[0].trim();
    const mime = /mp4|m4a|aac/.test(m0) ? 'audio/m4a' : /webm/.test(m0) ? 'audio/webm' : /ogg/.test(m0) ? 'audio/ogg' : /wav/.test(m0) ? 'audio/wav' : m0 || 'audio/m4a';
    const ask = `This is a voice note (up to 5 minutes, possibly with pauses) from a construction site engineer recording progress (Arabic, English or mixed; Egyptian/Gulf site slang; activity ids like MJCS10.CW14.WC10.308, element names like MH-12, DP-OILY-91.5, BC-30). Write out everything that was said from start to end, without summarising, in the language it was spoken. Keep numbers and ids as spoken (digits are fine). Return ONLY JSON: {"text":"<what was said>"}. If nothing was said, return {"text":""}.`;
    let last = '', capped = false;
    for (const model of models) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: body.audio } }, { text: ask }] }], generationConfig: { responseMimeType: 'application/json' } }),
      });
      if (!r.ok) { last = `${r.status} ${await r.text()}`; capped ||= r.status === 429; console.error(model, last.slice(0, 300)); continue; } // busy, used up or not available: try the next model
      const d = await r.json();
      const out = (d.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || '').join('');
      try { const t = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]).text; return json({ text: String(t || '').slice(0, MAX_TEXT), model }); }
      catch { return json({ text: out.trim().slice(0, MAX_TEXT), model }); }
    }
    return json({ error: capped ? 'cap' : 'ai', detail: last.slice(0, 300) }, capped ? 429 : 502);
  }

  const text = String(body.text || '').slice(0, MAX_TEXT).trim();
  const acts = (body.activities || []).slice(0, 400);
  const today = /^\d{4}-\d{2}-\d{2}$/.test(body.today || '') ? body.today! : new Date().toISOString().slice(0, 10);
  if (!text || !acts.length) return json({ error: 'text and activities are required' }, 400);

  const list = acts.map(a => `${a.id} | ${a.name} | trade: ${a.trade || '-'} | now ${a.pct ?? 0}%${a.start ? ' started ' + a.start : ''}${a.finish ? ' finished ' + a.finish : ''}`).join('\n');
  const prompt = `You help a construction site engineer record progress for the activities of one building by voice.
Building: ${body.building || '-'}
Today: ${today}
The engineer said (speech-to-text, may be Arabic, English or mixed; Egyptian/Gulf Arabic site slang is common, e.g. حفر excavation, ردم backfilling, دك compaction, خرسانة concrete, نظافة blinding, حديد/تسليح rebar, شدة/طوبار formwork, عزل waterproofing, قواعد footings, ميدات grade beams, أعمدة columns, بلاطة slab, خلص/خلصنا finished, بدأ/بدينا started, امبارح yesterday, النهارده today, نص 50%, ربع 25%):
"""${text}"""

Activities of this building (id | name | trade | current state):
${list}

Return ONLY JSON: {"updates":[{"id":"<activity id from the list>","pct":<0-100 or null>,"start":"YYYY-MM-DD or null","finish":"YYYY-MM-DD or null","why":"<short English reason quoting the words used>"}],"unclear":["<parts of the speech you could not map, in English>"]}
Rules:
- Use only ids from the list. A general phrase (e.g. "excavation finished") applies to every matching activity of this building.
- Do not include activities the engineer did not talk about.
- Dates are relative to today and never after today. "finished/completed" without a date means today. "started" without a date means today.
- "finished" means pct 100. A pct between 0 and 100 means not finished (finish null).
- If unsure which activity is meant, put the phrase in "unclear" instead of guessing.`;

  let last = '', capped = false;
  for (const model of models) {
    for (const withJson of [true, false]) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], ...(withJson ? { generationConfig: { responseMimeType: 'application/json' } } : {}) }),
      });
      if (r.status === 400 && withJson) { last = await r.text(); continue; } // retry without the JSON setting
      if (!r.ok) { last = `${r.status} ${await r.text()}`; capped ||= r.status === 429; console.error(model, last.slice(0, 300)); break; } // busy, used up or not available: try the next model
      const d = await r.json();
      const out = (d.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || '').join('');
      const m = out.match(/\{[\s\S]*\}/);
      try {
        const parsed = JSON.parse(m ? m[0] : out);
        const ids = new Set(acts.map(a => a.id));
        const day = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v <= today ? v : null;
        const updates = (parsed.updates || []).filter((u: { id: string }) => ids.has(u.id)).map((u: Record<string, unknown>) => ({
          id: u.id, pct: typeof u.pct === 'number' ? Math.max(0, Math.min(100, u.pct)) : null, start: day(u.start), finish: day(u.finish), why: String(u.why || '').slice(0, 200),
        }));
        return json({ updates, unclear: (parsed.unclear || []).map(String).slice(0, 20), model });
      } catch { return json({ error: 'ai', detail: 'unreadable answer' }, 502); }
    }
  }
  return json({ error: capped ? 'cap' : 'ai', detail: last.slice(0, 300) }, capped ? 429 : 502);
});
