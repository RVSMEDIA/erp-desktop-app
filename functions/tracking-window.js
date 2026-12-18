// Working-hours window for tracking, sent by the backend.
//
// The per-minute timeline response can carry
//   { "tracking_start_time": "09:00", "tracking_end_time": "18:00" }
// Outside that window the app neither counts time / calls the timeline API (timer.js)
// nor takes screenshots (main.js). Times are saved locally so they survive a restart.
//
// No window received yet (or start === end) = track all day, i.e. the old behaviour.
// A window that crosses midnight (e.g. 22:00 -> 06:00 night shift) is supported.

const notificationState = require('./notification-state');

// Accepts "21:00", "9:30", "21:00:00", "21", 21, "9 PM", "9:30 pm" -> "HH:MM" (24h), else null.
function parseClockTime(value) {
  if (value === null || value === undefined) return null;
  const m = String(value).trim().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap]\.?m\.?)?$/i);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = Number(m[2] || 0);
  const ampm = m[3] ? m[3].toLowerCase()[0] : null;
  if (ampm) {
    if (hours < 1 || hours > 12) return null;
    if (ampm === 'p' && hours !== 12) hours += 12;
    if (ampm === 'a' && hours === 12) hours = 0;
  }
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function getTrackingWindow() {
  const { trackingStartTime, trackingEndTime } = notificationState.readState();
  return { start: trackingStartTime, end: trackingEndTime };
}

// Returns true if the window changed (so the caller can log it).
function setTrackingWindowFromApi(startValue, endValue, log = () => {}) {
  const start = parseClockTime(startValue);
  const end = parseClockTime(endValue);
  if (!start || !end) {
    log(`[tracking-window] ignoring invalid window from API: start=${JSON.stringify(startValue)} end=${JSON.stringify(endValue)}`);
    return false;
  }
  const current = getTrackingWindow();
  if (current.start === start && current.end === end) return false;

  const state = notificationState.readState();
  state.trackingStartTime = start;
  state.trackingEndTime = end;
  notificationState.writeState(state);
  log(`[tracking-window] set from API: ${start} - ${end}`);
  return true;
}

function isWithinTrackingWindow(now = new Date()) {
  const { start, end } = getTrackingWindow();
  if (!start || !end || start === end) return true; // no window configured -> track all day

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const startMin = toMinutes(start);
  const endMin = toMinutes(end);
  return startMin < endMin
    ? nowMin >= startMin && nowMin < endMin   // same day, e.g. 09:00-18:00
    : nowMin >= startMin || nowMin < endMin;  // crosses midnight, e.g. 22:00-06:00
}

// Same as isWithinTrackingWindow(), but logs once each time tracking pauses/resumes
// instead of every minute.
let lastInside = null;
function checkTrackingWindow(log = () => {}) {
  const inside = isWithinTrackingWindow();
  if (inside !== lastInside) {
    const { start, end } = getTrackingWindow();
    if (lastInside !== null || !inside) {
      log(inside
        ? `[tracking-window] inside ${start} - ${end}: time + screenshots running`
        : `[tracking-window] outside ${start} - ${end}: time + screenshots paused`);
    }
    lastInside = inside;
  }
  return inside;
}

module.exports = {
  parseClockTime,
  setTrackingWindowFromApi,
  isWithinTrackingWindow,
  checkTrackingWindow,
};
