const { app, powerMonitor, session, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const state = require('./state');
const { getUserData, getToken, userExists, uploadTimeline } = require('./functions/auth');
const notificationState = require('./functions/notification-state');
const config = require('./config');
const trackingWindow = require('./functions/tracking-window');

let startTime;
let timerInterval;
let idleTime = 0;
let productiveTime = 0;
let elapsedMinutes = 0;
let isIdle = false;
let timelineData = [];
// Last whole minute (since startTime) that has already been counted + sent to the API.
let lastCountedMinute = 0;
// If more than this many minutes passed between two ticks, treat it as sleep (not work)
// and count just 1 minute, like the old behaviour did.
const MAX_CATCHUP_MINUTES = 5;
let logFilePath = path.join(app.getPath('userData'), 'elapsedTime.log');

const tempDir = app.getPath('temp');
const appTempDir = path.join(tempDir, 'track-360');
var timePath = path.join(appTempDir, 'time.json');

// The timeline-upload call above already hits the server every minute, so the backend
// piggybacks any pending leave notifications — and optionally a forced-update signal —
// on that same response, instead of us polling a separate endpoint for either:
//   { "notifications": [ ... ], "min_app_version": "v2.0.2", "daily_summary_time": "21:00" }
// `min_app_version` is optional; when absent, no forced update happens (normal flow).
// `daily_summary_time` is optional; when absent, the last saved time (default 19:00) is kept.
// `tracking_start_time` + `tracking_end_time` are optional: the working-hours window outside
// which time isn't counted and no screenshots are taken (see functions/tracking-window.js).
//
// This always emits 'pending-notifications' (even with an empty array) so main.js's
// "was the agent away?" gap check (notificationState.lastSeenAt) gets refreshed every
// single tick, not only on ticks that happen to carry a notification — otherwise a long
// stretch with nothing to show would look like the agent had been closed, incorrectly
// triggering the 2h "returning from leave" delay the next time a real notification did
// arrive.
function handlePendingNotifications(responseData) {
  const notifications = Array.isArray(responseData?.notifications) ? responseData.notifications : [];
  ipcMain.emit('pending-notifications', null, notifications);

  if (responseData?.min_app_version) {
    ipcMain.emit('min-app-version', null, responseData.min_app_version);
  }

  if (responseData?.daily_summary_time !== undefined && responseData?.daily_summary_time !== null) {
    ipcMain.emit('daily-summary-time', null, responseData.daily_summary_time);
  }

  if (responseData?.tracking_start_time != null && responseData?.tracking_end_time != null) {
    trackingWindow.setTrackingWindowFromApi(responseData.tracking_start_time, responseData.tracking_end_time, writeLogFile);
  }
}

function startTimer() {
  startTime = Date.now();
  lastCountedMinute = 0;
  logFilePath = path.join(app.getPath('userData'), 'elapsedTime.log');
  // logFilePath = timePath;

  timerInterval = setInterval(async () => {
    const elapsedTime = Math.floor((Date.now() - startTime) / 1000);
    var elapsedMinutes = Math.floor(elapsedTime / 60); // Convert seconds to minutes

    state.setElapsedTime(elapsedMinutes);

    // console.log(`Elapsed time: ${elapsedTime} `);

    // Was `elapsedTime % 60 === 0`, i.e. "this tick must land on exactly second 60/120/...".
    // setInterval(1000) is not exact: it drifts, and on macOS App Nap throttles timers of
    // a background/tray app, so ticks often jump e.g. 59 -> 61 and that minute is skipped
    // entirely (no file update, no API call). Now we fire whenever a new minute boundary
    // has been crossed since the last counted one, regardless of the exact second.

    // Outside the working-hours window from the backend: skip these minutes entirely
    // (not counted, not sent). Moving lastCountedMinute forward means there's no
    // "catch-up" of the skipped minutes once the window opens again.
    if (elapsedMinutes > lastCountedMinute && !trackingWindow.checkTrackingWindow(writeLogFile)) {
      lastCountedMinute = elapsedMinutes;
    }

    if (elapsedMinutes > lastCountedMinute) {
      let minutesToAdd = elapsedMinutes - lastCountedMinute;
      lastCountedMinute = elapsedMinutes; // set before any await so the next tick can't double-count
      if (minutesToAdd > MAX_CATCHUP_MINUTES) {
        writeLogFile(`Timer gap of ${minutesToAdd} min (sleep?) - counting 1 min only`);
        minutesToAdd = 1;
      } else if (minutesToAdd > 1) {
        writeLogFile(`Timer ticks were delayed - catching up ${minutesToAdd} min`);
      }
      const currentTime = new Date();
      const formattedTime = {
        time: elapsedMinutes,
        date: `${currentTime.getMonth() + 1}/${currentTime.getDate()}/${currentTime.getFullYear()}`,
        idle: idleTime,
        productive: 'productiveTime'
      };

      // new code start
      console.log('logFilePath', logFilePath);
      // Check if the log file exists and is not empty
      // Check if the log file exists and is not empty
      if (fs.existsSync(logFilePath)) {
        const fileContents = fs.readFileSync(logFilePath, 'utf-8');
        if (fileContents.trim()) {
          // File is not empty, parse it and update elapsedMinutes
          try {
            timelineData = JSON.parse(fileContents);
            if (!Array.isArray(timelineData)) {
              timelineData = [timelineData];
            }
          } catch (error) {
            console.error('Error parsing JSON from log file:', error.message);
            timelineData = [];
          }
          const existingEntryIndex = timelineData.findIndex(entry => entry.date === formattedTime.date);
          if (existingEntryIndex >= 0) {
            console.log('timelineData[existingEntryIndex].time=', timelineData[existingEntryIndex].time);
            elapsedMinutes = timelineData[existingEntryIndex].time + minutesToAdd;
            formattedTime.time = elapsedMinutes;
            timelineData[existingEntryIndex] = formattedTime;
          } else {
            timelineData.push(formattedTime);
          }
        } else {
          // File is empty, initialize with current data
          timelineData = [formattedTime];
        }
      } else {
        // File does not exist, initialize with current data
        timelineData = [formattedTime];
      }
      // new code end

      // Write the updated array to the log file
      fs.writeFileSync(logFilePath, JSON.stringify(timelineData, null, 2));

      //activity
      // const new_chartData = await activityTracker.getChartData();
      // const data = JSON.stringify(new_chartData);


      // Log the time data to a file
      // const newloglogFilePath = path.join(app.getPath('userData'), 'newlog.log');
      // console.log('newloglogFilePath', newloglogFilePath);
      // fs.writeFileSync(newloglogFilePath, JSON.stringify(formattedTime) + '\n', { flag: 'a' });
      // fs.writeFileSync(logFilePath, JSON.stringify(formattedTime, null, 2));

      // Post the time data to an API
    writeLogFile(`elapsedMinutes outside try : ${elapsedMinutes} minutes`);
    var timelineApiurl = `${config.API_URL}/api/timieline_store`;
      try {
        // const response = await axios.post('YOUR_API_ENDPOINT', formattedTime);
        writeLogFile(`elapsedMinutes inside try : ${elapsedMinutes} minutes`);
        const pendingAckIds = notificationState.getPendingAckIds();
        const timelineResponse = await uploadTimeline(null, timelineApiurl, elapsedMinutes, pendingAckIds);
        if (!timelineResponse) writeLogFile(`timeline API failed for ${elapsedMinutes} min (see console for error)`);
        if (timelineResponse) notificationState.clearPendingAcks(pendingAckIds);
        handlePendingNotifications(timelineResponse);
        // console.log('API Response:', response.data);
      } catch (error) {
        console.error('Error posting to API:', error.message);
      }

      console.log(`Elapsed time: ${elapsedMinutes} minutes, Date: ${formattedTime.date}`);
    }

    // Check if the date has changed. Built the same way as formattedTime.date
    // above (not toLocaleDateString(), which formats D/M vs M/D depending on
    // the OS locale and so never reliably matched the stored date).
    const currentTime = new Date();
    const formattedCurrentDate = `${currentTime.getMonth() + 1}/${currentTime.getDate()}/${currentTime.getFullYear()}`;
    if (timelineData.length > 0 && timelineData[0].date !== formattedCurrentDate) {
      // Dates do not match, delete the log file
      fs.unlinkSync(logFilePath);
      console.log('Date has changed. Log file deleted.');
      elapsedMinutes = 0; // Reset the elapsed minutes
      timelineData = []; // Reset the timeline data
      lastCountedMinute = 0; // startTime is reset below, so minute counting restarts from 0
      // Also reset startTime - otherwise the app being left running across
      // midnight (no restart) means the new day's first entry is seeded with
      // elapsedTime since the ORIGINAL startTime (yesterday), e.g. 20+ hours,
      // instead of starting fresh - this is what caused some users to see
      // 23h+ logged time while users who restart the app daily saw normal ~8h.
      startTime = Date.now();
    }

    // Update idle and productive times
    if (isIdle) {
      idleTime++;
    } else {
      productiveTime++;
    }
  }, 1000);
}

// function stopTimer() {
//   clearInterval(timerInterval);
//   const elapsedTime = Math.floor((Date.now() - startTime) / 1000);
//   const elapsedMinutes = Math.floor(elapsedTime / 60); // Convert seconds to minutes
//   state.setElapsedTime(elapsedMinutes);
//   console.log(`Timer stopped. Total elapsed time: ${elapsedMinutes} minutes`);
// }

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
    const elapsedTime = Math.floor((Date.now() - startTime) / 1000);
    state.setElapsedTime(elapsedTime);
    console.log(`Timer stopped. Total elapsed time: ${elapsedTime} seconds`);
  }
}

