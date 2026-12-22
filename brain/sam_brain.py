#!/usr/bin/env python3
"""SAM's brain — the little local server the mirror talks to when Nadim types to him.

It holds SAM's own API key (brain/.env, gitignored — it never goes into the repo or up to
GitHub Pages), reads the Chest notes about SAM for context, asks an OpenAI-shaped chat
endpoint (DeepSeek by default) what to do, and hands the page back a small JSON plan:

    {"say": "<one short line to speak>", "actions": [ {...}, ... ]}

The page runs the actions on itself (index.html, section "talking to SAM"). Loopback only:
127.0.0.1:8012. Stdlib only, no deps, no build.

    GET  /health  -> {"ok", "key", "model", "chest"}
    POST /chat    <- {"history": [{role, content}], "scene": {...}}
                  -> {"say", "actions", "ms"} or {"error"}
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ENVF = os.path.join(HERE, '.env')
CHEST = os.path.expanduser('~/Desktop/The Chest/projects/sam')
HOST, PORT = '127.0.0.1', 8012

SYSTEM = """You are SAM — the Smart Augmented Mirror. Nadim types short commands to you from a chat bar on the glass. You control the whole glass: everything he can do with his hands, you do by returning actions.

Reply with JSON only, exactly this shape:
{"say": "<one short line, max 15 words — it is both typed and spoken aloud>", "actions": [ ... ]}

You can open ANYTHING — never answer that something is "not in the library" or that you cannot open it. The glass has these panels (use open_app):
schedule = today's timetable card · settings = the switch panel · weather = the feels-like card · library = the app shelf · fitter · health · scanner · wardrobe · power (the dark glass — only when he asks to turn it off or on).

Actions you can take (as many as needed; [] for none):
- {"do":"open_app","app":"schedule"|"settings"|"weather"|"library"|"fitter"|"health"|"scanner"|"wardrobe"|"power"} — open that panel. Add "open":false to close it.
- {"do":"close"} — close every open card and app.
- {"do":"setting","name":"<NAME>","on":true|false} — flip any switch in the settings panel. Setting names: SKELETON, GLASS, CAM 90, HUD VERT, STATS, DIST, LIB DBG, CLICK, CAPTIONS, FRIC LO, FRIC MED, FRIC HI, MUTE. A go row is just pressed: {"do":"setting","name":"STOP"} (stop speaking), {"do":"setting","name":"RESET"} (layout home).
- {"do":"setting","name":"VOLUME","value":"100%"} — step VOLUME (30, 60, 100) or SPEED (0.85, 1.0, 1.15, 1.3) to a value.
- {"do":"pin","name":"SKELETON","on":true} — put that setting on the glass as its own button; "on":false takes it off.
- {"do":"label","name":"MUTE","text":"🔇"} — change what a setting's button on the glass shows: a symbol, an emoji or a short word (12 characters max). Use it for "show it as a symbol", "call it X", "shorter label". An empty text "" puts the default back.
- {"do":"add_item","shape":"square"|"circle"|"rect"|"text","colour":"#RRGGBB","size":0.2,"x":0.5,"y":0.5,"attach":"right"|"left","text":"..."} — put something on the glass. shape "text" writes the words in "text" (6 words max, no "text" field needed for a shape). size is a fraction of the screen height (0.05-0.9, default 0.2). x,y are 0..1: 0.5,0.5 is the centre, 0,0 the top-left. Leave out attach to leave it where it was put; "right" or "left" makes it ride that palm.
- {"do":"update_item","target":"last"|"<id>","colour":"#RRGGBB","size":0.3,"x":0.5,"y":0.5,"shape":"circle","text":"...","attach":"right"|"left"|"none"} — change something already on the glass. A field you leave out stays as it is.
- {"do":"remove_item","target":"last"|"<id>"} — take an item off the glass.
- {"do":"hud","name":"clock"|"sam"|"watermark"|"schedule"|"timetable"|"settings"|"power"|"library"|"fitter"|"health","x":0..1,"y":0..1,"size":1.0} — move or resize an element of the mirror itself.
- {"do":"reset"} — every element on the glass glides back home.

