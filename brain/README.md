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
`~/Desktop/The Chest/projects/sam/SAM State.md` (cached by mtime, ~1.8 kB) and the live scene
the page sends: apps, settings switches, and every item on the glass with its id. The page
runs the actions — `index.html`, section "talking to SAM".

`GET /health` → `{ok, key, model, base, chest}` — `key:false` means `.env` has no key yet.

## Actions

    {"do":"open_app","app":"fitter|health|scanner|library"}
    {"do":"add_item","shape":"square|circle|rect","colour":"#RRGGBB","size":0.2,"x":0.5,"y":0.5,"attach":"right|left"}
    {"do":"update_item","target":"last|<id>","colour":...,"size":...,"x":...,"y":...,"attach":"right|left|none"}
    {"do":"remove_item","target":"last|<id>"}
    {"do":"setting","name":"<setting label>","on":true|false}
    {"do":"reset"}
    {"do":"close"}

`x`,`y` are 0..1 across the stage (0.5,0.5 = centre); `size` is a fraction of the screen height.
