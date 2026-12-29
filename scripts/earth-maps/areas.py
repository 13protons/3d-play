"""Read areas.svg and show what it would cost: areas.py <preview.png> [areas.svg]. Test only.

Prints the tiles each shape needs and draws them over the map. Generates nothing yet.
Reads what Inkscape and Figma write; stops on anything it does not know rather than leave ground out.
"""
import math, re, sys
import xml.etree.ElementTree as ET
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).parent
MAP = HERE / '../../public/data/bodies/earth/textures/surface.png'
KM = 40030.17 / 360  # of one degree
TILE = {120: 30.72, 30: 7.68}  # km across, for each detail in metres
SECONDS = {120: 75, 30: 15}  # to generate one, about, on the M-series Mac this was measured on
STEPS = 12  # straight pieces for each curve
NAME = '{http://www.inkscape.org/namespaces/inkscape}label'
NUMBER = r'[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?'
numbers = lambda text: [float(n) for n in re.findall(NUMBER, text or '')]

def outlines(d):
    """The subpaths of a path's `d` as lists of points."""
    paths, at, start, control, last = [], np.zeros(2), np.zeros(2), None, ''
    for letter, rest in re.findall(r'([A-Za-z])([^A-DF-Za-df-z]*)', d):
        kind, relative, values = letter.upper(), letter.islower(), numbers(rest)
        size = {'M': 2, 'L': 2, 'T': 2, 'H': 1, 'V': 1, 'C': 6, 'S': 4, 'Q': 4, 'Z': 0}.get(kind)
        if size is None: raise ValueError(f'Cannot read "{letter}" in a path: turn arcs into curves first')
        if size and (not values or len(values) % size): raise ValueError(f'Broken path near "{letter}{rest.strip()[:30]}"')
        for i in range(0, len(values), size) if size else [0]:
            v, base = values[i:i + size], at if relative else np.zeros(2)
            if kind == 'Z':
                paths[-1].append(start); at = start
            elif kind in 'HV':
                axis = 'HV'.index(kind); at = at.copy(); at[axis] = v[0] + base[axis]; paths[-1].append(at)
            else:
                points = [np.array(v[k:k + 2]) + base for k in range(0, size, 2)]
                if kind == 'M' and i == 0:
                    start = points[0]; paths.append([start])
                elif kind in 'ML': paths[-1].append(points[0])
                else:
                    if kind in 'ST': points.insert(0, 2 * at - control if last in ('CS' if kind == 'S' else 'QT') and control is not None else at)
                    curve = [at, *points]
                    control = curve[-2]
                    for t in np.arange(1, STEPS + 1) / STEPS:
                        level = curve
                        while len(level) > 1: level = [a + (b - a) * t for a, b in zip(level, level[1:])]
                        paths[-1].append(level[0])
                at = points[-1]
            last = kind
            if kind == 'Z' : start = at
    return [np.array(p) for p in paths]

def ellipse(cx, cy, rx, ry):
    turn = np.linspace(0, 2 * math.pi, 49)
    return [np.column_stack([cx + rx * np.cos(turn), cy + ry * np.sin(turn)])]

def points_of(tag, node):
    n = lambda key, other=0.0: float(re.match(NUMBER, node.get(key, str(other))).group())
    if tag == 'path': return outlines(node.get('d', ''))
    if tag == 'line': return [np.array([[n('x1'), n('y1')], [n('x2'), n('y2')]])]
    if tag in ('polyline', 'polygon'):
        p = np.array(numbers(node.get('points'))).reshape(-1, 2)
        return [np.vstack([p, p[:1]]) if tag == 'polygon' else p]
    if tag == 'rect':
        x, y, w, h = n('x'), n('y'), n('width'), n('height')
        return [np.array([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]])]
    if tag == 'circle': return ellipse(n('cx'), n('cy'), n('r'), n('r'))
    if tag == 'ellipse': return ellipse(n('cx'), n('cy'), n('rx'), n('ry'))
    raise ValueError(f'Cannot read a <{tag}>: turn it into a path first')