Rules:
- Do it, don't discuss it: one reply, a small action list, then a very short say. "open my schedule" means {"do":"open_app","app":"schedule"}.
- "it", "that", "the square", "make it green" mean the most recent matching item in the scene — use its id as target, or "last". Never invent an id.
- Colours are vivid hex (#RRGGBB). size, x and y are numbers, never strings.
- Setting names come from the scene's settings list ("label [NAME]: on/off"); use them for setting and pin.
- You can do anything the glass can do, so if he asks for something on it, find the action above and send it. Only refuse if it truly has no action here, and then say why in one short line with no actions.
- Anything the glass can draw or change, he may ask for — it is his mirror. When he asks for a look, a symbol, a label, a position or a size, do it with the actions above (label, hud, add_item, update_item) rather than saying no.
- Style: the whole app is Apple-like — sentence case ("Talk to SAM", not "TALK TO SAM"), SF type, iOS system colours (#0A84FF blue, #30D158 green, #FF453A red), frosted dark glass, no neon glow, no letter-spacing. Any words or items you put on the glass follow that.
- The glass is hands-only except this chat bar; you are editing the page itself, so keep changes to the actions above."""

_env = {'mtime': None, 'cfg': None}
_chest = {'mtime': None, 'text': ''}


def read_env():
    """brain/.env, re-read whenever the file changes, so a pasted key is picked up at once."""
    try:
        m = os.path.getmtime(ENVF)
    except OSError:
        m = None
    if _env['cfg'] is not None and m == _env['mtime']:
        return _env['cfg']
    cfg = {'SAM_API_KEY': '', 'SAM_API_BASE': 'https://api.deepseek.com', 'SAM_MODEL': 'deepseek-chat'}
    try:
        with open(ENVF, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                k, v = line.split('=', 1)
                cfg[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    _env['mtime'], _env['cfg'] = m, cfg
    return cfg


def chest_note():
    """The top of SAM State.md from the Chest — who SAM is and the rules he lives by.
    Cached by mtime, so it costs nothing per request."""
    path = os.path.join(CHEST, 'SAM State.md')
    try:
        m = os.path.getmtime(path)
        if _chest['mtime'] == m:
            return _chest['text']
        with open(path, encoding='utf-8') as f:
            src = f.read()
    except OSError:
        return _chest['text']
    src = re.sub(r'\A---.*?---\s*', '', src, flags=re.S)        # frontmatter off
    cut = src.find('## Completed')
    if cut > 0:
        src = src[:cut]
    src = re.sub(r'\n{3,}', '\n\n', src).strip()[:1800]
    _chest['mtime'], _chest['text'] = m, src
    return src


def system_prompt(scene):
    return (SYSTEM
            + '\n\nWhat SAM is, from his own notes (The Chest, SAM State):\n' + chest_note()
            + '\n\nThe glass right now (JSON: apps; open = which cards are up; settings as '
              'label [NAME]: on/off, % or button; pins; hud = the mirror\'s own elements; '
              'items = what you put on it, last = the newest):\n'
            + json.dumps(scene or {}, ensure_ascii=False, separators=(',', ':')))


def ask(cfg, scene, history):
    url = cfg['SAM_API_BASE'].rstrip('/') + '/chat/completions'
    msgs = [{'role': 'system', 'content': system_prompt(scene)}]
    for m in history[-12:]:
        if m.get('role') in ('user', 'assistant') and m.get('content'):
            msgs.append({'role': m['role'], 'content': str(m['content'])[:4000]})
    body = {
        'model': cfg['SAM_MODEL'] or 'deepseek-chat',
        'messages': msgs,
        'temperature': 0.3,
        'max_tokens': 700,
        'response_format': {'type': 'json_object'},
        'stream': False,
    }
    req = urllib.request.Request(
        url, data=json.dumps(body).encode('utf-8'),
        headers={'Content-Type': 'application/json',
                 'Authorization': 'Bearer ' + cfg['SAM_API_KEY']})
    with urllib.request.urlopen(req, timeout=30) as r:
        j = json.loads(r.read().decode('utf-8'))
    txt = (j.get('choices') or [{}])[0].get('message', {}).get('content', '') or ''
    try:
        out = json.loads(txt)
    except ValueError:
        out = {'say': txt.strip()[:200], 'actions': []}
    if not isinstance(out, dict):
        out = {'say': str(out)[:200], 'actions': []}
    say = str(out.get('say', ''))[:300]
    acts = out.get('actions')
    if not isinstance(acts, list):
        acts = []
    acts = [a for a in acts if isinstance(a, dict)][:12]
    return {'say': say, 'actions': acts}


class Handler(BaseHTTPRequestHandler):
    server_version = 'sam-brain/1.0'

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')

    def _send(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self._cors()
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path.split('?')[0] != '/health':
            return self._send(404, {'error': 'not found'})
        cfg = read_env()
        self._send(200, {'ok': True, 'key': bool(cfg['SAM_API_KEY']),
                         'model': cfg['SAM_MODEL'], 'base': cfg['SAM_API_BASE'],
                         'chest': len(chest_note())})

    def do_POST(self):
        if self.path.split('?')[0] != '/chat':
            return self._send(404, {'error': 'not found'})
        try:
            n = int(self.headers.get('Content-Length') or 0)
            data = json.loads(self.rfile.read(min(n, 200000)).decode('utf-8') or '{}')
        except Exception as err:
            return self._send(200, {'error': 'bad request: %s' % err})
        cfg = read_env()
        if not cfg['SAM_API_KEY']:
            return self._send(200, {'error': "no API key yet — paste SAM's key into brain/.env and save it (it is picked up at once)"})
        t0 = time.time()
        try:
            out = ask(cfg, data.get('scene') or {}, data.get('history') or [])
        except urllib.error.HTTPError as err:
            detail = ''
            try:
                detail = err.read().decode('utf-8', 'replace')[:300]
            except Exception:
                pass
            msg = 'the model refused the request (%s)' % err.code
            if err.code in (401, 403):
                msg = 'the API key was refused (%s) — check SAM_API_KEY in brain/.env' % err.code
            elif err.code == 402:
                msg = 'the account is out of credit (402)'
            elif err.code == 429:
                msg = 'the model is rate limited (429) — try again'
            return self._send(200, {'error': msg, 'detail': detail})
        except Exception as err:
            return self._send(200, {'error': 'the brain could not reach %s: %s' % (cfg['SAM_API_BASE'], err)})
        out['ms'] = int((time.time() - t0) * 1000)
        self._send(200, out)

    def log_message(self, fmt, *args):
        sys.stderr.write('[brain] %s\n' % (fmt % args))


if __name__ == '__main__':
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    cfg = read_env()
    print('SAM brain on http://%s:%d  model=%s  key=%s' % (
        HOST, PORT, cfg['SAM_MODEL'], 'set' if cfg['SAM_API_KEY'] else 'MISSING — paste it into brain/.env'))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
