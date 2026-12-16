# Garments — clothes Fitter puts on the person

Fitter reads the body with MediaPipe's pose model. A garment is a photo of a piece of clothing
plus the **filled template** that says which rectangle of that photo goes where on the body. The
app stretches the photo onto the person with it.

## Adding one

1. Ask a vision AI to fill in the template: paste `PROMPT.md` into it **with the photo attached**.
   It replies with JSON only.
2. Make a folder `garments/<id>/` — `<id>` is the `id` the AI wrote, e.g. `navy-tee`.
3. Put the photo in it as `photo.jpg` (or whatever `photo` in the JSON says; PNG is fine) and the
   JSON in it as `spec.json`.
4. Add the id to `garments/index.json`: `{ "garments": ["navy-tee"] }` — several ids, drawn in
   that order.
5. Push. Open Fitter on the mirror: the clothes appear on the person once the body is tracked,
   and the status line names what is worn.

## The photo

Photograph the garment **laid flat, front on**, on a plain background that contrasts with it
(white works for dark clothes). `cutout: true` makes the app flood-fill the background out from
the border, so the garment is drawn without its box. A PNG that is already a cut-out keeps its
own transparency. If the background is busy, use `"cutout": false` and shoot on a transparent
background yourself.

## The spec

`garments/PROMPT.md` is the whole contract, in the words the other AI gets. In short:

- `id`, `name`, `slot` (`top` / `bottom` / `dress` / `outer` / `shoes` / `accessory`), `photo`.
- `color` (optional `#RRGGBB`) and `type` (optional, e.g. `hoodie`) — the magic wand uses them to
  build a fit; left out, Fitter reads the colour off the photo and guesses the type from the name.
  **v3.0: the whole photo is laid on the person where `slot` says** (top → torso, bottom → legs,
  shoes → feet, …); `panels` is no longer used, it stays in the template for later.
- `panels` — one quad per piece (body, each sleeve, each leg). Each quad has four corners in the
  same order in both lists: `img` in photo fractions (0–1, origin top-left), `body` in body units
  (`u` 0 = wearer's shoulder on the photo's left side, `u` 1 the other one; `v` 0 = shoulder line,
  `v` 1 = hip line, so a hem is above 1 and a leg below it).
- `adjust` — `{ u, v, su, sv }`: nudges every corner of the garment, `u`/`v` shift it and `su`/`sv`
  scale it about the body's shoulder line. For hand-tuning a garment that sits a little off.
- `opacity` — 1 by default.

The mirror shows the person reflected, so the photo's left side lands on the wearer's right
shoulder (landmark 12). The app does that; the template does not need to care.
