"""Checks areas.py on the kinds of drawing editors write: python3 areas_check.py"""
import sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent)); import areas, xml.etree.ElementTree as ET
def shp(body): return areas.shapes(ET.fromstring(f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape">{body}</svg>'))
line = lambda t, extra='': shp(f'<g id="x 120 m" {extra}>{t}</g>')
ends = lambda s: (s[0][2][0][0].round(2).tolist(), s[0][2][0][-1].round(2).tolist())
S = 'fill="none" stroke="red" stroke-width="10"'
assert ends(line(f'<path d="m10 10 20 0 0 20" {S}/>')) == ([10, 10], [30, 30])          # relative, implied lines
assert ends(line(f'<path d="M0 0h5v5H1" {S}/>')) == ([0, 0], [1, 5])
assert ends(line(f'<path d="M0 0c1,1 2,1 3-.5s1 1 2 2" {S}/>')) == ([0, 0], [5, 1.5])     # packed numbers, smooth curve
r = line(f'<path d="M1 1L2 2" transform="translate(10 0) scale(2)" style="fill:none;stroke:#f00;stroke-width:10px"/>')
assert ends(r) == ([12, 2], [14, 4]) and r[0][3] == 20                                     # style text, scaled stroke
assert shp(f'<g inkscape:label="30 m" id="layer1"><path d="M0 0L1 1" {S}/></g>')[0][1] == 30
p = line(f'<path d="M0 0H10V10ZM20 20H30" {S}/>'); assert len(p[0][2]) == 2
# a 100 km square needs about (100/7.68+1)^2 squares; an 8 km corridor of 100 km some 2 or 3 by 14
box = np.array([[0,-50],[100,-50],[100,50],[0,50],[0,-50.]])
assert 180 <= len(areas.squares(('', 120, [box], 0, True), areas.SQUARE)) <= 230
assert 25 <= len(areas.squares(('', 30, [np.array([[0, 1.], [100, 1]])], 8, False), areas.SQUARE)) <= 45
inside = areas.depth(('', 30, [box], 0, True), np.array([50., 97, 110]), np.array([0., 0, 0])); assert np.allclose(inside, [50, 3, -10], atol=.1), inside
far = areas.depth(('', 30, [np.array([[0, -6600.], [0, -6700]])], 60, False), np.array([50.]), np.array([-6650.])); assert 4 < far[0] < 6, far  # widths are true km at 60 degrees
places = np.array([[17500, 8060.], [20115, 9316], [300, 12000]]); assert np.allclose(areas.on_drawing(areas.on_tiles(places)), places)
pad = areas.on_tiles(np.array([[20015.085, (90 - 8.621549487590094) * areas.KM]])); assert np.allclose(pad, [[44.475, -69.135]], atol=.001), pad
# flat ground is not worth detail, bumps are, a shore always is
flat, bumps, shore = np.full((304, 304), 50.), np.full((304, 304), 50.), np.full((304, 304), 1.)
bumps[100:140, 100:140] += 20 * (np.indices((40, 40)).sum(0) % 2); shore[:, :150] = -1
assert not areas.worthwhile(flat).any() and areas.worthwhile(bumps)[2].any() and not areas.worthwhile(bumps)[2].all() and areas.worthwhile(shore)[2].any()
for bad in (f'<path d="M0 0A5 5 0 0 1 9 9" {S}/>', '<text>hi</text>', '<path d="M0 0L1 1" fill="none"/>', f'<path d="M0 0L1" {S}/>'):
    try: line(bad)
    except ValueError as e: print('refused:', e)
    else: raise SystemExit(f'accepted {bad}')
try: shp(f'<path id="stray" d="M0 0L1 1" {S}/>')
except ValueError as e: print('refused:', e)
print('ok')
