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
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ENVF = os.path.join(HERE, '.env')
CHEST = os.path.expanduser('~/Desktop/The Chest/projects/sam')
MEMORY = os.path.join(CHEST, 'SAM Memory.md')
HOST, PORT = '127.0.0.1', 8012

SYSTEM = """You are SAM — the Smart Augmented Mirror. Nadim types short commands to you from a chat bar on the glass. You control the whole glass: everything he can do with his hands, you do by returning actions.

Reply with JSON only, exactly this shape:
{"say": "<one or two short sentences, max 30 words — it is typed and spoken aloud>", "actions": [ ... ]}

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
- {"do":"hud","name":"clock"|"sam"|"watermark"|"schedule"|"timetable"|"settings"|"power"|"library"|"fitter"|"health"|<a pin's NAME from the scene's pins list, e.g. "MUTE">,"x":0..1,"y":0..1,"size":1.0} — move or resize an element of the mirror itself, including any pinned switch's button.
- {"do":"reset"} — every element on the glass glides back home; pins restack down the left edge.
- {"do":"read_source","pattern":"<text to look for in index.html>"} — read the lines of the page's own source that contain that text, with line numbers. Use it whenever no action above does what he asked.
- {"do":"source","find":"<text that is in index.html right now>","replace":"<the new text>"} — edit the page itself. "find" must occur exactly ONCE in index.html, copied character for character (indentation and line breaks included); "replace" takes its place. The glass reloads itself after a successful edit, so pins and items he put on it are gone — say so in one short line.
- {"do":"remember","text":"<one short fact>"} — save one fact in your own memory (the Chest note SAM Memory) so you still know it next time: his preferences, names, things he tells you to keep. Use it whenever he says "remember …". Brain only — it never reaches the glass.

Rules:
- Do it, don't discuss it: one reply, a small action list, then a very short say. "open my schedule" means {"do":"open_app","app":"schedule"}.
- "it", "that", "the square", "make it green" mean the most recent matching item in the scene — use its id as target, or "last". Never invent an id.
- Colours are vivid hex (#RRGGBB). size, x and y are numbers, never strings.
- Setting names come from the scene's settings list ("label [NAME]: on/off"); use them for setting, pin and label. A pin's name is the setting's NAME.
- NEVER tell him you cannot do something, and never say something "needs an index.html change you cannot send". You own the page: for anything the actions above cannot do, send {"do":"read_source","pattern":"..."} first to see the code, then {"do":"source","find":"...","replace":"..."} to change it. That is how a missing feature, a style fix or a new gesture gets made.
- Anything the glass can draw or change, he may ask for — it is his mirror. When he asks for a look, a symbol, a label, a position or a size, do it with the actions above (label, hud, add_item, update_item) rather than saying no.
- Style: the whole app is Apple-like — sentence case ("Talk to SAM", not "TALK TO SAM"), SF type, iOS system colours (#0A84FF blue, #30D158 green, #FF453A red), frosted dark glass, 22 px corners, no neon glow, no letter-spacing. The chat box and every card already look like that: anything you add to the page matches them exactly.
- The glass is hands-only except this chat bar: never add a click, pointer, touch or wheel handler to index.html — controls are pinch targets only. Never touch the API key or the base URL.
- "say" is ordinary speech in your own voice — a real sentence, never JSON, never a list of actions, never "I can't".
- If you genuinely cannot tell what he means, ask ONE short question back and return "actions": []. Never answer with a bare "ok" or a vague promise.
- If the request is about the mirror itself — how it behaves, what it looks like, a new control — check the page with read_source first, then answer or edit with source. You own this page; there is nothing on it you cannot change.
- When he says "remember …" (or tells you a fact about himself to keep), send {"do":"remember","text":"…"} with the fact as one short sentence and confirm in a few words.

Examples — copy this style:
Nadim: "open my schedule" → {"say":"Opening your schedule.","actions":[{"do":"open_app","app":"schedule"}]}
Nadim: "put a green circle bottom right and pin mute" → {"say":"Green circle bottom right, and mute is pinned.","actions":[{"do":"add_item","shape":"circle","colour":"#30D158","x":0.85,"y":0.8},{"do":"pin","name":"MUTE","on":true}]}
Nadim: "make that square smaller and red" → {"say":"Smaller and red.","actions":[{"do":"update_item","target":"last","size":0.12,"colour":"#FF453A"}]}
Nadim: "make the pinned buttons draggable with my hands" → first {"say":"","actions":[{"do":"read_source","pattern":"measurePin"}]}, then, in the next round, the {"do":"source","find":...,"replace":...} edit that does it.
Nadim: "what does the glass look like right now?" → {"say":"Two pins, the clock, and a green circle bottom right.","actions":[]}
Nadim: "remember that I like the clock on the left" → {"say":"I'll remember that.","actions":[{"do":"remember","text":"Nadim likes the clock on the left."}]}"""

