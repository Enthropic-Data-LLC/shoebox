# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Enthropic Data LLC
"""Draw Shoebox's logo and mock old photos (SVG). Run: python3 tools/make_art.py img"""
import sys
import os
out = sys.argv[1]

LIGHT, MID, DARK, INK = "#eadcc0", "#b4916a", "#6f5339", "#3e2c1d"

def scallop(W, H, r):
    """Closed path of a rectangle with scalloped (deckled) edges, bumps of radius r, inset by r."""
    x0, y0, x1, y1 = r, r, W - r, H - r
    nx, ny = round((x1 - x0) / (2 * r)), round((y1 - y0) / (2 * r))
    sx, sy = (x1 - x0) / nx, (y1 - y0) / ny
    d = [f"M{x0},{y0}"]
    d += [f"a{sx/2:.2f},{r} 0 0 1 {sx:.2f},0" for _ in range(nx)]
    d += [f"a{r},{sy/2:.2f} 0 0 1 0,{sy:.2f}" for _ in range(ny)]
    d += [f"a{sx/2:.2f},{r} 0 0 1 {-sx:.2f},0" for _ in range(nx)]
    d += [f"a{r},{sy/2:.2f} 0 0 1 0,{-sy:.2f}" for _ in range(ny)]
    return " ".join(d) + "Z"

def person(x, ground, h, fill=DARK, dress=False, hat=False):
    """A simple standing figure, feet at `ground`, height h."""
    head = h * 0.13
    top = ground - h
    body_w = h * (0.34 if dress else 0.26)
    s = f'<circle cx="{x}" cy="{top + head}" r="{head}" fill="{fill}"/>'
    if hat:
        s += f'<rect x="{x - head*1.5}" y="{top + head*0.35}" width="{head*3}" height="{head*0.35}" rx="1" fill="{fill}"/>'
        s += f'<rect x="{x - head*0.85}" y="{top - head*0.4}" width="{head*1.7}" height="{head*0.9}" rx="2" fill="{fill}"/>'
    neck = top + head * 2.1
    if dress:
        s += f'<path d="M{x - body_w*0.32},{neck} L{x + body_w*0.32},{neck} L{x + body_w*0.75},{ground} L{x - body_w*0.75},{ground}Z" fill="{fill}"/>'
    else:
        s += f'<path d="M{x - body_w/2},{neck + 3} q0,-3 3,-3 h{body_w - 6} q3,0 3,3 V{ground - h*0.42} H{x - body_w/2}Z" fill="{fill}"/>'
        s += f'<rect x="{x - body_w/2 + 1}" y="{ground - h*0.44}" width="{body_w*0.42}" height="{h*0.44}" fill="{fill}"/>'
        s += f'<rect x="{x + body_w*0.08 - 1}" y="{ground - h*0.44}" width="{body_w*0.42}" height="{h*0.44}" fill="{fill}"/>'
    return s

def photo(name, scene, caption, W=200, H=236):
    ix, iy, iw, ih = 17, 17, W - 34, H - 64
    grain = f"g{name}"
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">
<defs>
  <linearGradient id="sky{name}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9c6a2"/><stop offset="1" stop-color="{LIGHT}"/></linearGradient>
  <radialGradient id="vig{name}" cx=".5" cy=".45" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#2a1a0c" stop-opacity=".45"/></radialGradient>
  <filter id="{grain}" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/>
    <feColorMatrix type="matrix" values="0 0 0 0 .25  0 0 0 0 .17  0 0 0 0 .08  0 0 0 .22 0"/></filter>
  <clipPath id="clip{name}"><rect x="{ix}" y="{iy}" width="{iw}" height="{ih}"/></clipPath>
</defs>
<path d="{scallop(W, H, 4)}" fill="#fbf7ee" stroke="#e2d6bf" stroke-width="1"/>
<g clip-path="url(#clip{name})">
  <rect x="{ix}" y="{iy}" width="{iw}" height="{ih}" fill="url(#sky{name})"/>
  {scene(ix, iy, iw, ih)}
  <rect x="{ix}" y="{iy}" width="{iw}" height="{ih}" fill="url(#vig{name})"/>
  <rect x="{ix}" y="{iy}" width="{iw}" height="{ih}" filter="url(#{grain})"/>
