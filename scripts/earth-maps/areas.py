"""Make detailed ground where areas.svg asks for it. Test only.

areas.py preview <picture.png>            the squares it needs, and about how long they take
areas.py make <tiles folder> <command..>  runs Neural Earth's tile command for the squares still missing
areas.py shares <tiles folder>            how much of each detail to keep where, for buildEarthMaps.mjs

The generator works at 30 m whatever is asked of it, so time goes by area, in squares of 7.68 km. Finer
detail only adds to the download, so each one is kept just where it changes the ground.
Reads what Inkscape and Figma write; stops on anything it does not know rather than leave ground out.
"""
import math, re, subprocess, sys
import xml.etree.ElementTree as ET
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_dilation, distance_transform_edt, zoom

HERE = Path(__file__).parent
MAP = HERE / '../../public/data/bodies/earth/textures/surface.webp'
KM = 40030.17 / 360  # of one degree
DETAILS = (120, 60, 30)  # metres
SQUARE, WIDE = 7.68, 122.88  # km across: the generator's tiles of 30 m and of 480 m points
AROUND = 60  # km of 480 m ground (smooth: it really only knows points 7.68 km apart) around everything drawn, easing away over the outer half
EASE = {120: 3, 60: 1.5, 30: 0.75}  # km over which each detail fades in
WORTH = 3  # metres a detail must change the ground by to be kept
DEEP = -40  # metres: rough ground lower than this stays under water in detail too
# Where the generator's map is centred, and the pad's longitude on it, which the game calls 180.
MIDDLE, PAD_LONGITUDE = (8, 98.7), 99.1045208669522
BASE_RUN, DECODER_RUN = 0.58, 0.41  # seconds: 405 squares took 26 minutes on an M-series Mac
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
        if detail not in DETAILS: raise ValueError(f'"{name}" is not in a layer named for its detail ({" or ".join(f"{m} m" for m in DETAILS)})')
        filled, stroked = style.get('fill', 'black') != 'none', style.get('stroke', 'none') != 'none'
        width = numbers(style.get('stroke-width', '1'))[0] * math.sqrt(abs(np.linalg.det(move[:2, :2]))) if stroked else 0
        if not filled and not stroked: raise ValueError(f'"{name}" has neither a stroke nor a fill')
        lines = [(np.column_stack([p, np.ones(len(p))]) @ move.T)[:, :2] for p in points_of(tag, node)]
        found.append((name, detail, lines, width, filled))
    walk(root, None, np.eye(3), {})
    return found

la, lo = map(math.radians, MIDDLE)
AXES = np.array([[math.cos(la) * math.cos(lo), math.sin(la), math.cos(la) * math.sin(lo)],
                 [-math.sin(lo), 0, math.cos(lo)],
                 [-math.sin(la) * math.cos(lo), math.cos(la), -math.sin(la) * math.sin(lo)]])
TURN = PAD_LONGITUDE - 180

def on_tiles(p):
    """Drawing km -> km east and south on the generator's map."""
    lon, lat = np.radians(p[:, 0] / KM + TURN), np.radians(90 - p[:, 1] / KM)
    t, e, n = AXES @ np.array([np.cos(lat) * np.cos(lon), np.sin(lat), np.cos(lat) * np.sin(lon)])
    return np.degrees(np.column_stack([np.arctan2(e, t), -np.arcsin(n)])) * KM

def on_drawing(p):
    a, b = np.radians(p[:, 0] / KM), np.radians(-p[:, 1] / KM)
    x, y, z = AXES.T @ np.array([np.cos(b) * np.cos(a), np.cos(b) * np.sin(a), np.sin(b)])
    return np.column_stack([(np.degrees(np.arctan2(z, x)) - TURN) % 360, 90 - np.degrees(np.arcsin(y))]) * KM

