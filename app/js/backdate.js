// Suggested dates for the earlier activities of a structure. When a later activity is done (e.g. pouring the pedestals
// on 23-Dec), the ones before it that nobody updated are counted back from it: along the P6 links, with each one's
// baseline duration, in the working days of its P6 calendar (data/links.json, made by tools/links.py).
const DAY = 864e5;
const toN = iso => Date.parse(iso + 'T00:00:00Z') / DAY, toISO = n => new Date(n * DAY).toISOString().slice(0, 10);

export function makeBackdate(data) {
  const cals = data.cals.map(c => ({ off: new Set(c.off), hol: new Set(c.hol.map(toN)), work: new Set(c.work.map(toN)) }));
  const works = (c, n) => c.work.has(n) || (!c.off.has((n + 4) % 7) && !c.hol.has(n)); // day 0 = Thursday 1-Jan-1970
  // k working days before (k > 0) or after (k < 0) a date; k = 0 is the date itself
  const back = (id, iso, k) => {
    const c = cals[data.acts[id]?.[1] ?? 0], step = k < 0 ? 1 : -1;
    let n = toN(iso);
    for (let left = Math.round(Math.abs(k)); left > 0;) { n += step; if (works(c, n)) left--; }
    return toISO(n);
  };
  const parse = s => s ? s.split(';').map(x => { const [p, type, lag] = x.split(':'); return { p, type, lag: Number(lag) }; }) : [];
  const preds = id => parse(data.acts[id]?.[2]);
  const succs = new Map();
  for (const id in data.acts) for (const l of preds(id)) { if (!succs.has(l.p)) succs.set(l.p, []); succs.get(l.p).push({ ...l, s: id }); }
  // A P6 activity can cover several manholes or pipes (share); one of them takes its part of the duration.
  const days = (id, share = 1) => Math.max(1, Math.ceil((data.acts[id]?.[0] || 1) / share));
  const startFor = (id, finish, share = 1) => back(id, finish, days(id, share) - 1);

  // node(id, sug) -> { done, start, finish } of an activity. ids: the structure's activities; through(id): others that the
  // count may pass through without suggesting anything for them (steps in P6 that the tracking sheet does not list).
  // Returns id -> { start, finish, after: the later activity it is counted back from }.
  function suggest(ids, node, { share = () => 1, through = () => false, today } = {}) {
    const own = new Set(ids);
    const sugs = new Map(), nodes = new Map(), busy = new Set();
    const nodeOf = id => {
      if (nodes.has(id)) return nodes.get(id);
      if (!own.has(id) && !through(id)) return null;
      if (busy.has(id)) return null; // a loop in the links
      busy.add(id);
      const v = node(id, sugOf(id));
      busy.delete(id); nodes.set(id, v);
      return v;
    };
    const sugOf = id => {
      if (sugs.has(id)) return sugs.get(id);
      let finish = null, after = null;
      const n = share(id), d = days(id, n);
      const links = succs.get(id) || [], has = (s, t) => links.some(l => l.s === s && l.type === t);
      for (const { s, type: t, lag } of links) {
        const v = nodeOf(s);
        if (!v?.done) continue;
        // "Starts and finishes with" in a group of manholes means the crew moves from one to the next: in one manhole
        // the steps still follow each other.
        const chain = n > 1 && has(s, 'SS') && has(s, 'FF'), type = chain ? 'FS' : t, gap = chain ? 0 : Math.round(lag / n);
        let f = null;
        if (type === 'FS') f = v.start && back(id, v.start, 1 + gap);
        else if (type === 'FF') f = v.finish && back(id, v.finish, gap);
        else if (type === 'SS' && v.start) { // starts no later than the next one; it is finished by the time that one is
          f = back(id, back(id, v.start, gap), 1 - d);
          if (v.finish && f > v.finish) f = v.finish;
        }
        if (f && (!finish || f < finish)) { finish = f; after = s; }
      }
      if (finish > today) finish = today;
      const sug = finish ? { start: startFor(id, finish, n), finish, after, days: d } : null;
      sugs.set(id, sug);
      return sug;
    };
    for (const id of own) nodeOf(id);
    return new Map([...sugs].filter(([id, x]) => x && own.has(id)));
  }
  return { suggest, preds, startFor };
}
