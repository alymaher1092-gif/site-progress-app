// Site map: the coordination layout with the structures linked to P6 activities,
// the user's GPS position, and an on-site calibration from 2 or more points.
import { store } from './store.js';
import { createSatellite } from './satellite.js';

const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LNG_EQ = 111320;

// ---------- Calibration maths ----------
// A calibration is two points, each known both on the drawing (plant grid, metres)
// and by GPS. From them we get scale + rotation + shift (a similarity transform).
function toLocal(lat, lng, ref) {
  return [(lng - ref[1]) * Math.cos(ref[0] * Math.PI / 180) * M_PER_DEG_LNG_EQ, (lat - ref[0]) * M_PER_DEG_LAT];
}
// Best fit (least squares) through 2 or more points. With 2 points it is exact; each extra
// point checks the others, and its residual shows how far the fit misses it on the drawing.
export function solveCalibration(points, p2) {
  if (!Array.isArray(points)) points = [points, p2]; // older saved calibrations: two points
  if (points.length < 2) throw new Error('Measure at least two points.');
  const ref = points[0].gps;
  const E = points.map(p => toLocal(...p.gps, ref)), G = points.map(p => p.grid);
  const n = points.length;
  const me = [E.reduce((t, e) => t + e[0], 0) / n, E.reduce((t, e) => t + e[1], 0) / n];
  const mg = [G.reduce((t, g) => t + g[0], 0) / n, G.reduce((t, g) => t + g[1], 0) / n];
  let num0 = 0, num1 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const e = [E[i][0] - me[0], E[i][1] - me[1]], g = [G[i][0] - mg[0], G[i][1] - mg[1]];
    num0 += g[0] * e[0] + g[1] * e[1]; num1 += g[1] * e[0] - g[0] * e[1]; den += e[0] ** 2 + e[1] ** 2;
  }
  let gridDist = 0, gpsDist = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const d = Math.hypot(G[j][0] - G[i][0], G[j][1] - G[i][1]);
    if (d > gridDist) { gridDist = d; gpsDist = Math.hypot(E[j][0] - E[i][0], E[j][1] - E[i][1]); }
  }
  if (gpsDist < 5 || den < 12.5) throw new Error('The points are too close together. Pick points at least 50 m apart.');
  const a = [num0 / den, num1 / den]; // complex a = Σ g·conj(e) / Σ |e|²
  const b = [mg[0] - (a[0] * me[0] - a[1] * me[1]), mg[1] - (a[0] * me[1] + a[1] * me[0])];
  const residuals = E.map((e, i) => Math.hypot(a[0] * e[0] - a[1] * e[1] + b[0] - G[i][0], a[0] * e[1] + a[1] * e[0] + b[1] - G[i][1]));
  const rms = Math.sqrt(residuals.reduce((t, r) => t + r * r, 0) / n);
  return { ref, a, b, scale: Math.hypot(a[0], a[1]), rotation: Math.atan2(a[1], a[0]) * 180 / Math.PI, gridDist, gpsDist, residuals, rms, n };
}
export function gpsToGrid(cal, lat, lng) {
  const e = toLocal(lat, lng, cal.ref);
  return [cal.a[0] * e[0] - cal.a[1] * e[1] + cal.b[0], cal.a[0] * e[1] + cal.a[1] * e[0] + cal.b[1]];
}

// Averages GPS readings for a few seconds to get a steadier position.
export function averagePosition(seconds = 12, onTick = () => {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This phone does not share its location.'));
    const pts = [];
    const id = navigator.geolocation.watchPosition(p => {
      pts.push(p.coords);
      onTick(pts.length, p.coords.accuracy);
    }, err => { navigator.geolocation.clearWatch(id); reject(new Error(err.code === 1 ? 'Location permission is off. Allow location for this app in the phone settings.' : 'Could not get a GPS position.')); },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    setTimeout(() => {
      navigator.geolocation.clearWatch(id);
      if (!pts.length) return reject(new Error('No GPS signal. Try again in the open, away from buildings.'));
      const best = pts.filter(c => c.accuracy <= Math.min(...pts.map(x => x.accuracy)) * 1.5);
      const w = best.map(c => 1 / Math.max(c.accuracy, 1) ** 2), W = w.reduce((s, x) => s + x, 0);
      resolve({
        lat: best.reduce((s, c, i) => s + c.latitude * w[i], 0) / W,
        lng: best.reduce((s, c, i) => s + c.longitude * w[i], 0) / W,
        acc: Math.min(...best.map(c => c.accuracy)), n: pts.length,
      });
    }, seconds * 1000);
  });
}