def depth(shape, x, y):
    """How far inside a shape each point of the generator's map is, in km; negative outside."""
    _, _, lines, width, filled = shape
    shrink = np.cos(np.radians(y / KM))  # kilometres east shrink away from the map's middle
    x = x * shrink
    near, inside = np.full(x.shape, np.inf), np.zeros(x.shape, bool)
    for line in lines:
        for (ax, ay), (bx, by) in zip(line, line[1:]):
            ax, bx = ax * shrink, bx * shrink
            dx, dy = bx - ax, by - ay
            t = np.clip(((x - ax) * dx + (y - ay) * dy) / np.maximum(dx * dx + dy * dy, 1e-9), 0, 1)
            near = np.minimum(near, np.hypot(x - ax - t * dx, y - ay - t * dy))
        if filled:
            for (ax, ay), (bx, by) in zip(line, np.roll(line, -1, 0)):
                if ay != by: inside ^= ((ay > y) != (by > y)) & (x < (ax + (y - ay) / (by - ay) * (bx - ax)) * shrink)
    return np.where(inside, near, -near) + width / 2

def points(kx, ky, size, count):
    """The middles of count x count cells of a square."""
    side = (np.arange(count) + 0.5) / count
    return np.meshgrid((kx + side) * size, (ky + side) * size)