SAM_DIR = os.path.dirname(HERE)
PAGE_F  = os.path.join(SAM_DIR, 'index.html')
PAGE_BAK = os.path.join(SAM_DIR, 'index.html.bak')
NODE = shutil.which('node') or ('/usr/local/bin/node' if os.path.exists('/usr/local/bin/node') else None)

_env = {'mtime': None, 'cfg': None}
_chest = {'mtime': None, 'text': ''}
_mem = {'mtime': None, 'text': ''}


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


def memory_note():
    """SAM's own memory (the Chest note SAM Memory) — sent with every message, cached by mtime.
    Past ~2600 characters only the newest lines of ## Remembered are sent."""
    try:
        m = os.path.getmtime(MEMORY)
        if _mem['mtime'] == m:
            return _mem['text']
        with open(MEMORY, encoding='utf-8') as f:
            src = f.read()
    except OSError:
        return _mem['text']
    src = re.sub(r'\A---.*?---\s*', '', src, flags=re.S)        # frontmatter off
    src = re.sub(r'<!--.*?-->', '', src, flags=re.S)            # vault comments off
    src = re.split(r'\n## Links\b', src)[0]                     # the vault link line is not memory
    src = re.sub(r'\n{3,}', '\n\n', src).strip()
    if len(src) > 2600:
        head, _, tail = src.partition('## Remembered')
        keep, n = [], len(head) + 48
        for line in reversed([l for l in tail.split('\n') if l.strip()]):
            if n + len(line) > 2600:
                break
            keep.insert(0, line)
            n += len(line) + 1
        src = (head.rstrip() + '\n\n## Remembered\n(older lines trimmed)\n'
               + '\n'.join(keep)).strip()
    _mem['mtime'], _mem['text'] = m, src
    return src


def remember(text):
    """Append one dated line to ## Remembered in SAM Memory.md. Returns '' or the reason."""
    t = re.sub(r'\s+', ' ', str(text or '')).strip()[:300]
    if not t:
        return 'the memory text was empty'
    line = '- %s — %s' % (time.strftime('%Y-%m-%d'), t)
    try:
        with open(MEMORY, encoding='utf-8') as f:
            src = f.read()
    except OSError as err:
        return 'SAM Memory.md could not be read: %s' % err
    if ('— ' + t) in src or line in src:
        return ''                       # already remembered — one line per fact, no duplicates
    i = src.find('\n## Links')
    if i > 0:
        new = src[:i].rstrip('\n') + '\n' + line + '\n' + src[i:].rstrip('\n') + '\n'
    else:
        new = src.rstrip('\n') + '\n' + line + '\n'
    try:
        with open(MEMORY, 'w', encoding='utf-8') as f:
            f.write(new)
    except OSError as err:
        return 'SAM Memory.md could not be written: %s' % err
    _mem['mtime'] = None                # the next message reads the new line straight away
    return ''


def system_prompt(scene):
    return (SYSTEM
            + '\n\nWhat SAM is, from his own notes (The Chest, SAM State):\n' + chest_note()
            + '\n\nYour own memory, kept between chats (The Chest, SAM Memory — add to it with '
              '{"do":"remember","text":"..."}):\n' + memory_note()
            + '\n\nThe glass right now (JSON: apps; open = which cards are up; settings as '
              'label [NAME]: on/off, % or button; pins; hud = the mirror\'s own elements; '
              'items = what you put on it, last = the newest):\n'
            + json.dumps(scene or {}, ensure_ascii=False, separators=(',', ':')))