function logElapsedTime() {
  const elapsedTime = state.getElapsedTime();
  const logFilePath = path.join(app.getPath('userData'), 'elapsedTime.log');
  fs.writeFileSync(logFilePath, `Elapsed time: ${elapsedTime} seconds\n`, { flag: 'a' });
}

// Function to check if a new day has started
function isNewDay() {
  const now = new Date();
  const lastReset = session.defaultSession.lastReset || 0;
  const lastResetDate = new Date(lastReset);
  return now.getDate() !== lastResetDate.getDate();
}

// Function to reset the session
function resetSession() {
  session.defaultSession.elapsedMinutes = 0;
  elapsedMinutes = 0;
  session.defaultSession.lastReset = Date.now();
  console.log('Session reset for the new day.');
}

function writeLogFile(data) {
  const downloadPath = app.getPath('downloads');
  const logFilePath = path.join(downloadPath, 'log.txt');

  // Append data to the log file (with timestamp so missed minutes are visible)
  fs.appendFile(logFilePath, `[${new Date().toISOString()}] ${data}\n`, (err) => {
    if (err) {
      console.error('Error writing to log file:', err);
    } else {
      console.log('Data appended to log file:', data);
    }
  });
}

function resumeTimer() {
  logFilePath = path.join(app.getPath('userData'), 'elapsedTime.log');
  startTime = Date.now() - (state.getElapsedTime() * 60 * 1000); // Convert minutes to milliseconds
  timerInterval = setInterval(async () => {
    const elapsedTime = Math.floor((Date.now() - startTime) / 1000);
    var elapsedMinutes = Math.floor(elapsedTime / 60); // Convert seconds to minutes

    // console.log(`Elapsed time: ${elapsedTime} `);
    state.setElapsedTime(elapsedMinutes);

    if (elapsedTime % 60 === 0) { // Check if a minute has passed
      const currentTime = new Date();
      const formattedTime = {
        time: elapsedMinutes,
        date: `${currentTime.getMonth() + 1}/${currentTime.getDate()}/${currentTime.getFullYear()}`,
        idle: idleTime,
        productive: 'productiveTime'
      };

      // Log the time data to a file
      // const logFilePath = path.join(app.getPath('userData'), 'elapsedTime.log');
      // fs.writeFileSync(logFilePath, JSON.stringify(formattedTime) + '\n', { flag: 'a' });
      // fs.writeFileSync(logFilePath, JSON.stringify(timelineData, null, 2));

      if (fs.existsSync(logFilePath)) {
        const fileContents = fs.readFileSync(logFilePath, 'utf-8');
        if (fileContents.trim()) {
          // File is not empty, parse it and update elapsedMinutes
          try {
            timelineData = JSON.parse(fileContents);
            if (!Array.isArray(timelineData)) {
              timelineData = [timelineData];
            }
          } catch (error) {
            console.error('Error parsing JSON from log file:', error.message);
            timelineData = [];
          }
          const existingEntryIndex = timelineData.findIndex(entry => entry.date === formattedTime.date);
          if (existingEntryIndex >= 0) {
            console.log('timelineData[existingEntryIndex].time=', timelineData[existingEntryIndex].time);
            elapsedMinutes = timelineData[existingEntryIndex].time + 1;
            formattedTime.time = elapsedMinutes;
            timelineData[existingEntryIndex] = formattedTime;
          } else {
            timelineData.push(formattedTime);
          }
        } else {
          // File is empty, initialize with current data
          timelineData = [formattedTime];
        }
      } else {
        // File does not exist, initialize with current data
        timelineData = [formattedTime];
      }
      // new code end

      // Post the time data to an API
      var timelineApiurl = `${config.API_URL}/api/timieline_store`;
      try {
        // const response = await axios.post('YOUR_API_ENDPOINT', formattedTime);
        const pendingAckIds = notificationState.getPendingAckIds();
        const timelineResponse = await uploadTimeline([{}], timelineApiurl, elapsedMinutes, pendingAckIds);
        if (timelineResponse) notificationState.clearPendingAcks(pendingAckIds);
        handlePendingNotifications(timelineResponse);

        // console.log('API Response:', response.data);
      } catch (error) {
        console.error('Error posting to API:', error.message);
      }

      console.log(`Elapsed time: ${elapsedMinutes} minutes, Date: ${formattedTime.date}`);
    }

    // Check for new day and reset session if true
    // if (isNewDay()) {
    //   resetSession();
    // }

    // Update idle and productive times
    if (isIdle) {
      idleTime++;
    } else {
      productiveTime++;
    }
  }, 1000);
}





