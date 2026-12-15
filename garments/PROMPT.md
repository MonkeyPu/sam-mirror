# Garment template — prompt for a vision AI

Paste everything in the block below into the other AI **with the photo of the clothing attached**.
It answers with a filled-in JSON template. Give SAM that JSON plus the photo.

---

You are given one photo of a single piece of clothing. Fill in the JSON template at the end and
reply with **only** the JSON — no prose, no explanation, no markdown fence.

## What the template is for

A mirror app puts this garment onto a person standing in front of it. It does that by stretching
rectangles of your photo onto the person's body, so it needs to know **which rectangle of the
photo goes where on the body**. That is all you are filling in.

## Coordinates

`"img": [x, y]` — a point in the photo as a fraction of the photo's width and height, from 0 to 1.
`[0, 0]` is the photo's top-left corner, `[1, 1]` its bottom-right, `[0.5, 0.5]` the centre.
Estimate to two decimals; a corner a few percent off is fine.

`"body": [u, v]` — the same corner's position on the person who wears the garment.

- **u runs across the body and matches the photo.** `u = 0` is the garment's left side as you see
  it in the photo, `u = 1` its right side. On an average adult, `u = 0` is the left shoulder joint
  and `u = 1` the right shoulder joint, so the body's shoulder width is exactly `u` 0 → 1. Anything
  wider than the shoulders goes outside that: a short sleeve ends around `u = -0.5` on the photo's
  left or `u = 1.5` on its right.
- **v runs down the torso.** `v = 0` is the line across the shoulders, `v = 1` is the hip line.
  A collar sits above the shoulders (negative `v`, about `-0.08`); a hem below the hips is above
  `v = 1`. A t-shirt body is about `v` 0 → 1.15.

So `u` and `v` are body units: 1 unit of `u` is one shoulder width, 1 unit of `v` is shoulder to
hip. Squared corners stay square: a rectangle of the photo that is as wide as it is tall needs
`u` and `v` ranges of about the same size only if the garment is that shape.

## Panels

A garment is cut into **panels**: each panel is one rectangle of the photo that moves as its own
piece — the body of a shirt, each sleeve, each trouser leg, a collar. One panel would drag the
sleeves into the torso, so give each separate piece its own panel. 1 panel for a simple shape
(a scarf, a hat), 2–4 for a shirt (body, left sleeve, right sleeve) or trousers (two legs).

Each panel is a **quad**: four corners, always listed in the same order in both lists —
top-left, top-right, bottom-right, bottom-left, going clockwise around the panel as it appears in
the photo. `img[0]` is where that top-left corner is in the photo, `body[0]` where that same
corner lands on the wearer; `img[1]`/`body[1]` are the top-right corner, and so on.

Panel rectangles must not overlap each other in the photo.

## Fields

- `id` — short slug of the name, lowercase with hyphens, e.g. `navy-tee`.
- `name` — the garment as a person would call it, e.g. `Navy tee`.
- `slot` — one of `top`, `bottom`, `dress`, `outer`, `shoes`, `accessory`.
- `photo` — leave as `"photo.jpg"`.
- `cutout` — `true` if the garment is on a plain background (it will be cut out automatically),
  `false` if the photo already has a transparent background or the background is busy.
- `opacity` — leave `1`.
- `adjust` — leave as it is; it is a nudge for later hand-tuning.
- `panels` — the panels described above, in the order they should be drawn (under-layers first:
  body, then sleeves).

If the photo shows a garment on a person rather than laid flat, use only the part of the garment
in the photo and treat it as flat.

## Reply with exactly this shape, filled in

```json
{
  "id": "garment-slug",
  "name": "Garment name",
  "slot": "top",
  "photo": "photo.jpg",
  "cutout": true,
  "opacity": 1,
  "adjust": { "u": 0, "v": 0, "su": 1, "sv": 1 },
  "panels": [
    {
      "name": "body",
      "img":  [[0.00, 0.00], [1.00, 0.00], [1.00, 1.00], [0.00, 1.00]],
      "body": [[0.00, 0.00], [1.00, 0.00], [1.00, 1.00], [0.00, 1.00]]
    }
  ]
}
```

## Worked example — a short-sleeved tee, laid flat on white

```json
{
  "id": "navy-tee",
  "name": "Navy tee",
  "slot": "top",
  "photo": "photo.jpg",
  "cutout": true,
  "opacity": 1,
  "adjust": { "u": 0, "v": 0, "su": 1, "sv": 1 },
  "panels": [
    {
      "name": "body",
      "img":  [[0.34, 0.11], [0.66, 0.11], [0.68, 0.86], [0.32, 0.86]],
      "body": [[-0.10, 0.02], [1.10, 0.02], [1.05, 1.15], [-0.05, 1.15]]
    },
    {
      "name": "sleeve-left",
      "img":  [[0.30, 0.14], [0.33, 0.30], [0.19, 0.42], [0.13, 0.30]],
      "body": [[-0.18, 0.02], [-0.12, 0.50], [-0.55, 0.62], [-0.48, 0.16]]
    },
    {
      "name": "sleeve-right",
      "img":  [[0.67, 0.30], [0.70, 0.14], [0.87, 0.30], [0.81, 0.42]],
      "body": [[1.12, 0.50], [1.18, 0.02], [1.48, 0.16], [1.55, 0.62]]
    }
  ]
}
```

Note how the right sleeve is the mirror of the left: its four corners still run clockwise from
its own top-left, and the photo's right side is `u` above 1.

## Trousers

Two panels, one per leg. `v` 0 is still the shoulder line, so the waistband sits at about `v` 0.9,
the knee about `v` 1.9 and the ankle hem about `v` 2.7. `u` 0.5 is the centre line between the legs:
the leg on the photo's left runs from about `u` 0 to `u` 0.5 and the one on its right from `u` 0.5
to `u` 1. Skirts and dresses are one panel, hem at about `v` 1.6 (knee) or lower.
