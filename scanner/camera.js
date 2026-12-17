/* SAM — Scanner · camera access (stage 1)
   One place for getUserMedia: the device list, opening a camera by device id, stopping a
   stream we own, and turning a browser error into a sentence a person can act on.

   Nothing here decides what the camera is used for — scanner/index.js borrows SAM's own
   mirror stream when it can (same camera, no second open) and only calls openCamera()
   when the user picks a different camera. */

const WANT = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };

/* every camera the system reports. Labels are empty until the page has been granted
   camera permission once, so this is worth calling again after a stream opens. */
export async function listCameras(){
  const md = navigator.mediaDevices;
  if (!md || !md.enumerateDevices) return [];
  try {
    const all = await md.enumerateDevices();
    return all.filter(d => d.kind === 'videoinput').map((d, i) => ({
      id:    d.deviceId,
      label: d.label || ('Camera ' + (i + 1)),
    }));
  } catch (e){
    return [];
  }
}

/* Open a camera. `deviceId` null → the system's default. Tries, in order: the device asked
   for (exact), the facing mode asked for, then no preference at all, so a camera that
   refuses 1080p or a device id that has gone away still gets a picture instead of an error. */
export async function openCamera(deviceId, opts = {}){
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia){
    const e = new Error('getUserMedia is not available in this browser');
    e.name = 'Unsupported';
    throw e;
  }
  const base = {
    width:     { ideal: opts.width  ?? WANT.width.ideal  },
    height:    { ideal: opts.height ?? WANT.height.ideal },
    frameRate: { ideal: opts.fps    ?? WANT.frameRate.ideal },
  };
  const attempts = [];
  if (deviceId) attempts.push({ ...base, deviceId: { exact: deviceId } });
  attempts.push({ ...base, facingMode: { ideal: opts.facingMode || 'user' } });
  attempts.push(base);
  let last = null;
  for (const video of attempts){
    try {
      return await md.getUserMedia({ audio: false, video });
    } catch (e){
      last = e;
      // a refused or unsupported permission is final — asking again cannot help
      const name = e && e.name;
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'Unsupported') break;
    }
  }
  throw last || new Error('the camera could not be opened');
}

export function stopStream(stream){
  if (!stream) return;
  for (const t of stream.getTracks()){ try { t.stop(); } catch (e){} }
}

/* what the live track actually gave us: resolution, device id, and the label the system
   gave the camera (which is what the CAM button shows) */
export function trackInfo(stream){
  const t = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
  if (!t) return { width: 0, height: 0, deviceId: null, label: '' };
  let s = {};
  try { s = t.getSettings ? t.getSettings() : {}; } catch (e){}
  return {
    width:    s.width  || 0,
    height:   s.height || 0,
    deviceId: s.deviceId || null,
    label:    t.label || '',
  };
}

/* a browser error, as something to read out loud */
export function cameraErrorText(err){
  const name = err && err.name;
  switch (name){
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission was refused. Allow camera access for this page in the ' +
             'browser settings (on iPad: Settings → Safari → Camera), then reopen Scanner.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The camera is busy in another app or another stream — close it and reopen Scanner.';
    case 'OverconstrainedError':
      return 'This camera does not support the requested video mode.';
    case 'Unsupported':
      return 'This page cannot reach the camera. It has to be opened on https:// or on ' +
             'http://localhost — a plain http:// LAN address is refused by the browser.';
    default:
      return 'The camera could not be started' + (err && err.message ? ' — ' + err.message : '.');
  }
}