def squares(shape, size, room=0):
    """The squares of the generator's map that a shape, grown by some km, touches."""
    every = np.vstack(shape[2])
    reach = shape[3] / 2 + room
    (left, top), (right, bottom) = every.min(0) - reach, every.max(0) + reach
    grow = max(0, 1 / math.cos(math.radians(min(80, max(abs(top), abs(bottom)) / KM))) - 1) * reach
    return [(x, y) for y in range(int(top // size), int(bottom // size) + 1) for x in range(int((left - grow) // size), int((right + grow) // size) + 1)
            if (depth(shape, *points(x, y, size, 9)) > -room).any()]

def minutes(tiles):
    """About how long, from the network runs the generator's own plan asks for."""
    def span(first, last, size, stride): return range((first - size) // stride + 1, (last - 1) // stride + 1)
    base, first_pass, decoder = set(), set(), set()
    for x, y in tiles:
        axes = []
        for k in (x, y):
            start, end = (k * 256 - 80) // 8 * 8, -(-(k * 256 + 336) // 8) * 8
            d = span(start, end, 512, 384)
            axes.append((d, span(min(d[0] * 48, start // 8), max(d[-1] * 48 + 64, end // 8), 64, 32)))
        decoder |= {(i, j) for i in axes[0][0] for j in axes[1][0]}
        base |= {(i, j) for i in axes[0][1] for j in axes[1][1]}
    first_pass = {(i + a, j + b) for i, j in base for a in (-1, 0, 1) for b in (-1, 0, 1)}
    return (len(base) + len(first_pass)) * BASE_RUN / 60 + len(decoder) * DECODER_RUN / 60

def read(source):
    def dense(p):
        """No piece so long that it bends on the other map."""
        return np.vstack([np.linspace(a, b, max(2, int(np.hypot(*(b - a)) // 50) + 2))[:-1] for a, b in zip(p, p[1:])] + [p[-1:]])
    return [(name, metres, [on_tiles(dense(p)) for p in lines], width, filled) for name, metres, lines, width, filled in shapes(ET.parse(source).getroot())]

def tile(folder, lod, x, y):
    return np.fromfile(folder / f'{lod}_{x}_{y}.f32', '<f4').reshape(304, 304)

def preview(drawn, picture_path):
    picture = Image.open(MAP).convert('RGBA')
    is_land = np.roll(np.asarray(picture)[..., 3] > 190, picture.width // 2, 1)  # longitude 0 at the left, as in the drawing
    is_land = binary_dilation(is_land, np.ones((3, 3)))  # its points are 20 km apart, so the real shore may lie one further out
    H, W = is_land.shape
    def has_land(x, y):
        p = on_drawing(np.column_stack([a.ravel() for a in points(x, y, SQUARE, 5)]))
        return is_land[np.clip(p[:, 1] / (180 * KM) * H, 0, H - 1).astype(int), (p[:, 0] / (360 * KM) * W).astype(int) % W].any()
    wanted = {}
    print(f'{"shape":24}{"detail":>8}{"squares":>9}{"open sea":>10}{"minutes":>9}')
    for shape in sorted(drawn, key=lambda one: -one[1]):
        touched = squares(shape, SQUARE)
        land = [k for k in touched if has_land(*k)]
        print(f'{shape[0][:23]:24}{shape[1]:>6} m{len(land):>9}{len(touched) - len(land):>10}{minutes(land):>9.0f}')
        wanted.update(dict.fromkeys(land, shape[1]))
    print(f'all, counting shared squares once: {len(wanted)} squares, about {minutes(wanted):.0f} minutes')

    every = on_drawing(np.vstack([p for shape in drawn for p in shape[2]]))
    room = max(60, 0.1 * np.ptp(every, 0).max())
    (left, top), (right, bottom) = every.min(0) - room, every.max(0) + room
    scale = 1600 / max(right - left, bottom - top)
    base = Image.new('RGBA', picture.size, (20, 50, 95, 255))
    base.paste(picture, mask=Image.fromarray(np.where(np.asarray(picture)[..., 3] > 190, 255, 0).astype('u1')))
    base = Image.fromarray(np.tile(np.roll(np.asarray(base), W // 2, 1), (1, 3, 1)))
    k = W / (360 * KM)
    size = round((right - left) * scale), round((bottom - top) * scale)
    view = np.asarray(base.transform(size, Image.AFFINE, (k / scale, 0, left * k + W, 0, k / scale, top * k), Image.BILINEAR).convert('RGB')).astype(float)
    X, Y = np.meshgrid(left + (np.arange(size[0]) + .5) / scale, top + (np.arange(size[1]) + .5) / scale)
    at = on_tiles(np.column_stack([X.ravel(), Y.ravel()]))
    x, y = at[:, 0].reshape(X.shape), at[:, 1].reshape(X.shape)
    for metres, colour in zip(DETAILS, ((255, 63, 164), (255, 140, 40), (255, 225, 0))):
        for shape in drawn:
            if shape[1] == metres: view = np.where((depth(shape, x, y) > 0)[..., None], view * .5 + np.array(colour) * .5, view)
    view = Image.fromarray(view.astype('u1'))
    pen = ImageDraw.Draw(view, 'RGBA')
    for kx, ky in wanted:
        corners = on_drawing(np.array([[kx, ky], [kx + 1, ky], [kx + 1, ky + 1], [kx, ky + 1]]) * SQUARE)
        pen.polygon([((a - left) * scale, (b - top) * scale) for a, b in corners], outline=(255, 255, 255, 120))
    view.save(picture_path)

def make(drawn, folder, *command):
    folder.mkdir(parents=True, exist_ok=True)
    def run(lod, tiles):
        missing = [f'{lod},{x},{y}' for x, y in tiles if not (folder / f'{lod}_{x}_{y}.f32').exists()]
        print(f'{len(tiles)} squares of {30 * 2**lod} m, {len(missing)} to make', flush=True)
        # The generator forgets shared work once it holds about a hundred squares, so it starts afresh before that.
        for i in range(0, len(missing), 80): subprocess.run([*command, str(folder), *missing[i:i + 80]], check=True)
    run(4, sorted({k for shape in drawn for k in squares(shape, WIDE, AROUND)}))
    rough = {}
    def above_water(x, y):
        """Whether the 480 m ground comes near the surface in a square or just around it."""
        key = x // 16, y // 16
        if key not in rough: rough[key] = tile(folder, 4, *key)
        i, j = 24 + x % 16 * 16, 24 + y % 16 * 16
        return rough[key][j - 4:j + 20, i - 4:i + 20].max() > DEEP
    wanted = {k for shape in drawn for k in squares(shape, SQUARE)}
    land = [k for k in wanted if above_water(*k)]
    print(f'{len(wanted) - len(land)} squares of open sea skipped, about {minutes([k for k in land if not (folder / f"0_{k[0]}_{k[1]}.f32").exists()]):.0f} minutes to go')
    run(0, sorted(land, key=lambda k: (k[1] // 6, k[0], k[1])))  # in bands, so that neighbours share work

def mean(z, by): return z.reshape(len(z) // by, by, -1, by).mean((1, 3))
smooth = lambda t: np.clip(t, 0, 1)**2 * (3 - 2 * np.clip(t, 0, 1))

def worthwhile(z):
    """For each detail, the blocks of about 1 km of a square where it changes the ground enough to see."""
    z = z[8:-8, 8:-8].clip(-5)
    found = []
    for metres in DETAILS:
        by = metres // 30
        rougher = 16 if metres == 120 else by * 2  # 480 m lies under 120 m
        now, before = mean(z, by), mean(z, rougher)
        change = np.abs(now - zoom(before, rougher // by, order=1, mode='nearest', grid_mode=True))
        halo = 16 // by
        inner = change[halo:-halo, halo:-halo]
        n = len(inner) // 8
        found.append(inner.reshape(8, n, 8, n).max((1, 3)) > WORTH)
    inner = z[16:-16, 16:-16].reshape(8, 32, 8, 32)
    shore = (inner.min((1, 3)) < 0) & (inner.max((1, 3)) > 0)
    found = [f | shore for f in found]
    return np.array([found[0] | found[1] | found[2], found[1] | found[2], found[2]])  # finer lies on coarser

def shares(drawn, folder):
    for old in folder.glob('*.share'): old.unlink()
    for x, y in sorted({k for shape in drawn for k in squares(shape, WIDE, AROUND)}):
        far = np.max([depth(shape, *points(x, y, WIDE, 32)) for shape in drawn], 0)
        smooth((far + AROUND) / (AROUND / 2)).astype('<f4').tofile(folder / f'4_{x}_{y}.share')
    made = {k for shape in drawn for k in squares(shape, SQUARE) if (folder / f'0_{k[0]}_{k[1]}.f32').exists()}
    # What a shape allows, then which blocks of that are worth it.
    kept = {}
    for x, y in made:
        blocks = worthwhile(tile(folder, 0, x, y))
        allowed = [np.max([depth(s, *points(x, y, SQUARE, 8)) for s in drawn if s[1] <= m] or [np.full((8, 8), -1e9)], 0) > -0.7 for m in DETAILS]
        kept[x, y] = blocks & allowed
    area = np.zeros((3, 2))
    for x, y in made:
        share = np.zeros((3, 64, 64))
        around = [[kept.get((x + i, y + j)) for i in (-1, 0, 1)] for j in (-1, 0, 1)]
        has = np.kron([[one is not None for one in row] for row in around], np.ones((64, 64)))
        cell = SQUARE / 64
        from_missing = distance_transform_edt(np.pad(has, 1, constant_values=1))[1:-1, 1:-1] * cell if not has.all() else np.full(has.shape, 1e9)
        for level, metres in enumerate(DETAILS):
            within = np.max([depth(s, *points(x, y, SQUARE, 64)) for s in drawn if s[1] <= metres] or [np.full((64, 64), -1.)], 0)
            keep = np.block([[np.kron(one[level] if one is not None else np.zeros((8, 8)), np.ones((8, 8))) for one in row] for row in around])
            from_kept = distance_transform_edt(1 - keep) * cell if keep.any() else np.full(keep.shape, 1e9)
            ease = EASE[metres]
            # In full on what is kept, fading outside it, and always gone at the shape's edge and where nothing was made.
            share[level] = (smooth(1 - from_kept / ease) * smooth(from_missing / ease))[64:128, 64:128] * smooth(within / ease)
            area[level] += (within > 0).mean(), (share[level] > 0).mean()
        share[1] = np.minimum(share[1], share[0]); share[2] = np.minimum(share[2], share[1])
        if share.any(): share.astype('<f4').tofile(folder / f'0_{x}_{y}.share')
    for metres, (drawn_area, kept_area) in zip(DETAILS, area * SQUARE**2):
        print(f'{metres:>4} m: kept on {kept_area:,.0f} of {drawn_area:,.0f} km2 drawn')

if __name__ == '__main__':
    try:
        mode, where, *rest = sys.argv[1:]
        drawn = read(HERE / 'areas.svg')
        {'preview': preview, 'make': make, 'shares': shares}[mode](drawn, where if mode == 'preview' else Path(where), *rest)
    except ValueError as problem: sys.exit(f'areas.svg: {problem}')
