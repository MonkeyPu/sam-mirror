# SAM — WeatherKit proxy in front of Apple's WeatherKit REST API

Apple's WeatherKit REST API is the data behind the iPhone Weather app. It is not a
key-in-the-URL service like WeatherAPI: every request needs a **developer token**, an
ES256-signed JWT carrying your Team ID, the Key ID of a WeatherKit key and a Service ID.
Signing that token needs the private key, so it can never sit in `index.html`. The page
therefore asks this proxy, and the proxy holds the key.

```
SAM (index.html)  ──►  Worker (this folder)  ──►  https://weatherkit.apple.com/api/v1/weather/...
                       signs the JWT, keeps the .p8 as a secret, caches 10 min
```

## What you need from Apple

Apple Developer Program membership (WeatherKit has no free tier). Then, in
[Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources):

1. **Keys → +** → tick **WeatherKit** → download `AuthKey_XXXXXXXXXX.p8` (one chance to
   download it; the file name's middle is your **Key ID**).
2. Note your **Team ID** (top right of the developer account).
3. **Identifiers → +** → **Services IDs** → Continue → description "SAM Weather",
   identifier e.g. `com.nadim.sam.weather` → Register, then open it, tick **WeatherKit**,
   and add a domain: **Primary Domain** `monkeypu.github.io` plus the matching **Origin**
   (this is the page that will be allowed to call WeatherKit — add `localhost` too while
   you have a local dev domain, or rely on the Worker passing its own `Origin`).

## Deploy the Worker

```sh
cd worker
npx wrangler deploy                          # creates the Worker, prints its URL
npx wrangler secret put WK_KEY_P8            # paste the whole .p8 contents, newlines included
```

Then set the vars in `wrangler.toml` (Key ID, Team ID, Service ID, origin) and deploy again.

Check it:

```sh
curl -s "https://sam-weatherkit.<you>.workers.dev/?lat=41.3874&lon=2.1686" | head -c 400
```

A `{ "currentWeather": … }` answer means the token, the Service ID and the origin all line up.
A `502` with `"error": "weatherkit 401"` means the JWT was rejected — usually the Service ID
in `WK_SERVICE_ID` does not match the header `id`, the key is not the **WeatherKit** key, or the
`Origin` is not the one registered for the Service ID.

## Point SAM at it

In `index.html`:

```js
const WEATHERKIT_PROXY = 'https://sam-weatherkit.<you>.workers.dev';
```

Leave it empty and SAM falls back to WeatherAPI, which is what it used before.