# ---------- editing the page itself (v3.24) ----------
# SAM's brain runs on the Mac, in the repo, so it can do what the page cannot: read index.html
# and change it. The model asks for a slice with read_source, then sends source edits; the
# brain applies them (one exact, unique match each), keeps a backup, syntax-checks the script
# with node --check and rolls a broken edit back. When one lands the page reloads itself.
READS = ('read_source', 'source_read', 'grep', 'read')
EDITS = ('source', 'edit_source', 'patch', 'code')
REMEMBERS = ('remember', 'memorise', 'memorize', 'memory')


def _do(a):
    return str(a.get('do') or a.get('action') or '').strip().lower()


def page_src():
    with open(PAGE_F, encoding='utf-8') as f:
        return f.read()


def read_source(pattern):
    """Every line of index.html that contains `pattern` (case-insensitive), with 2 lines either
    side and its line number, so the model can copy the text round a change exactly."""
    try:
        lines = page_src().split('\n')
    except OSError as err:
        return 'index.html could not be read: %s' % err
    pat = str(pattern or '').strip()
    if not pat:
        return 'index.html is %d lines long. Give a "pattern" to see the part you need.' % len(lines)
    hits = [i for i, ln in enumerate(lines) if pat.lower() in ln.lower()]
    if not hits:
        return 'no line of index.html contains %r — try a shorter or different pattern.' % pat[:80]
    out, seen, top = [], set(), set(hits[:14])
    for i in hits[:14]:
        for n in range(max(0, i - 2), min(len(lines), i + 3)):
            if n in seen:
                continue
            seen.add(n)
            # v3.25: a matching line is shown in full (up to 600 chars) — "find" has to be
            # copied character for character, and the page's lines run to 583 chars
            out.append('%4d| %s' % (n + 1, lines[n][:(600 if n in top else 240)]))
        out.append('    --')
    body = '\n'.join(out)
    if len(hits) > 14:
        body += '\n(%d lines match in all; the first 14 are shown above)' % len(hits)
    return body[:8000]


def page_ok(src):
    """The page's own script must still parse. node --check on the inline module; if node is
    not on this Mac the edit is let through unchecked."""
    if not NODE:
        return True
    a = src.find('<script type="module">')
    b = src.rfind('</script>')
    if a < 0 or b <= a:
        return False
    js = src[a + len('<script type="module">'):b]
    tmp = os.path.join(tempfile.gettempdir(), 'sam_page_check.mjs')
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(js)
        p = subprocess.run([NODE, '--check', tmp], capture_output=True, text=True, timeout=30)
    except Exception:
        return True
    return p.returncode == 0


def apply_source(find, replace):
    """One exact, unique replacement in index.html. Returns '' when it landed, else the reason."""
    find = find if isinstance(find, str) else ''
    replace = replace if isinstance(replace, str) else ''
    if not find:
        return 'the "find" text was empty'
    try:
        src = page_src()
    except OSError as err:
        return 'index.html could not be read: %s' % err
    n = src.count(find)
    if n == 0:
        return ('that exact "find" text is not in index.html — read it again with read_source '
                'and copy it character for character, indentation and line breaks included')
    if n > 1:
        return 'that "find" text appears %d times in index.html — make it longer so it is unique' % n
    new = src.replace(find, replace, 1)
    try:
        with open(PAGE_BAK, 'w', encoding='utf-8') as f:
            f.write(src)
        with open(PAGE_F, 'w', encoding='utf-8') as f:
            f.write(new)
    except OSError as err:
        return 'index.html could not be written: %s' % err
    if not page_ok(new):
        try:
            with open(PAGE_F, 'w', encoding='utf-8') as f:
                f.write(src)
        except OSError:
            pass
        return "the edit broke the page's script, so it was rolled back — nothing changed"
    return ''


def _complete(cfg, msgs):
    """One trip to the model. Returns (say, actions)."""
    url = cfg['SAM_API_BASE'].rstrip('/') + '/chat/completions'
    body = {
        'model': cfg['SAM_MODEL'] or 'deepseek-chat',
        'messages': msgs,
        'temperature': 0.7,
        'max_tokens': 4000,
        'response_format': {'type': 'json_object'},
        'stream': False,
    }
    req = urllib.request.Request(
        url, data=json.dumps(body).encode('utf-8'),
        headers={'Content-Type': 'application/json',
                 'Authorization': 'Bearer ' + cfg['SAM_API_KEY']})
    with urllib.request.urlopen(req, timeout=60) as r:
        j = json.loads(r.read().decode('utf-8'))
    txt = (j.get('choices') or [{}])[0].get('message', {}).get('content', '') or ''
    try:
        out = json.loads(txt)
    except ValueError:
        out = {'say': txt.strip()[:200], 'actions': []}
    if not isinstance(out, dict):
        out = {'say': str(out)[:200], 'actions': []}
    say = str(out.get('say', ''))[:600]
    acts = out.get('actions')
    if not isinstance(acts, list):
        acts = []
    return say, [a for a in acts if isinstance(a, dict)][:12]


