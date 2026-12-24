// Keeps the phone's position up to date while the site map is on screen (app.js starts and stops it).
// state: 'wait' no position yet, 'ok' current position, 'lost' the GPS stopped answering, 'off' location not allowed.
const OLD = 15000; // ms after which the last known position is no longer taken as current

export function createTracker(onChange) {
  let id = null;
  const t = { state: 'wait', pos: null, get on() { return id != null; }, start, stop };
  const set = s => { t.state = s; onChange(t); };
  function start() {
    if (id != null) return;
    if (!navigator.geolocation) return set('off');
    set(t.pos && Date.now() - t.pos.at < OLD ? 'ok' : 'wait');
    const mine = navigator.geolocation.watchPosition(p => {
      if (id !== mine) return; // stopped meanwhile
      t.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() };
      set('ok');
    }, err => {
      if (id !== mine) return;
      if (err.code === 1) { stop(); set('off'); } // the phone ends the watch by itself; tapping the note asks again
      else if (!t.pos || Date.now() - t.pos.at > OLD) set(t.pos ? 'lost' : 'wait');
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    id = mine;
  }
  function stop() { if (id != null) navigator.geolocation.clearWatch(id); id = null; }
  return t;
}