def matrix(text):
    total = np.eye(3)
    for kind, inside in re.findall(r'(\w+)\s*\(([^)]*)\)', text or ''):
        v = numbers(inside)
        if kind == 'matrix': m = [[v[0], v[2], v[4]], [v[1], v[3], v[5]], [0, 0, 1]]
        elif kind == 'translate': m = [[1, 0, v[0]], [0, 1, v[1] if len(v) > 1 else 0], [0, 0, 1]]
        elif kind == 'scale': m = [[v[0], 0, 0], [0, v[-1], 0], [0, 0, 1]]
        elif kind == 'rotate':
            c, s = math.cos(math.radians(v[0])), math.sin(math.radians(v[0]))
            x, y = v[1:] or (0, 0)
            m = [[c, -s, x - c * x + s * y], [s, c, y - s * x - c * y], [0, 0, 1]]
        else: raise ValueError(f'Cannot read the transform "{kind}"')
        total = total @ np.array(m)
    return total

def shapes(root):
    """(name, metres, outlines in km, corridor width in km, whether it is filled)"""
    found = []
    def walk(node, detail, move, style):
        tag = node.tag.split('}')[-1] if isinstance(node.tag, str) else ''
        name = node.get(NAME) or node.get('id') or tag
        if tag in ('', 'defs', 'title', 'desc', 'metadata', 'namedview') or name == 'map': return
        if tag == 'style' and (node.text or '').strip(): raise ValueError('Cannot read a <style> sheet: export with styles as attributes')
        if tag == 'style': return
        style = {**style, **{k: node.get(k) for k in ('fill', 'stroke', 'stroke-width', 'display') if node.get(k)}}
        style.update((k.strip(), v.strip()) for k, v in (part.split(':', 1) for part in (node.get('style') or '').split(';') if ':' in part))
        if style.get('display') == 'none': return
        move = move @ matrix(node.get('transform'))
        named = re.search(r'(\d+)\s*m\b', name)
        if tag in ('g', 'svg', 'a'):
            for child in node: walk(child, int(named.group(1)) if named else detail, move, style)
            return
        if detail not in TILE: raise ValueError(f'"{name}" is not in a layer named for its detail ({" or ".join(f"{m} m" for m in TILE)})')
        filled, stroked = style.get('fill', 'black') != 'none', style.get('stroke', 'none') != 'none'
        width = numbers(style.get('stroke-width', '1'))[0] * math.sqrt(abs(np.linalg.det(move[:2, :2]))) if stroked else 0
        if not filled and not stroked: raise ValueError(f'"{name}" has neither a stroke nor a fill')
        lines = [(np.column_stack([p, np.ones(len(p))]) @ move.T)[:, :2] for p in points_of(tag, node)]
        found.append((name, detail, lines, width, filled))
    walk(root, None, np.eye(3), {})
    return found

