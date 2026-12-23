// Satellite background for the site map. The imagery comes in Web Mercator tiles; each tile is
// placed on the plant grid with the saved GPS calibration, so it needs a calibrated project.
import { gpsToGrid } from './map.js';

const NS = 'http://www.w3.org/2000/svg';
const MIN_Z = 14, MAX_Z = 19;
const FALLBACK_Z = 15; // a missing tile is replaced by the wider one above it, down to this zoom
const M_PER_PX_Z0 = 156543.034; // metres per pixel at the equator, zoom 0, 256 px tiles

// ArcGIS Location Platform (Esri World Imagery). The key is in config.js; tile order is zoom / row / column.
// blankTile=false: answer "not found" instead of a grey "no data" picture, so the wider tile is used.
export const satelliteKey = () => window.APP_CONFIG?.ARCGIS_API_KEY || '';
const tileUrl = (z, x, y) => `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}?blankTile=false&token=${encodeURIComponent(satelliteKey())}`;
export const SAT_CREDIT = 'Powered by Esri · Esri, Vantor, Earthstar Geographics, and the GIS User Community';

const tileX = (lng, z) => (lng + 180) / 360 * 2 ** z;
const tileY = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
const tileLng = (x, z) => x / 2 ** z * 360 - 180;
const tileLat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;

// Reverse of gpsToGrid: plant grid (E, N) to [lat, lng].
export function gridToGps(cal, x, y) {
  const [o, e, n] = [gpsToGrid(cal, ...cal.ref), gpsToGrid(cal, cal.ref[0], cal.ref[1] + 0.001), gpsToGrid(cal, cal.ref[0] + 0.001, cal.ref[1])];
  const a = e[0] - o[0], b = n[0] - o[0], c = e[1] - o[1], d = n[1] - o[1], det = a * d - b * c;
  const dx = x - o[0], dy = y - o[1];
  return [cal.ref[0] + (a * dy - c * dx) / det * 0.001, cal.ref[1] + (d * dx - b * dy) / det * 0.001];
}

// Tiles covering a box of the plant grid [x0, y0, x1, y1], at the zoom that suits the screen (metres per pixel).
export function tilesFor(cal, [x0, y0, x1, y1], mpp) {
  const lat = cal.ref[0];
  const z = Math.max(MIN_Z, Math.min(MAX_Z, Math.ceil(Math.log2(M_PER_PX_Z0 * Math.cos(lat * Math.PI / 180) / mpp) - 0.25)));
  const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(p => gridToGps(cal, ...p));
  const xs = c.map(p => tileX(p[1], z)), ys = c.map(p => tileY(p[0], z));
  // the grid is rotated from north, so skip tiles of the north-up box that do not touch the view
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, r = 256 * M_PER_PX_Z0 * Math.cos(lat * Math.PI / 180) / 2 ** z * 0.75;
  const out = [];
  for (let x = Math.floor(Math.min(...xs)); x <= Math.floor(Math.max(...xs)); x++) {
    for (let y = Math.floor(Math.min(...ys)); y <= Math.floor(Math.max(...ys)); y++) {
      const [gx, gy] = gpsToGrid(cal, tileLat(y + 0.5, z), tileLng(x + 0.5, z));
      if (Math.abs(gx - cx) <= (x1 - x0) / 2 + r && Math.abs(gy - cy) <= (y1 - y0) / 2 + r) out.push([z, x, y]);
    }
  }
  return out;
}

// Draws the tiles into an SVG group. toView turns plant grid coordinates into the SVG's own.
export function createSatellite(group, { cal, toView, onError }) {
  const live = new Map(); // key -> { el, z, done }
  let wanted = new Set(), timer = null, dead = false;
  const keyOf = (z, x, y) => `${z}/${x}/${y}`;

  function add(z, x, y) {
    const key = keyOf(z, x, y);
    wanted.add(key);
    if (live.has(key)) return;
    const at = (tx, ty) => toView(...gpsToGrid(cal, tileLat(ty, z), tileLng(tx, z)));
    const o = at(x, y), e = at(x + 1, y), s = at(x, y + 1);
    const el = document.createElementNS(NS, 'image');
    const t = { el, z, done: false };
    // unit square to the tile's place on the grid; slightly oversized so no hairlines show between tiles
    el.setAttribute('transform', `matrix(${e[0] - o[0]} ${e[1] - o[1]} ${s[0] - o[0]} ${s[1] - o[1]} ${o[0]} ${o[1]})`);
    el.setAttribute('width', 1.004); el.setAttribute('height', 1.004);
    el.setAttribute('preserveAspectRatio', 'none');
    el.addEventListener('load', () => { t.done = true; prune(); });
    el.addEventListener('error', () => {
      if (dead || live.get(key) !== t) return;
      t.done = t.failed = true; el.remove();
      if (z > FALLBACK_Z && navigator.onLine) { if (wanted.has(key)) add(z - 1, x >> 1, y >> 1); }
      else { live.delete(key); onError?.(); } // forget it, so moving the map tries again
      prune();
    });
    live.set(key, t);
    const above = [...live.values()].filter(v => v.z > z && v.el.parentNode === group).map(v => v.el);
    group.insertBefore(el, [...group.children].find(n => above.includes(n)) || null); // wider tiles stay underneath
    el.setAttribute('href', tileUrl(z, x, y));
  }
  // Old tiles stay until the new ones are in, so zooming does not flash white.
  function prune() {
    if ([...wanted].some(k => live.get(k) && !live.get(k).done)) return;
    for (const [k, t] of live) if (!wanted.has(k)) { t.el.remove(); live.delete(k); }
  }
  function draw(box, mpp) {
    wanted = new Set();
    for (const [z, x, y] of tilesFor(cal, box, mpp)) {
      let k = [z, x, y];
      while (live.get(keyOf(...k))?.failed && k[0] > FALLBACK_Z) { wanted.add(keyOf(...k)); k = [k[0] - 1, k[1] >> 1, k[2] >> 1]; }
      add(...k);
    }
    prune();
  }
  return {
    update(box, mpp) { clearTimeout(timer); timer = setTimeout(() => { if (!dead) draw(box, mpp); }, 120); },
    remove() { dead = true; clearTimeout(timer); live.clear(); group.innerHTML = ''; },
  };
}
