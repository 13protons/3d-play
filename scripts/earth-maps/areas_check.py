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
# a 100 km square at the equator holds about (100/30.72+1)^2 tiles; a corridor of 30 by 300 about 2 by 11
sq = areas.cells([np.array([[0,9950],[100,9950],[100,10050],[0,10050],[0,9950.]])], 0, True, 30.72); assert 10 <= len(sq) <= 25, len(sq)
far = areas.cells([np.array([[5000, 3300.], [5000, 3301]])], 60, False, 30.72); near = areas.cells([np.array([[5000, 10000.], [5000, 10001]])], 60, False, 30.72)
assert abs(len(far) - len(near)) <= 4, (len(far), len(near))                               # width is true km at 60 north
for bad in (f'<path d="M0 0A5 5 0 0 1 9 9" {S}/>', '<text>hi</text>', '<path d="M0 0L1 1" fill="none"/>', f'<path d="M0 0L1" {S}/>'):
    try: line(bad)
    except ValueError as e: print('refused:', e)
    else: raise SystemExit(f'accepted {bad}')
try: shp(f'<path id="stray" d="M0 0L1 1" {S}/>')
except ValueError as e: print('refused:', e)
print('ok', len(sq), len(far), len(near))