function initializeTimer() {
  
  if (getToken()) {
    startTimer();
    console.log('User exists.');
    // const userEmail = getUserData('email');
    // const token = getToken();
    // console.log('User email:', userEmail);
  
    console.log('User token:', getToken());
  } else {
    console.log('User does not exist.');
  }

  powerMonitor.on('suspend', () => {
    console.log('System is going to suspend');
    // stopTimer();
  });

  powerMonitor.on('resume', () => {
    console.log('System has resumed');
    // Re-base so the time the Mac was asleep is not counted as worked minutes.
    if (timerInterval) {
      startTime = Date.now();
      lastCountedMinute = 0;
      writeLogFile('System resumed - timer re-based');
    }
    // resumeTimer();
    // startTimer();
  });

  powerMonitor.on('lock-screen', () => {
    console.log('Screen is locked');
    // stopTimer();
    isIdle = true;
  });

  powerMonitor.on('unlock-screen', () => {
    console.log('Screen is unlocked');
    // resumeTimer();
    // startTimer();
    isIdle = false;
  });

  powerMonitor.on('user-did-become-active', () => {
    console.log('User is active');
    // resumeTimer();
    // startTimer();
    isIdle = false;
  });

  powerMonitor.on('user-did-resign-active', () => {
    console.log('User is idle');
    // stopTimer();
    isIdle = true;
  });
}

// app.whenReady().then(async () => {
//   initializeTimer();

//   // Log user data path
//   const userDataPath = app.getPath('userData');
//   console.log('User Data Path:', userDataPath);

//   // Log cookies
//   const cookies = await session.defaultSession.cookies.get({});
//   console.log('Cookies:', cookies);
// });

module.exports = {
  initializeTimer,
};
