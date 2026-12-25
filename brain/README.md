# SAM's brain

Local server behind the chat bar in the bottom-left corner of the glass. Loopback only —
`127.0.0.1:8012`. Stdlib Python, no deps.

    python3 brain/sam_brain.py            # serve.command starts it for you

## The key

`brain/.env` (gitignored — never in the repo, never on GitHub Pages):

    SAM_API_KEY=paste-it-here
    SAM_API_BASE=https://api.deepseek.com
    SAM_MODEL=deepseek-chat

The brain re-reads `.env` whenever it changes, so a pasted key works on the next message.

## What it does

`POST /chat` with `{history, scene}` →
`{"say": "<one line>", "actions": [...], "ms": N}` or `{"error": "..."}`.

The model (DeepSeek, JSON mode) gets a short system prompt with the action schema, the top of
`~/Desktop/The Chest/projects/sam/SAM State.md` (cached by mtime, ~1.8 kB), his own memory
(`~/Desktop/The Chest/projects/sam/SAM Memory.md`, same cache, newest lines if it grows past
~2600 chars) and the live scene
the page sends: apps, which cards are open, every settings row with its NAME and value, the
pins, the HUD elements and every item on the glass with its id. The page
runs the actions — `index.html`, section "talking to SAM".

`GET /health` → `{ok, key, model, base, chest}` — `key:false` means `.env` has no key yet.

## Actions

    {"do":"open_app","app":"schedule|settings|weather|library|fitter|health|scanner|wardrobe|power"}   ("open":false to close)
    {"do":"add_item","shape":"square|circle|rect|text","colour":"#RRGGBB","size":0.2,"x":0.5,"y":0.5,"text":"...","attach":"right|left"}
    {"do":"update_item","target":"last|<id>","colour":...,"size":...,"x":...,"y":...,"shape":...,"text":...,"attach":"right|left|none"}
    {"do":"remove_item","target":"last|<id>"}
    {"do":"setting","name":"<NAME>"|"<label>","on":true|false}      ("value":"100%" for VOLUME / SPEED)
    {"do":"pin","name":"<NAME>","on":true|false}
    {"do":"hud","name":"clock|sam|watermark|schedule|timetable|settings|power|library|fitter|health|<pin NAME>","x":0..1,"y":0..1,"size":1.0}
    {"do":"label","name":"<NAME>","text":"🔇"}          # what a pin shows — 12 chars, "" = default
    {"do":"reset"}
    {"do":"close"}
    {"do":"read_source","pattern":"<text in index.html>"}    # brain only: greps the page, one round
    {"do":"source","find":"<exact text>","replace":"<new>"}  # brain only: edits index.html, page reloads
    {"do":"remember","text":"<one fact>"}                     # brain only: appends a dated line to SAM Memory.md

`x`,`y` are 0..1 across the stage (0.5,0.5 = centre); `size` is a fraction of the screen height.
A `text` item puts words on the glass; every other action is something the hands can do too.

## Editing itself

`read_source` and `source` never reach the page: the brain runs them (`brain/sam_brain.py`,
section "editing the page itself"). `read_source` sends the matching lines back to the model
for another round; `source` replaces one exact, unique match in `index.html`, keeps the old
file as `index.html.bak` (gitignored), runs `node --check` on the inline module and rolls the
edit back if the script no longer parses. A reply that changed the page carries
`"reload": true`, and the page reloads itself 1.8 s after SAM speaks.
