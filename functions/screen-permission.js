// macOS Screen Recording permission handling.
//
// Problem this solves:
//  - macOS only shows its own "allow screen recording" prompt the first time the app
//    actually tries to capture the screen. Our first screenshot happens 5-10 min after
//    login, so the prompt showed up late and users ignored it.
//  - Users can later switch the app OFF in System Settings > Privacy & Security >
//    Screen Recording (or deny macOS's periodic re-confirmation prompt). Screenshots then
//    silently capture only the wallpaper, and nobody notices.
//
// So: right after login we trigger the macOS prompt immediately, and while permission
// is missing we keep showing our own popup that opens the right Settings page.

const { app, systemPreferences, desktopCapturer, dialog, shell } = require('electron');

const SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
const RECHECK_MS = 2 * 60 * 1000; // how often to re-check / re-show the popup while not granted

let dialogOpen = false;
let systemPromptTriggered = false;
let watchTimer = null;
let log = () => {};

function isMac() {
  return process.platform === 'darwin';
}

function hasScreenPermission() {
  if (!isMac()) return true;
  try {
    return systemPreferences.getMediaAccessStatus('screen') === 'granted';
  } catch (error) {
    console.error('Error reading screen permission status:', error);
    return true; // don't block screenshots if the status can't be read
  }
}

// A real capture attempt is what makes macOS show its native prompt and add the app to
// the Screen Recording list in System Settings (so the user has a toggle to turn on).
async function triggerSystemPrompt() {
  systemPromptTriggered = true;
  try {
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  } catch (error) {
    console.error('Error triggering screen permission prompt:', error);
  }
}

async function showAllowDialog() {
  if (dialogOpen) return;
  dialogOpen = true;
  try {
    // Tray app is usually in the background; bring it forward so the popup isn't hidden.
    try { app.focus({ steal: true }); } catch (e) { /* ignore */ }

    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Screen Recording permission required',
      message: 'Please allow Screen Recording for this app',
      detail:
        'Screen Recording permission is off, so your work screenshots cannot be captured.\n\n' +
        '1. Click "Open System Settings"\n' +
        '2. Turn ON this app under Privacy & Security > Screen Recording\n' +
        '3. Come back and click "Restart App"\n\n' +
        'Already ON? Select the app in that list, remove it with "-", ' +
        'then click "Restart App" and allow again.',
      buttons: ['Open System Settings', 'Restart App', 'Later'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });

    if (response === 0) {
      log('Screen permission popup: user opened System Settings');
      await shell.openExternal(SETTINGS_URL);
    } else if (response === 1) {
      // macOS only applies a newly granted Screen Recording permission after a relaunch.
      log('Screen permission popup: user restarted app');
      app.relaunch();
      app.exit(0);
    } else {
      log('Screen permission popup: user clicked Later');
    }
  } catch (error) {
    console.error('Error showing screen permission dialog:', error);
  } finally {
    dialogOpen = false;
  }
}

// Returns true if screenshots can be taken. If not, prompts the user (never more than one
// popup at a time). The very first time it only triggers macOS's own prompt, so the user
// doesn't get two popups on top of each other; our popup follows on the next check.
async function ensureScreenPermission() {
  if (hasScreenPermission()) return true;

  if (!systemPromptTriggered) {
    log('Screen Recording permission not granted - triggering macOS prompt');
    await triggerSystemPrompt();
    return hasScreenPermission();
  }

  log('Screen Recording permission still not granted - showing allow popup');
  showAllowDialog(); // not awaited: callers shouldn't block on the user
  return false;
}

// Call once after the user is logged in (app start with a token; login relaunches the app).
function startScreenPermissionWatch(logger) {
  if (!isMac() || watchTimer) return;
  if (typeof logger === 'function') log = logger;

  ensureScreenPermission();
  watchTimer = setInterval(ensureScreenPermission, RECHECK_MS);
}

module.exports = {
  hasScreenPermission,
  ensureScreenPermission,
  startScreenPermissionWatch,
};