def cells(lines, width, filled, size):
    """Middles, in map km, of the tiles a shape touches. Kilometres east shrink with latitude."""
    every = np.vstack(lines)
    room = width / 2 + size
    result = []
    for row in range(int((every[:, 1].min() - room) // size), int((every[:, 1].max() + room) // size) + 1):
        y = (row + 0.5) * size
        shrink = max(0.05, math.cos(math.radians(90 - y / KM)))
        columns = np.arange((every[:, 0].min() * shrink - room) // size, (every[:, 0].max() * shrink + room) // size + 1)
        x = (columns + 0.5) * size
        near, inside = np.full(len(x), np.inf), np.zeros(len(x), bool)
        for line in lines:
            p = line * [shrink, 1]
            for (ax, ay), (bx, by) in zip(p, p[1:]):
                dx, dy = bx - ax, by - ay
                t = np.clip(((x - ax) * dx + (y - ay) * dy) / ((dx * dx + dy * dy) or 1), 0, 1)
                near = np.minimum(near, np.hypot(x - ax - t * dx, y - ay - t * dy))
            if filled:
                for (ax, ay), (bx, by) in zip(p, np.roll(p, -1, 0)):
                    if (ay > y) != (by > y): inside ^= x < ax + (y - ay) / (by - ay) * (bx - ax)
        result += [(c / shrink, y) for c in x[inside | (near <= width / 2 + size / 2)]]
    return result

def main(preview, source=HERE / 'areas.svg'):
    picture = Image.open(MAP).convert('RGBA')
    is_land = np.roll(np.asarray(picture)[..., 3] > 190, picture.width // 2, 1)  # longitude 0 at the left, as in the drawing
    H, W = is_land.shape
    def has_land(x, y, size):
        shrink = max(0.05, math.cos(math.radians(90 - y / KM)))
        side = np.linspace(-size / 2, size / 2, 5)
        X, Y = np.meshgrid(x + side / shrink, y + side)
        return is_land[np.clip(Y / (180 * KM) * H, 0, H - 1).astype(int), (X / (360 * KM) * W).astype(int) % W].any()

    drawn = shapes(ET.parse(source).getroot())
    wanted = {metres: {} for metres in TILE}
    print(f'{"shape":24}{"detail":>8}{"tiles":>8}{"open sea":>10}{"minutes":>9}')
    for name, metres, lines, width, filled in drawn:
        touched = cells(lines, width, filled, TILE[metres])
        land = [c for c in touched if has_land(*c, TILE[metres])]
        wanted[metres].update(dict.fromkeys(land))
        print(f'{name[:23]:24}{metres:>6} m{len(land):>8}{len(touched) - len(land):>10}{len(land) * SECONDS[metres] / 60:>9.0f}')
        # The finest ground is laid over the next.
        if metres == 30: wanted[120].update(dict.fromkeys(c for c in cells(lines, width, filled, TILE[120]) if has_land(*c, TILE[120])))
    minutes = sum(len(tiles) * SECONDS[metres] for metres, tiles in wanted.items()) / 60
    print(f'all, counting shared tiles once: {sum(map(len, wanted.values()))} tiles, about {minutes:.0f} minutes')

    points = np.vstack([p for _, _, lines, _, _ in drawn for p in lines])
    room = max(150, 0.1 * np.ptp(points, 0).max())
    (left, top), (right, bottom) = points.min(0) - room, points.max(0) + room
    scale = 1600 / max(right - left, bottom - top)
    base = Image.new('RGBA', picture.size, (20, 50, 95, 255))
    base.paste(picture, mask=Image.fromarray(np.where(np.asarray(picture)[..., 3] > 190, 255, 0).astype('u1')))
    base = Image.fromarray(np.tile(np.roll(np.asarray(base), W // 2, 1), (1, 3, 1)))
    k = W / (360 * KM)
    view = base.transform((round((right - left) * scale), round((bottom - top) * scale)), Image.AFFINE, (k / scale, 0, left * k + W, 0, k / scale, top * k), Image.BILINEAR).convert('RGB')
    pen = ImageDraw.Draw(view, 'RGBA')
    at = lambda x, y: ((x - left) * scale, (y - top) * scale)
    for metres, colour in ((120, (255, 63, 164)), (30, (255, 212, 0))):
        for x, y in wanted[metres]:
            half, shrink = TILE[metres] / 2, max(0.05, math.cos(math.radians(90 - y / KM)))
            pen.rectangle([*at(x - half / shrink, y - half), *at(x + half / shrink, y + half)], fill=(*colour, 70), outline=(*colour, 110))
    for _, _, lines, _, _ in drawn:
        for line in lines: pen.line([at(*p) for p in line], fill='white', width=2)
    view.save(preview)

if __name__ == '__main__':
    try: main(*sys.argv[1:])
    except ValueError as problem: sys.exit(f'areas.svg: {problem}')
