/* SAM — Scanner · reconstruction client (stage 4)

   The browser cannot run COLMAP, so it hands the frames to scanner/server.py on this Mac and
   polls it. Everything stays on the Mac; nothing is uploaded anywhere.

   The server runs on the same Mac as the page: http://127.0.0.1:8791 by default (start it with
   scanner/server.command). The frames go up as base64 JPEG data URLs — the same strings the
   capture module already holds. */

export const SCAN_API = (typeof location !== 'undefined' &&
  /^https?:$/.test(location.protocol) && location.hostname && location.hostname !== 'localhost')
  ? 'http://127.0.0.1:8791'
  : 'http://127.0.0.1:8791';

const TIMEOUT = 20000;

async function ask(path, body, timeout = TIMEOUT){
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(SCAN_API + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: ctl.signal,
    });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e){}
    if (!r.ok || !json || json.ok === false)
      throw new Error((json && (json.error || json.message)) || ('scanner server answered ' + r.status));
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export function apiBase(){ return SCAN_API; }

export function fileUrl(id, name){ return SCAN_API + '/scan/file/' + id + '/' + name; }

export async function ping(){ return ask('/scan/ping', null, 4000); }

export async function startScan(frames){
  const j = await ask('/scan/start', { frames }, 120000);
  return j.id;
}

export async function scanStatus(id){ return ask('/scan/status?id=' + encodeURIComponent(id), null, 8000); }

export async function listScans(){ return ask('/scan/list', null, 6000); }

export async function deleteScan(id){
  return ask('/scan/delete?id=' + encodeURIComponent(id), { id }, 8000);
}

/* the server's sentence for a failure, as something to read out loud */
export function reconstructErrorText(err){
  const m = (err && err.message) || '';
  if (err && err.name === 'AbortError')
    return 'the scanner server on the Mac did not answer in time.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m))
    return 'no scanner server on this Mac — start scanner/server.command in a Terminal, ' +
           'then try again.';
  return 'reconstruction failed — ' + (m || 'no reason given');
}
