/**
 * SAM — WeatherKit proxy (Cloudflare Worker, no dependencies).
 *
 * Apple's WeatherKit REST API (https://weatherkit.apple.com/api/v1/weather/...) needs a
 * developer token on every request: an ES256 JWT signed with the WeatherKit private key
 * (.p8) and carrying the Team ID, the Key ID and a Service ID. That key can never live in
 * a web page, so this Worker keeps it in a secret, signs a short-lived token, calls
 * WeatherKit and returns its JSON unchanged. SAM then talks to this Worker.
 *
 *   GET /?lat=41.3874&lon=2.1686&country=ES&tz=Europe/Madrid&lang=en
 *
 * Secrets (wrangler secret put ...): WK_KEY_P8   — the whole .p8 file, newlines included
 * Vars    (wrangler.toml):            WK_KEY_ID    Key ID of the WeatherKit key (10 chars)
 *                                     WK_TEAM_ID   your Apple Developer Team ID (10 chars)
 *                                     WK_SERVICE_ID  the Services ID, e.g. com.nadim.sam.weather
 *                                     WK_ORIGIN    the origin SAM is served from (CORS + WeatherKit)
 */

const WEATHERKIT = 'https://weatherkit.apple.com/api/v1/weather';
const TOKEN_TTL = 3000;          // seconds — WeatherKit wants tokens to expire within the hour
const CACHE_TTL = 600;           // seconds — the page polls every 15 min

let token = { value: '', exp: 0 };
const cache = new Map();

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function pemToDer(pem) {
  const body = pem.replace(/\\n/g, '\n')
                  .replace(/-----BEGIN [^-]+-----/, '')
                  .replace(/-----END [^-]+-----/, '')
                  .replace(/\s+/g, '');
  const raw = atob(body);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return der.buffer;
}

async function developerToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (token.value && token.exp - 120 > now) return token.value;

  // the claims must be exactly these five, nothing more
  const header = { alg: 'ES256', kid: env.WK_KEY_ID, id: env.WK_SERVICE_ID };
  const claims = { iss: env.WK_TEAM_ID, iat: now, exp: now + TOKEN_TTL, sub: env.WK_SERVICE_ID };
  const signingInput = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(claims));

  const key = await crypto.subtle.importKey(
    'pkcs8', pemToDer(env.WK_KEY_P8),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto ECDSA answers with the raw r||s pair, which is exactly what JWS wants
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput));

  token = { value: signingInput + '.' + b64url(sig), exp: claims.exp };
  return token.value;
}

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export default {
  async fetch(request, env) {
    const origin = env.WK_ORIGIN || '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    const num = (v, fallback) => (/^-?\d{1,3}(\.\d+)?$/.test(v || '') ? v : fallback);
    const lat = num(url.searchParams.get('lat'), '41.3874');     // Barcelona, where the mirror is
    const lon = num(url.searchParams.get('lon'), '2.1686');
    const lang = (url.searchParams.get('lang') || 'en').replace(/[^a-zA-Z-]/g, '');
    const country = (url.searchParams.get('country') || env.WK_COUNTRY || 'ES').slice(0, 2);
    const tz = url.searchParams.get('tz') || env.WK_TZ || 'Europe/Madrid';

    const key = `${lang}/${lat}/${lon}/${country}/${tz}`;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now())
      return new Response(hit.body, { headers: { ...cors, 'Content-Type': 'application/json' } });

    try {
      const query = new URLSearchParams({
        dataSets: 'currentWeather,forecastHourly,forecastDaily',
        country, timezone: tz,
      });
      const headers = { Authorization: `Bearer ${await developerToken(env)}`, Accept: 'application/json' };
      // WeatherKit checks where the request comes from, so the page's own origin is passed on
      if (env.WK_ORIGIN && env.WK_ORIGIN !== '*') headers.Origin = env.WK_ORIGIN;

      const r = await fetch(`${WEATHERKIT}/${lang}/${lat}/${lon}?${query}`, { headers });
      const body = await r.text();
      if (!r.ok) return json({ error: `weatherkit ${r.status}`, detail: body.slice(0, 400) }, 502, cors);

      cache.set(key, { body, until: Date.now() + CACHE_TTL * 1000 });
      return new Response(body, {
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${CACHE_TTL}` },
      });
    } catch (err) {
      return json({ error: String(err) }, 500, cors);
    }
  },
};