export async function getCalibration() { return (await store.get('meta', 'calibration')) || null; }
export async function setCalibration(c) { await store.put('meta', c, 'calibration'); }

// ---------- Distances ----------
function distToSeg(x, y, [a, b]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}
function inPoly(x, y, P) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function distToShape(x, y, P) {
  if (P.length > 2 && inPoly(x, y, P)) return 0;
  let d = Infinity;
  for (let i = 0; i < P.length; i++) d = Math.min(d, distToSeg(x, y, [P[i], P[(i + 1) % P.length]]));
  return d;
}
const shapeArea = P => Math.abs(P.reduce((t, p, i) => { const q = P[(i + 1) % P.length]; return t + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);

// Network elements tracked per element that are not drawn as a shape on the layout.
// A pipe is drawn along its route: e.l holds two or more points.
const distToLine = (x, y, l) => l.slice(1).reduce((d, q, i) => Math.min(d, distToSeg(x, y, [l[i], q])), Infinity);
const netDist = (e, x, y) => e.ls || e.ps
  ? Math.min(...(e.ls || []).map(l => distToLine(x, y, l)), ...(e.ps || []).map(q => Math.hypot(x - q[0], y - q[1])))
  : e.l ? distToLine(x, y, e.l) : Math.hypot(x - e.p[0], y - e.p[1]);
export function nearbyNet(elements, x, y, radius) {
  return elements.filter(e => (e.p || e.l) && !e.hide).map(e => ({ e, d: netDist(e, x, y) }))
    .filter(r => r.d <= radius).sort((p, q) => p.d - q.d);
}
// Shapes near a point: one row per building, or per network element when the shape is one.
export function nearby(buildings, x, y, radius) {
  const best = new Map();
  for (const b of buildings) {
    const [a, c, d, e] = b.bb;
    if (x < a - radius || x > d + radius || y < c - radius || y > e + radius) continue;
    for (const s of b.shapes) {
      const dist = distToShape(x, y, s.pts);
      if (dist > radius) continue;
      const key = s.el ? 'el:' + s.el : s.part ? 'p:' + b.id + ':' + s.part : 'b:' + b.id;
      const prev = best.get(key);
      const area = shapeArea(s.pts);
      if (!prev || dist < prev.d) best.set(key, { b, s, d: dist, area });
    }
  }
  return [...best.values()].sort((p, q) => p.d - q.d || p.area - q.area);
}

// ---------- Names on the map ----------
// Text size in screen pixels for a zoom level (px = metres per screen pixel). It grows with the zoom, but slower than
// the drawing, so names stay readable zoomed out and do not cover the buildings zoomed in.
export const textSize = (px, { at, size, max }) => Math.min(max, Math.max(size, size * (at / px) ** 0.4));
const LABEL = { at: 0.12, size: 10, max: 20 };  // building names
const DNAME = { at: 0.06, size: 7.5, max: 14 }; // drawing names of chambers and pipes

const LINE = 1.15; // line height, in font sizes
// Splits a name into lines no wider than max. words: [[word, width]]; widths are for a font size of 1.
export function wrapName(words, max, space = 0.27) {
  const lines = [];
  for (const [t, w] of words) {
    const l = lines[lines.length - 1];
    if (l && l.w + space + w <= max) { l.t += ' ' + t; l.w += space + w; } else lines.push({ t, w });
  }
  return lines;
}
// Chooses which names to show at a zoom level and where, so that none overlap. list is in order of importance:
// [{x, y, w, words}] with the building's centre and width in metres. Returns [{l, y, lines}], y in metres.
export function placeNames(list, px) {
  const f = textSize(px, LABEL), placed = [], out = [];
  for (const l of list) {
    const lines = wrapName(l.words, Math.max(l.w / px * 0.95, 90) / f);
    const w = Math.max(...lines.map(n => n.w)) * f, h = lines.length * LINE * f;
    if (px >= LABEL.at && w > l.w / px) continue; // zoomed out: only names that fit on their building
    const cx = l.x / px;
    for (const dy of [0, h / 2 + 2, -h / 2 - 2]) { // a name that is in the way moves a little up or down
      const cy = l.y / px + dy;
      if (placed.some(q => Math.abs(q.cx - cx) < (q.w + w) / 2 + 4 && Math.abs(q.cy - cy) < (q.h + h) / 2 + 1)) continue;
      placed.push({ cx, cy, w, h }); out.push({ l, y: cy * px, lines: lines.map(n => n.t) });
      break;
    }
  }
  return out;
}

// ---------- Map view (SVG with pan / pinch zoom) ----------
// buildings: [{id, name, bb, shapes:[{pts, label?, el?}]}]; areas: background plans [{href, bounds}].
export function createMapView(container, { bounds, buildings, areas = [], lines = [], colorFor, colorForShape, onTapShape, onTapPoint, onTapEmpty, network = [], colorForNet, onTapNet, start, dnames = null }) {
  const [X0, Y0, X1, Y1] = bounds;
  const W = X1 - X0;
  const sy = y => Y1 - y; // drawing Y goes up, screen Y goes down
  const ns = 'http://www.w3.org/2000/svg';
  const NETCOL = { chem: '#8e44ad', oily: '#e67e22', storm: '#2f6db5', sea: '#0f9fb0', sewage: '#7a5230' };
  const P = pts => pts.map(p => `${(p[0] - X0).toFixed(2)},${(Y1 - p[1]).toFixed(2)}`).join(' ');
  container.innerHTML = '';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'map-svg');
  svg.innerHTML = `<g id="sat"></g><g id="plans">
    ${areas.filter(im => im.href).map(im => `<image href="${im.href}" x="${im.bounds[0] - X0}" y="${Y1 - im.bounds[3]}" width="${im.bounds[2] - im.bounds[0]}" height="${im.bounds[3] - im.bounds[1]}" preserveAspectRatio="none"/>`).join('')}</g>
    <g id="lines">${lines.map(l => `<polyline data-k="i" points="${P(l.pts)}" fill="none" stroke="${NETCOL[l.net] || '#888'}" stroke-width="1" vector-effect="non-scaling-stroke" opacity=".7"/>`).join('')}</g>
    <g id="els"></g><g id="labels"></g><g id="net"></g><g id="dnames">${dnames ? [
      ...(dnames.c || []).map(([x, y, n]) => `<text x="${(x - X0).toFixed(2)}" y="${(Y1 - y + 1.25).toFixed(2)}" text-anchor="middle" class="map-dname">${n.replace(/[<&>]/g, '')}</text>`),
      ...(dnames.p || []).map(([x, y, a, n]) => `<text transform="translate(${(x - X0).toFixed(2)} ${(Y1 - y).toFixed(2)}) rotate(${-a})" y="-.35" text-anchor="middle" class="map-dname p">${n.replace(/[<&>]/g, '')}</text>`)].join('') : ''}</g><g id="marks"></g><g id="me"></g><g id="pins"></g>`;
  container.appendChild(svg);
  // When the user's position is outside the part of the map on screen, an arrow at the edge points to it.
  const meArrow = document.createElement('button');
  meArrow.type = 'button'; meArrow.className = 'me-arrow'; meArrow.hidden = true;
  meArrow.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 17-7-4-7 4z"/></svg><span></span>';
  meArrow.onclick = () => { if (me) view.centerOn(me.x, me.y, Math.min(vb.w, 150)); };
  container.appendChild(meArrow);
  let me = null; // {x, y} on the plant grid
  const gDn = svg.querySelector('#dnames'), gMk = svg.querySelector('#marks');
  const gNet = svg.querySelector('#net'), gEls = svg.querySelector('#els'), gLab = svg.querySelector('#labels'), gMe = svg.querySelector('#me'), gPins = svg.querySelector('#pins');

  let vb = start ? { x: start[0] - X0, y: sy(start[3]), w: start[2] - start[0], h: start[3] - start[1] } : { x: 0, y: 0, w: W, h: Y1 - Y0 };
  let sat = null; // satellite background, when switched on
  let fitTo = start ? { w: vb.w, h: vb.h } : null;
  const apply = () => {
    const r = container.getBoundingClientRect();
    if (!r.width || !r.height) return; // not on screen yet; ResizeObserver calls again
    const aspect = r.width / r.height;
    if (fitTo) { // show the whole requested box, centred
      const cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2;
      vb.w = fitTo.w; vb.h = fitTo.h;
      if (vb.w / vb.h > aspect) vb.h = vb.w / aspect; else vb.w = vb.h * aspect;
      vb.x = cx - vb.w / 2; vb.y = cy - vb.h / 2; fitTo = null;
    } else if (vb.w / vb.h > aspect) vb.h = vb.w / aspect; else vb.w = vb.h * aspect;
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    const px = vb.w / r.width; // metres per screen pixel
    sat?.update([vb.x + X0, Y1 - vb.y - vb.h, vb.x + X0 + vb.w, Y1 - vb.y], px / Math.min(window.devicePixelRatio || 1, 2));
    svg.style.setProperty('--px', px);
    gMk.classList.toggle('nob', px > 0.6); gMk.classList.toggle('non', px > 0.3); // ticks only where there is room for them
    gNet.style.display = px < 0.9 ? '' : 'none';
    gDn.style.display = px < 0.06 ? '' : 'none'; // drawing names of chambers and pipes when zoomed right in
    placeMe(r, px);
    if (px !== namesPx) { namesPx = px; gDn.setAttribute('font-size', textSize(px, DNAME) * px); drawNames(); }
  };

  function placeMe(r, px) {
    if (!me) { meArrow.hidden = true; return; }
    gMe.querySelector('.me-dot').setAttribute('r', 8 * px); // same size on screen at every zoom
    const sx = (me.x - X0 - vb.x) / px, sY = (sy(me.y) - vb.y) / px;
    meArrow.hidden = sx >= 0 && sx <= r.width && sY >= 0 && sY <= r.height;
    if (meArrow.hidden) return;
    // on the line from the middle of the screen to the position, clear of the buttons at the top and bottom
    const x0 = 44, x1 = r.width - 44, y0 = Math.min(180, r.height * 0.35), y1 = r.height - Math.min(200, r.height * 0.35);
    const cx = r.width / 2, cy = (y0 + y1) / 2, dx = sx - cx, dy = sY - cy;
    const k = Math.min(1, dx ? (dx > 0 ? x1 - cx : cx - x0) / Math.abs(dx) : 1, dy ? (y1 - y0) / 2 / Math.abs(dy) : 1);
    meArrow.style.left = cx + dx * k + 'px'; meArrow.style.top = cy + dy * k + 'px';
    meArrow.firstChild.style.transform = `rotate(${Math.atan2(dx, -dy) * 180 / Math.PI}deg)`;
    const m = Math.hypot(me.x - X0 - vb.x - vb.w / 2, sy(me.y) - vb.y - vb.h / 2); // from the middle of the map on screen
    const d = m < 995 ? Math.round(m / 5) * 5 + ' m' : (m / 1000).toFixed(1) + ' km';
    meArrow.lastChild.textContent = d;
    meArrow.setAttribute('aria-label', `Your location is ${d} away. Show it.`);
  }

  // Building names, laid out again for each zoom level
  let namesPx = 0, names = [];
  const ctx = document.createElement('canvas').getContext('2d');
  function measureNames() {
    ctx.font = `600 100px ${getComputedStyle(svg).fontFamily}`;
    const rank = k => (k === 'b' ? 0 : 1);
    names = buildings.filter(b => !b.shapes.some(s => s.el)).map(b => {
      const [a, c, d, e] = b.bb;
      return { kind: b.kind || 'b', x: (a + d) / 2 - X0, y: sy((c + e) / 2), w: d - a, area: (d - a) * (e - c),
        words: b.name.replace(/[<&>]/g, '').split(/\s+/).filter(Boolean).map(t => [t, ctx.measureText(t).width / 100]) };
    }).filter(n => n.words.length).sort((p, q) => rank(p.kind) - rank(q.kind) || q.area - p.area);
  }
  function drawNames() {
    if (!namesPx) return;
    const show = svg.dataset.show, f = textSize(namesPx, LABEL);
    gLab.innerHTML = placeNames(show ? names.filter(n => n.kind === show) : names, namesPx).map(({ l, y, lines }) =>
      `<text data-k="${l.kind}" transform="translate(${l.x.toFixed(2)} ${y.toFixed(2)}) scale(${namesPx})" font-size="${f.toFixed(1)}" text-anchor="middle" class="map-label">${
        lines.map((t, i) => `<tspan x="0" y="${((i - (lines.length - 1) / 2) * LINE * f + 0.35 * f).toFixed(1)}">${t}</tspan>`).join('')}</text>`).join('');
  }

  function drawElements() {
    const all = [];
    buildings.forEach(b => b.shapes.forEach((s, i) => all.push({ b, s, i, area: shapeArea(s.pts) })));
    all.sort((p, q) => q.area - p.area); // big shapes first so small ones sit on top and can be tapped
    gEls.innerHTML = all.map(({ b, s, i }) => {
      const col = (s.el || s.ids) && colorForShape ? colorForShape(b, s) : colorFor(b);
      return `<polygon data-k="${b.kind || 'b'}" data-b="${b.id}" data-s="${i}" points="${P(s.pts)}" fill="${col}" fill-opacity=".35" stroke="${col}" vector-effect="non-scaling-stroke" stroke-width="1.2"/>`;
    }).join('');
  }
  function drawNetwork() {
    gNet.innerHTML = network.map((e, i) => {
      const col = colorForNet(e);
      if (e.ls || e.ps) {
        const pl = (e.ls || []).map(l => { const pts = l.map(([a, b]) => `${a - X0},${sy(b)}`).join(' ');
          return `<polyline points="${pts}" fill="none" stroke="transparent" stroke-width="14" vector-effect="non-scaling-stroke"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" class="net-line zone"/>`; }).join('');
        const pt = (e.ps || []).map(q => `<circle cx="${q[0] - X0}" cy="${sy(q[1])}" r="0.9" fill="${col}" stroke="#fff" stroke-width="1.2" vector-effect="non-scaling-stroke" class="net-pt zone"/>`).join('');
        return `<g data-k="${e.kind || 'i'}" data-ne="${i}">${pl}${pt}</g>`;
      }
      if (e.l) { const pts = e.l.map(([a, b]) => `${a - X0},${sy(b)}`).join(' ');
        return `<g data-k="${e.kind || 'i'}" data-ne="${i}"><polyline points="${pts}" fill="none" stroke="transparent" stroke-width="14" vector-effect="non-scaling-stroke"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" class="net-line${e.ax ? ' approx' : ''}"/></g>`; }
      return `<circle data-k="${e.kind || 'i'}" data-ne="${i}" cx="${e.p[0] - X0}" cy="${sy(e.p[1])}" r="0.9" fill="${col}" stroke="#fff" stroke-width="1.2" vector-effect="non-scaling-stroke" class="net-pt${e.ax ? ' approx' : ''}"/>`;
    }).join('');
  }
  drawElements(); drawNetwork(); measureNames();
  // Structures picked for one shared update: keys 'e:<element>', 'b:<building>', 'p:<building>:<shape>'
  let picked = new Set();
  const drawPicked = () => {
    gEls.querySelectorAll('[data-b]').forEach(g => { const { b, s } = g.dataset, el = byId.get(b).shapes[Number(s)].el;
      g.classList.toggle('sel', picked.has('b:' + b) || picked.has(`p:${b}:${s}`) || (!!el && picked.has('e:' + el))); });
    gNet.querySelectorAll('[data-ne]').forEach(g => g.classList.toggle('sel', picked.has('e:' + network[Number(g.dataset.ne)].k)));
  };
  const hlNet = i => gNet.querySelectorAll('[data-ne]').forEach(g => g.classList.toggle('hl', g.dataset.ne === String(i)));
  const highlightB = (id, si) => gEls.querySelectorAll('[data-b]').forEach(g => g.classList.toggle('hl', g.dataset.b === id && (si == null || g.dataset.s === String(si))));
  const byId = new Map(buildings.map(b => [b.id, b]));

  const toDrawing = (clientX, clientY) => {
    const r = svg.getBoundingClientRect();
    const vx = vb.x + (clientX - r.left) / r.width * vb.w;
    const vy = vb.y + (clientY - r.top) / r.height * vb.h;
    return [vx + X0, Y1 - vy];
  };

  // Pointer handling: drag to pan, pinch or wheel to zoom, tap to select.
  const pts = new Map(); let startP = null, moved = false, downEl = null, downNet = null;
  svg.addEventListener('pointerdown', e => { if (pts.size === 0) { downEl = e.target.closest?.('[data-b]'); downNet = e.target.closest?.('[data-ne]'); } svg.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); startP = { vb: { ...vb }, pts: new Map(pts) }; moved = false; });
  svg.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    const r = svg.getBoundingClientRect();
    if (pts.size === 1 && startP.pts.size === 1) {
      const [sx0, sy0] = [...startP.pts.values()][0];
      const dx = e.clientX - sx0, dy = e.clientY - sy0;
      if (Math.hypot(dx, dy) > 6) moved = true;
      vb.x = startP.vb.x - dx / r.width * startP.vb.w; vb.y = startP.vb.y - dy / r.height * startP.vb.h; apply();
    } else if (pts.size === 2 && startP.pts.size === 2) {
      moved = true;
      const [p, q] = [...pts.values()], [p0, q0] = [...startP.pts.values()];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]), d0 = Math.hypot(p0[0] - q0[0], p0[1] - q0[1]);
      const k = d0 / Math.max(d, 1);
      const cx = ((p0[0] + q0[0]) / 2 - r.left) / r.width, cy = ((p0[1] + q0[1]) / 2 - r.top) / r.height;
      const w = Math.min(Math.max(startP.vb.w * k, 5), W * 1.5), h = startP.vb.h * (w / startP.vb.w);
      vb = { x: startP.vb.x + cx * (startP.vb.w - w), y: startP.vb.y + cy * (startP.vb.h - h), w, h }; apply();
    }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!moved && pts.size === 0) {
      const [x, y] = toDrawing(e.clientX, e.clientY);
      if (onTapPoint && onTapPoint(x, y)) return;
      // the dot of a manhole can cover part of an outline marked solo (Valve Chamber 04): away from the dot's middle the outline opens
      const dot = downNet && network[Number(downNet.dataset.ne)];
      if (dot?.p && !dot.l && Math.hypot(x - dot.p[0], y - dot.p[1]) > 0.45) {
        const b = buildings.find(q => q.shapes.some(s => s.solo && inPoly(x, y, s.pts)));
        if (b) { hlNet(null); return onTapShape(b, b.shapes.find(s => s.solo)); }
      }
      if (downNet && onTapNet && !network[Number(downNet.dataset.ne)].z) { hlNet(Number(downNet.dataset.ne)); onTapNet(network[Number(downNet.dataset.ne)], x, y); return; }
      // A tap on a network group outline, a drawn pipe route or empty ground next to a tracked pipe / chamber opens
      // that element (as the GT areas do with their linked shapes). Specific shapes (own element or own P6 links) win.
      const sh = downEl ? byId.get(downEl.dataset.b) : null, shs = sh?.shapes[Number(downEl.dataset.s)];
      if (onTapNet && (downNet || !sh || (sh.kind !== 'b' && !shs?.el && !shs?.ids && !shs?.solo))) {
        const r = svg.getBoundingClientRect(), px = vb.w / r.width, show = svg.dataset.show;
        // from an outline, only items of its own network: an oily pipe does not open the manhole beside it
        const word = s => s.split(' ')[0].toLowerCase();
        const same = n => downNet || !sh || (sh.kind === 'r' ? n.kind === 'r' : n.kind !== 'r' && word(n.net) === word(sh.name));
        const list = nearbyNet(network.filter(n => (!show || (n.kind || 'i') === show) && same(n)), x, y, Math.min(4, Math.max(1, 16 * px)));
        // a single tracked pipe / chamber wins over a whole-zone item drawn on the same spot
        // and a chamber wins over the pipes that end at it
        const own = list.filter(n => !n.e.z && n.d <= list[0].d + 0.3);
        const near = own.find(n => !n.e.l && n.d <= own[0].d + 0.8) || own[0] || list[0];
        if (near) { hlNet(network.indexOf(near.e)); highlightB(null); onTapNet(near.e, x, y); return; }
      }
      hlNet(null);
      if (downEl) { const b = byId.get(downEl.dataset.b); onTapShape(b, b.shapes[Number(downEl.dataset.s)]); }
      else onTapEmpty?.();
    }
    startP = { vb: { ...vb }, pts: new Map(pts) };
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  // A tap opens the panel on pointerup; without this the phone then sends a click to whatever is now under the finger,
  // which can be a button of that panel (the camera button).
  svg.addEventListener('touchend', e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const k = Math.exp(e.deltaY * 0.0015);
    const cx = (e.clientX - r.left) / r.width, cy = (e.clientY - r.top) / r.height;
    const w = Math.min(Math.max(vb.w * k, 5), W * 1.5), h = vb.h * (w / vb.w);
    vb = { x: vb.x + cx * (vb.w - w), y: vb.y + cy * (vb.h - h), w, h }; apply();
  }, { passive: false });

  new ResizeObserver(apply).observe(container);
  apply();

  const view = {
    redraw() { drawElements(); drawNetwork(); drawPicked(); },
    marks(list) { // ticks of the weekly round: [{ x, y, k: works, net }]
      gMk.innerHTML = list.map(m => `<g data-k="${m.k || 'b'}" class="${m.net ? 'mn' : 'mb'}" transform="translate(${(m.x - X0).toFixed(2)} ${sy(m.y).toFixed(2)})"><g class="mk"><circle r="8"/><path d="M-3.6 .2-1.1 2.8 3.8-2.6"/></g></g>`).join('');
    },
    select(keys) { picked = new Set(keys); drawPicked(); },
    // old: the last known position, drawn grey
    showMe(x, y, acc, old = false) {
      me = x == null ? null : { x, y };
      gMe.innerHTML = !me ? '' : `<circle cx="${x - X0}" cy="${sy(y)}" r="${Math.max(acc, 1)}" class="me-acc"/><circle cx="${x - X0}" cy="${sy(y)}" class="me-dot"/>`;
      gMe.classList.toggle('old', old); meArrow.classList.toggle('old', old);
      const r = container.getBoundingClientRect();
      if (r.width) placeMe(r, vb.w / r.width);
    },
    centerOn(x, y, width = 80) { const r = container.getBoundingClientRect(); vb = { x: x - X0 - width / 2, y: sy(y) - (width * r.height / r.width) / 2, w: width, h: width * r.height / r.width }; apply(); },
    fit(bb) { vb = { x: bb[0] - X0, y: sy(bb[3]), w: bb[2] - bb[0], h: bb[3] - bb[1] }; fitTo = { w: vb.w, h: vb.h }; apply(); },
    view() { return [vb.x + X0, Y1 - vb.y - vb.h, vb.x + X0 + vb.w, Y1 - vb.y]; },
    pins(list) { gPins.innerHTML = list.map(p => `<circle cx="${p.x - X0}" cy="${sy(p.y)}" r="${Math.max(vb.w / 70, 0.8)}" class="pin"/><text x="${p.x - X0}" y="${sy(p.y) - vb.w / 40}" text-anchor="middle" class="pin-label" font-size="${vb.w / 30}">${p.label}</text>`).join(''); },
    // cal: the project's GPS calibration, or null to switch the satellite background off
    satellite(cal, onError) {
      sat?.remove(); sat = null;
      svg.classList.toggle('sat', !!cal);
      if (cal) { sat = createSatellite(svg.querySelector('#sat'), { cal, toView: (x, y) => [x - X0, sy(y)], onError }); apply(); }
    },
    show(kind) { if (kind) svg.dataset.show = kind; else delete svg.dataset.show; drawNames(); },
    highlight(id, si) { highlightB(id, si); if (id == null) hlNet(null); },
  };
  return view;
}