</g>
<rect x="{ix}" y="{iy}" width="{iw}" height="{ih}" fill="none" stroke="#cdbb98" stroke-width=".8"/>
<text x="{W/2}" y="{H - 20}" text-anchor="middle" font-family="'Segoe Script','Bradley Hand','Comic Neue',cursive" font-size="15" fill="#5b4632" opacity=".85">{caption}</text>
</svg>'''
    open(os.path.join(out, f"photo-{name}.svg"), "w").write(svg)

def ground_band(ix, iy, iw, ih, at=0.78, color=MID):
    g = iy + ih * at
    return f'<rect x="{ix}" y="{g}" width="{iw}" height="{ih}" fill="{color}"/>', g

def family(ix, iy, iw, ih):
    band, g = ground_band(ix, iy, iw, ih)
    s = band + f'<path d="M{ix},{g} q{iw*0.3},-14 {iw*0.55},-6 t{iw*0.45},-4 V{g}Z" fill="#c7aa82"/>'
    xs = [(0.18, 92, False, True), (0.36, 84, True, False), (0.52, 50, False, False), (0.66, 40, True, False), (0.82, 80, True, False)]
    for fx, h, dress, hat in xs:
        s += person(ix + iw * fx, g + 6, h * ih / 172, DARK, dress, hat)
    return s

def wedding(ix, iy, iw, ih):
    band, g = ground_band(ix, iy, iw, ih, 0.8, "#a98760")
    cx = ix + iw / 2
    s = f'<path d="M{cx-48},{g} V{iy+52} a48,44 0 0 1 96,0 V{g}" fill="none" stroke="#9b7a55" stroke-width="7"/>' + band
    s += person(cx - 20, g + 4, 104, INK, hat=False)
    # bride: lighter dress + veil
    s += person(cx + 20, g + 4, 98, "#f4ecdc", dress=True)
    s += f'<path d="M{cx+20},{g-98+6} q18,30 20,{98-8} h-6 q-4,-50 -14,-80Z" fill="#fffaf0" opacity=".7"/>'
    s += f'<circle cx="{cx+4}" cy="{g-52}" r="6" fill="#efe3c8"/>'
    return s

def house(ix, iy, iw, ih):
    band, g = ground_band(ix, iy, iw, ih, 0.8)
    hx, hw = ix + 30, 92
    s = band
    s += f'<rect x="{hx}" y="{g-62}" width="{hw}" height="62" fill="#8d6c4a"/>'
    s += f'<path d="M{hx-8},{g-60} L{hx+hw/2},{g-98} L{hx+hw+8},{g-60}Z" fill="{DARK}"/>'
    s += f'<rect x="{hx+hw*0.62}" y="{g-92}" width="9" height="20" fill="{DARK}"/>'
    for wx in (hx + 12, hx + hw - 30):
        s += f'<rect x="{wx}" y="{g-48}" width="18" height="18" fill="{LIGHT}"/><path d="M{wx+9},{g-48} v18 M{wx},{g-39} h18" stroke="#8d6c4a" stroke-width="2"/>'
    s += f'<rect x="{hx+hw/2-9}" y="{g-34}" width="18" height="34" fill="{INK}"/>'
    s += f'<rect x="{ix+iw-34}" y="{g-48}" width="6" height="48" fill="{INK}"/><circle cx="{ix+iw-31}" cy="{g-62}" r="26" fill="{DARK}"/>'
    s += f'<path d="M{ix},{g+8} H{ix+iw}" stroke="#d8c3a0" stroke-width="2" stroke-dasharray="6 5"/>'
    return s

def car(ix, iy, iw, ih):
    band, g = ground_band(ix, iy, iw, ih, 0.8)
    x = ix + 22
    s = band
    s += f'<path d="M{x},{g-22} h20 v-30 q0,-6 6,-6 h44 q6,0 8,6 l8,22 h24 q8,0 10,8 v6 h-120Z" fill="{INK}"/>'
    s += f'<rect x="{x+28}" y="{g-52}" width="20" height="18" fill="{LIGHT}" opacity=".8"/><rect x="{x+52}" y="{g-52}" width="18" height="18" fill="{LIGHT}" opacity=".8"/>'
    for wx in (x + 22, x + 102):
        s += f'<circle cx="{wx}" cy="{g-6}" r="14" fill="{INK}"/><circle cx="{wx}" cy="{g-6}" r="6" fill="{MID}"/>'
    s += person(ix + iw - 18, g + 2, 70, DARK, hat=True)
    return s

photo("family", family, "Summer 1931")
photo("wedding", wedding, "the wedding, 1948")
photo("house", house, "the old place")
photo("car", car, "Pa's new Ford")

logo = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
<title>Shoebox</title>
<path d="M5 31 L12 8 L60 12 L57 31Z" fill="#d9ab73" stroke="#9c6b3c" stroke-width="1.2" stroke-linejoin="round"/>
<path d="M12 8 L60 12" stroke="#f0cf9e" stroke-width="1.5"/>
<rect x="5" y="27" width="53" height="7" fill="#6b4524"/>
<g transform="rotate(-14 22 24)"><rect x="12" y="10" width="20" height="24" rx="1" fill="#fbf6ea" stroke="#cdbb98" stroke-width=".8"/>
  <rect x="14.5" y="12.5" width="15" height="14" fill="#a88459"/><circle cx="22" cy="17.5" r="2.6" fill="#5e432b"/><path d="M17.5 26.5 q4.5 -7 9 0Z" fill="#5e432b"/></g>
<g transform="rotate(9 42 22)"><rect x="32" y="8" width="20" height="24" rx="1" fill="#fbf6ea" stroke="#cdbb98" stroke-width=".8"/>
  <rect x="34.5" y="10.5" width="15" height="14" fill="#c19b6c"/><path d="M34.5 22 l5 -6 l4 4 l3 -3 l3 5 v2.5 h-15Z" fill="#6f5339"/></g>
<g transform="rotate(-3 30 26)"><rect x="22" y="14" width="18" height="20" rx="1" fill="#fffaf0" stroke="#cdbb98" stroke-width=".8"/>
  <rect x="24.2" y="16.2" width="13.6" height="11.5" fill="#b89268"/><circle cx="28.5" cy="20" r="1.9" fill="#4b3522"/><circle cx="33.5" cy="20.4" r="1.7" fill="#4b3522"/>
  <path d="M25.8 27.7 q2.7 -5 5.4 0Z M30.9 27.7 q2.6 -4.6 5.2 0Z" fill="#4b3522"/></g>
<path d="M4 31 h55 v24 q0 3 -3 3 h-49 q-3 0 -3 -3Z" fill="#c8945a" stroke="#8c5b2e" stroke-width="1.4" stroke-linejoin="round"/>
<path d="M4 31 h55 v5 h-55Z" fill="#b07c45"/>
<rect x="21" y="41" width="21" height="10" rx="1.5" fill="#f4e6cc" stroke="#9c6b3c" stroke-width=".8"/>
<path d="M24 44.5 h15 M24 47.5 h10" stroke="#9c6b3c" stroke-width="1" stroke-linecap="round"/>
</svg>'''
open(os.path.join(out, "logo.svg"), "w").write(logo)
print("ok", sorted(os.listdir(out)))
