// Site map: the coordination layout with the structures linked to P6 activities,
// the user's GPS position, and a 2-point on-site calibration.
import { store } from './store.js';

const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LNG_EQ = 111320;

// ---------- Calibration maths ----------
// A calibration is two points, each known both on the drawing (plant grid, metres)
// and by GPS. From them we get scale + rotation + shift (a similarity transform).
function toLocal(lat, lng, ref) {
  return [(lng - ref[1]) * Math.cos(ref[0] * Math.PI / 180) * M_PER_DEG_LNG_EQ, (lat - ref[0]) * M_PER_DEG_LAT];
}
export function solveCalibration(p1, p2) {
  const ref = p1.gps;
  const e1 = toLocal(...p1.gps, ref), e2 = toLocal(...p2.gps, ref);
  const de = [e2[0] - e1[0], e2[1] - e1[1]];
  const dg = [p2.grid[0] - p1.grid[0], p2.grid[1] - p1.grid[1]];
  const den = de[0] ** 2 + de[1] ** 2;
  if (den < 25) throw new Error('The two points are too close together. Pick points at least 50 m apart.');
  // complex division a = dg / de
  const a = [(dg[0] * de[0] + dg[1] * de[1]) / den, (dg[1] * de[0] - dg[0] * de[1]) / den];
  const b = [p1.grid[0] - (a[0] * e1[0] - a[1] * e1[1]), p1.grid[1] - (a[0] * e1[1] + a[1] * e1[0])];
  const scale = Math.hypot(a[0], a[1]);
  const rotation = Math.atan2(a[1], a[0]) * 180 / Math.PI;
  return { ref, a, b, scale, rotation, gridDist: Math.hypot(...dg), gpsDist: Math.sqrt(den) };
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
function distToBox(x, y, bb) {
  const dx = Math.max(bb[0] - x, 0, x - bb[2]);
  const dy = Math.max(bb[1] - y, 0, y - bb[3]);
  return Math.hypot(dx, dy);
}
function distToSeg(x, y, [a, b]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}
export function nearbyNet(elements, x, y, radius) {
  return elements.filter(e => e.p || e.l).map(e => ({ e, d: e.l ? distToSeg(x, y, e.l) : Math.hypot(x - e.p[0], y - e.p[1]) }))
    .filter(r => r.d <= radius).sort((p, q) => p.d - q.d);
}
export function nearby(elements, x, y, radius) {
  return elements.map(e => ({ e, d: distToBox(x, y, e.bb), area: (e.bb[2] - e.bb[0]) * (e.bb[3] - e.bb[1]) }))
    .filter(r => r.d <= radius)
    .sort((p, q) => p.d - q.d || p.area - q.area);
}

// ---------- Map view (SVG with pan / pinch zoom) ----------
export function createMapView(container, { bounds, elements, images = [], colorFor, onTapElement, onTapPoint, network = [], colorForNet, onTapNet }) {
  const [X0, Y0, X1, Y1] = bounds;
  const W = X1 - X0, H = Y1 - Y0;
  const sy = y => Y1 - y; // drawing Y goes up, screen Y goes down
  const ns = 'http://www.w3.org/2000/svg';
  container.innerHTML = '';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'map-svg');
  svg.innerHTML = `
    ${images.map(im => `<image href="${im.href}" x="${im.bounds[0] - X0}" y="${Y1 - im.bounds[3]}" width="${im.bounds[2] - im.bounds[0]}" height="${im.bounds[3] - im.bounds[1]}" preserveAspectRatio="none"/>`).join('')}
    <g id="els"></g><g id="net"></g><g id="me"></g><g id="pins"></g>`;
  container.appendChild(svg);
  const gNet = svg.querySelector('#net'), gEls = svg.querySelector('#els'), gMe = svg.querySelector('#me'), gPins = svg.querySelector('#pins');

  // Zoom to the power block by default.
  let vb = { x: 4950 - X0, y: sy(10100), w: 260, h: 320 };
  const apply = () => {
    const r = container.getBoundingClientRect();
    if (!r.width || !r.height) return; // not on screen yet; ResizeObserver calls again
    const aspect = r.width / r.height;
    if (vb.w / vb.h > aspect) vb.h = vb.w / aspect; else vb.w = vb.h * aspect;
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    const px = vb.w / r.width; // metres per screen pixel
    svg.style.setProperty('--px', px);
    labelsVisible(px);
  };
  const labelsVisible = px => { gEls.querySelectorAll('text').forEach(t => { t.style.display = px < 0.25 ? '' : 'none'; }); gNet.style.display = px < 0.9 ? '' : 'none'; };

  function drawElements() {
    // big structures first so smaller ones sit on top and can be tapped
    gEls.innerHTML = [...elements].sort((p, q) => (q.bb[2] - q.bb[0]) * (q.bb[3] - q.bb[1]) - (p.bb[2] - p.bb[0]) * (p.bb[3] - p.bb[1])).map(e => {
      const [a, b, c, d] = e.bb;
      const col = colorFor(e);
      return `<g data-el="${e.id}">
        <rect x="${a - X0}" y="${sy(d)}" width="${c - a}" height="${d - b}" fill="${col}" fill-opacity=".18" stroke="${col}" vector-effect="non-scaling-stroke" stroke-width="1.5"/>
        <text x="${(a + c) / 2 - X0}" y="${sy((b + d) / 2)}" font-size="1.2" text-anchor="middle" dominant-baseline="middle" class="map-label">${e.label.replace(/[<&>]/g, '')}</text></g>`;
    }).join('');
  }
  function drawNetwork() {
    gNet.innerHTML = network.map((e, i) => {
      const col = colorForNet(e);
      if (e.l) { const [[a, b], [c, d]] = e.l;
        return `<g data-ne="${i}"><line x1="${a - X0}" y1="${sy(b)}" x2="${c - X0}" y2="${sy(d)}" stroke="transparent" stroke-width="14" vector-effect="non-scaling-stroke"/><line x1="${a - X0}" y1="${sy(b)}" x2="${c - X0}" y2="${sy(d)}" stroke="${col}" stroke-width="4" stroke-linecap="round" vector-effect="non-scaling-stroke" class="net-line"/></g>`; }
      return `<circle data-ne="${i}" cx="${e.p[0] - X0}" cy="${sy(e.p[1])}" r="0.9" fill="${col}" stroke="#fff" stroke-width="1.2" vector-effect="non-scaling-stroke" class="net-pt${e.ax ? ' approx' : ''}"/>`;
    }).join('');
  }
  drawElements(); drawNetwork();

  const toDrawing = (clientX, clientY) => {
    const r = svg.getBoundingClientRect();
    const vx = vb.x + (clientX - r.left) / r.width * vb.w;
    const vy = vb.y + (clientY - r.top) / r.height * vb.h;
    return [vx + X0, Y1 - vy];
  };

  // Pointer handling: drag to pan, pinch or wheel to zoom, tap to select.
  const pts = new Map(); let start = null, moved = false, downEl = null, downNet = null;
  svg.addEventListener('pointerdown', e => { if (pts.size === 0) { downEl = e.target.closest?.('[data-el]'); downNet = e.target.closest?.('[data-ne]'); } svg.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); start = { vb: { ...vb }, pts: new Map(pts) }; moved = false; });
  svg.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    const r = svg.getBoundingClientRect();
    if (pts.size === 1 && start.pts.size === 1) {
      const [sx0, sy0] = [...start.pts.values()][0];
      const dx = e.clientX - sx0, dy = e.clientY - sy0;
      if (Math.hypot(dx, dy) > 6) moved = true;
      vb.x = start.vb.x - dx / r.width * start.vb.w; vb.y = start.vb.y - dy / r.height * start.vb.h; apply();
    } else if (pts.size === 2 && start.pts.size === 2) {
      moved = true;
      const [p, q] = [...pts.values()], [p0, q0] = [...start.pts.values()];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]), d0 = Math.hypot(p0[0] - q0[0], p0[1] - q0[1]);
      const k = d0 / Math.max(d, 1);
      const cx = ((p0[0] + q0[0]) / 2 - r.left) / r.width, cy = ((p0[1] + q0[1]) / 2 - r.top) / r.height;
      const w = Math.min(Math.max(start.vb.w * k, 10), W * 1.2), h = start.vb.h * (w / start.vb.w);
      vb = { x: start.vb.x + cx * (start.vb.w - w), y: start.vb.y + cy * (start.vb.h - h), w, h }; apply();
    }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!moved && pts.size === 0) {
      const [x, y] = toDrawing(e.clientX, e.clientY);
      const el = downEl;
      if (onTapPoint && onTapPoint(x, y)) return;
      if (downNet && onTapNet) { onTapNet(network[Number(downNet.dataset.ne)]); return; }
      if (el) onTapElement(elements.find(z => z.id === el.dataset.el), x, y);
    }
    start = { vb: { ...vb }, pts: new Map(pts) };
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const k = Math.exp(e.deltaY * 0.0015);
    const cx = (e.clientX - r.left) / r.width, cy = (e.clientY - r.top) / r.height;
    const w = Math.min(Math.max(vb.w * k, 10), W * 1.2), h = vb.h * (w / vb.w);
    vb = { x: vb.x + cx * (vb.w - w), y: vb.y + cy * (vb.h - h), w, h }; apply();
  }, { passive: false });

  new ResizeObserver(apply).observe(container);
  apply();

  return {
    redraw() { drawElements(); drawNetwork(); },
    showMe(x, y, acc) {
      gMe.innerHTML = x == null ? '' : `<circle cx="${x - X0}" cy="${sy(y)}" r="${Math.max(acc, 1)}" class="me-acc"/>
        <circle cx="${x - X0}" cy="${sy(y)}" r="${Math.max(vb.w / 90, 0.6)}" class="me-dot"/>`;
    },
    centerOn(x, y, width = 80) { const r = container.getBoundingClientRect(); vb = { x: x - X0 - width / 2, y: sy(y) - (width * r.height / r.width) / 2, w: width, h: width * r.height / r.width }; apply(); },
    pins(list) { gPins.innerHTML = list.map(p => `<circle cx="${p.x - X0}" cy="${sy(p.y)}" r="${Math.max(vb.w / 70, 0.8)}" class="pin"/><text x="${p.x - X0}" y="${sy(p.y) - vb.w / 40}" text-anchor="middle" class="pin-label" font-size="${vb.w / 30}">${p.label}</text>`).join(''); },
    highlight(id) { gEls.querySelectorAll('[data-el]').forEach(g => g.classList.toggle('hl', g.dataset.el === id)); },
  };
}