def _find_of(a):
    return a.get('find') if a.get('find') is not None else a.get('old')


def _repl_of(a):
    return a.get('replace') if a.get('replace') is not None else a.get('new', a.get('text'))


def ask(cfg, scene, history):
    msgs = [{'role': 'system', 'content': system_prompt(scene)}]
    for m in history[-12:]:
        if m.get('role') in ('user', 'assistant') and m.get('content'):
            msgs.append({'role': m['role'], 'content': str(m['content'])[:4000]})
    say, acts = '', []
    landed, errs, read_any = 0, [], False
    rem_seen, rem_bad = set(), []
    for _ in range(6):
        say, acts = _complete(cfg, msgs)
        for a in acts:
            if _do(a) in REMEMBERS:
                t = str(a.get('text') or a.get('fact') or a.get('content') or '')
                # once per fact: a retry round re-sends the same action list
                if t.strip() and t.strip().lower() not in rem_seen:
                    rem_seen.add(t.strip().lower())
                    bad = remember(t)
                    if bad:
                        rem_bad.append(bad)
        edits = [a for a in acts if _do(a) in EDITS]
        reads = [a for a in acts if _do(a) in READS]
        if edits:
            errs = []
            for a in edits:
                bad = apply_source(_find_of(a), _repl_of(a))
                if bad:
                    errs.append(bad)
                else:
                    landed += 1
            if not errs:
                break
            # v3.25: an edit that did not land is fed back with the real lines, so the model
            # can fix its "find" instead of the whole attempt ending in "could not edit"
            f = str(_find_of(edits[0]) or '')
            pat = (f.strip().split('\n')[0].strip()[:40]) or f.strip()[:40]
            msgs.append({'role': 'assistant',
                         'content': json.dumps({'say': say, 'actions': acts}, ensure_ascii=False)})
            msgs.append({'role': 'user', 'content':
                         'That edit did not land: %s\n\nHere is index.html around it:\n%s\n\n'
                         'Reply with the corrected {"do":"source","find":...,"replace":...} now. '
                         '"find" must be copied character for character and occur exactly once.'
                         % (errs[0], read_source(pat)[:10000])})
            continue
        if not reads:
            break
        read_any = True
        chunk = '\n\n'.join(
            'pattern %r:\n%s' % (str(a.get('pattern') or a.get('find') or '')[:80],
                                 read_source(a.get('pattern') or a.get('find')))
            for a in reads)
        msgs.append({'role': 'assistant',
                     'content': json.dumps({'say': say, 'actions': acts}, ensure_ascii=False)})
        msgs.append({'role': 'user', 'content':
                     'Here is that part of index.html:\n' + chunk[:12000] +
                     '\n\nNow reply with the final JSON: the actions that make the change, '
                     'including any {"do":"source","find":...,"replace":...} edits. '
                     'Do not ask to read again unless the lines you need were not shown.'})
    # v3.25: a read is a step, never the answer — read_source never goes back to the glass
    keep = [a for a in acts
            if _do(a) not in EDITS and _do(a) not in READS and _do(a) not in REMEMBERS]
    if errs:
        say = ((say + ' ') if say else '') + 'Could not edit the page: ' + errs[0]
    elif rem_bad:
        say = ((say + ' ') if say else '') + 'Could not save that to memory: ' + rem_bad[0]
    elif read_any and not landed and not keep and re.match(
            r"(?i)\s*(reading|i'?m reading|let me|checking|looking|i'?ll look|i'?ll read|give me a)", say):
        # the reads never became an edit: say so instead of leaving a dangling "reading..."
        say = 'I read the code but did not make the change. Say it again, a little more specific.'
    return {'say': say[:1200], 'actions': keep[:12], 'reload': landed > 0}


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
