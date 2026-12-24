// Inspection requests (IRs) per activity, from the civil IR log (tools/ir_log.py -> data/irs.json).
// The file says which IRs were found for each activity (or activity + manhole / duct bank / chamber / pipe);
// whether the work is complete always comes from the live progress.
const TAGS = { none: ['noir', 'No IR found'], check: ['irq', 'IR to check'], open: ['irq', 'IR not closed'], ok: ['C', 'IR closed'] };
const STATE = { ok: 'closed', open: 'waiting or open', rejected: 'rejected' };

export function makeIrs(data) {
  // null: this work has no IR of its own in the log (curing, scaffolding...), or its structure could not be matched to it
  const of = (actId, elKey = null) => {
    const x = data.items[elKey ? `${actId}|${elKey}` : actId];
    return x ? { step: data.steps[x[0]], state: data.states[x[1]], irs: x.slice(2).map(i => { const [no, st, date, type] = data.irs[i]; return { no, st, date, type }; }).reverse() } : null;
  };
  return { log: data.log, of };
}
export const irTag = ir => ir ? `<span class="tag ${TAGS[ir.state][0]}">${TAGS[ir.state][1]}</span>` : '';

// The IR rows on the details of one activity.
export function irFacts(ir, done, log, { esc, fmtDate, leftOut = false }) {
  if (!ir) return '';
  const note = { none: done ? 'Complete, but the IR log has no inspection request for it.' : 'None in the IR log yet.',
    check: 'These IRs are for the same work, but the log does not say clearly that they cover this item. Please check.', open: 'Not closed yet.', ok: '' }[ir.state];
  const tag = !(leftOut && ir.state === 'none') && (done || ir.state !== 'none');
  return `<dt>IRs</dt><dd>${tag ? irTag(ir) : ''}${note ? `<div class="hint">${note}</div>` : ''}
    ${ir.irs.map(x => `<div class="irrow"><b>${esc(x.no)}</b><span class="hint">${esc(x.type)} · ${fmtDate(x.date)} · ${STATE[x.st] || x.st}</span></div>`).join('')}
    ${leftOut ? `<div class="hint">${ir.step} is not counted in the IR status here.</div>` : ''}
    <div class="hint">IR log up to ${fmtDate(log)}</div></dd>`;
}

// Map colours: completed work only.
export const IR_COLORS = [['#d9534f', 'Completed without IR'], ['#f0a640', 'IR not closed or to check'], ['#2e9e5b', 'Completed work has its IRs'], ['#dfe3e9', 'Nothing completed that needs an IR']];
export function irColor(list) { // list: the IR results of the completed activities of one structure
  const s = new Set(list.filter(Boolean).map(x => x.state));
  return IR_COLORS[s.has('none') ? 0 : s.has('check') || s.has('open') ? 1 : s.has('ok') ? 2 : 3][0];
}
