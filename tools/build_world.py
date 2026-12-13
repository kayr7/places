"""Turn the cached Overture/OSM layers + elevation tiles into the compact files the game loads:

  public/data/<map>/world.json   vector features in local metres (x east, z south, origin NW corner)
  public/data/<map>/height.bin   Uint16 elevation grid (decimetres above meta.minElevation)

Usage: [MAP=<id>] python3 tools/build_world.py   (maps are defined in tools/config.py)
Requires: pip install shapely numpy pillow
"""
import json, math, os, glob, hashlib
import numpy as np
from PIL import Image
from shapely.geometry import shape, Polygon, MultiPolygon, LineString, Point, box
from shapely.ops import transform
from config import *

HCELL = 4.0  # elevation grid resolution in metres

# ---------------------------------------------------------------- helpers
def load(name):
    p = os.path.join(CACHE, 'raw', name + '.geojson')
    return json.load(open(p))['features'] if os.path.exists(p) else []

def local(geom):
    return transform(lambda x, y, z=None: to_local(x, y), geom)

WORLD = box(0, 0, SIZE_X, SIZE_Z)

def h01(key, salt=''):
    """Deterministic pseudo random number in [0,1) from an id."""
    return int(hashlib.md5((str(key) + salt).encode()).hexdigest()[:8], 16) / 0xFFFFFFFF

def r1(v):
    return round(v * 10) / 10

def flat(coords):
    out = []
    for x, z in coords:
        out.append(r1(x)); out.append(r1(z))
    return out

def rings(poly):
    rs = [flat(list(poly.exterior.coords)[:-1])]
    for i in poly.interiors:
        if Polygon(i).area > 4:
            rs.append(flat(list(i.coords)[:-1]))
    return rs

def polys(geom):
    if geom.is_empty: return []
    if isinstance(geom, Polygon): return [geom]
    if isinstance(geom, MultiPolygon): return list(geom.geoms)
    if hasattr(geom, 'geoms'): return [g for sub in geom.geoms for g in polys(sub)]
    return []

def lines(geom):
    if geom.is_empty: return []
    if isinstance(geom, LineString): return [geom]
    if hasattr(geom, 'geoms'): return [g for sub in geom.geoms for g in lines(sub)]
    return []

def name_of(p):
    n = p.get('names')
    return n.get('primary') if n else None

# ---------------------------------------------------------------- elevation
def build_height():
    n = 2 ** DEM_ZOOM
    tiles = {}
    for f in glob.glob(os.path.join(CACHE, 'dem', f'{DEM_ZOOM}_*.png')):
        _, x, y = os.path.basename(f)[:-4].split('_')
        a = np.asarray(Image.open(f).convert('RGB')).astype(np.float64)
        tiles[(int(x), int(y))] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    xs = sorted({k[0] for k in tiles}); ys = sorted({k[1] for k in tiles})
    mosaic = np.vstack([np.hstack([tiles[(x, y)] for x in xs]) for y in ys])
    gw, gh = int(math.ceil(SIZE_X / HCELL)) + 1, int(math.ceil(SIZE_Z / HCELL)) + 1
    gx, gz = np.meshgrid(np.arange(gw) * HCELL, np.arange(gh) * HCELL)
    lon = WEST + gx / M_PER_DEG_LON
    lat = NORTH - gz / M_PER_DEG_LAT
    px = ((lon + 180) / 360 * n - xs[0]) * 256 - 0.5
    py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - ys[0]) * 256 - 0.5
    x0 = np.floor(px).astype(int); y0 = np.floor(py).astype(int)
    fx = px - x0; fy = py - y0
    g = (mosaic[y0, x0] * (1 - fx) * (1 - fy) + mosaic[y0, x0 + 1] * fx * (1 - fy) +
         mosaic[y0 + 1, x0] * (1 - fx) * fy + mosaic[y0 + 1, x0 + 1] * fx * fy)
    # light smoothing: the source DEM is coarser than our grid
    for _ in range(2):
        p = np.pad(g, 1, mode='edge')
        g = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:] + 4 * g) / 8
    return g, gw, gh

HEIGHT, GW, GH = build_height()
MIN_ELEV = float(math.floor(HEIGHT.min()))

def elev(x, z):
    fx = min(max(x / HCELL, 0), GW - 1.001); fz = min(max(z / HCELL, 0), GH - 1.001)
    ix, iz = int(fx), int(fz); tx, tz = fx - ix, fz - iz
    return float(HEIGHT[iz, ix] * (1 - tx) * (1 - tz) + HEIGHT[iz, ix + 1] * tx * (1 - tz) +
                 HEIGHT[iz + 1, ix] * (1 - tx) * tz + HEIGHT[iz + 1, ix + 1] * tx * tz)

# ---------------------------------------------------------------- buildings
FLAT_CLASSES = {'garage', 'garages', 'carport', 'roof', 'industrial', 'warehouse', 'commercial', 'retail',
                'school', 'kindergarten', 'sports_centre', 'storage_tank', 'silo', 'kiosk', 'toilets',
                'shelter', 'service', 'train_station', 'office', 'public', 'civic', 'supermarket', 'hospital'}
ONE_FLOOR = {'garage', 'garages', 'carport', 'roof', 'shed', 'hut', 'allotment_house', 'kiosk', 'toilets',
             'shelter', 'service', 'cabin', 'bungalow', 'guardhouse', 'farm_auxiliary', 'stable'}
WOOD = {'shed', 'hut', 'allotment_house', 'cabin', 'barn', 'stable', 'farm_auxiliary', 'carport', 'roof', 'shelter'}
ROOF_CODE = {'flat': 0, 'gabled': 1, 'hipped': 2, 'pyramidal': 2, 'skillion': 3}
# facade styles (must match src/materials.js)
PLASTER, TIMBER, STONE, BRICK, CONCRETE, WOODEN, GARAGE, MODERN = range(8)
# roof materials
R_TILE, R_DARK, R_FLAT, R_METAL = range(4)

PLASTER_TINTS = [0xf4efe4, 0xf1e6cc, 0xefe0b4, 0xe9d3a8, 0xf3ded0, 0xe4e7e2, 0xdfe6ee, 0xf6f3ee,
                 0xe7c9a4, 0xead9c2, 0xd9e2cf, 0xf0d9b0, 0xe6b89a, 0xfaf6ea,
                 0xe8c070, 0xe8b4a4, 0xcfdcb8, 0xc8d8e4, 0xf0d890, 0xd8a878]
TIMBER_TINTS = [0xf6f0e0, 0xf3e7c8, 0xf0dfb6, 0xf7f3ea, 0xecd9c0]

def make_buildings():
    feats = load('building')
    # defensive towers of the medieval town wall are mapped as infrastructure polygons
    for f in load('infrastructure'):
        p = f['properties']
        if p.get('subtype') == 'tower' and f['geometry']['type'] == 'Polygon':
            p = dict(p); p['class'] = 'tower'; f = dict(f); f['properties'] = p
            feats.append(f)

    # town centre = town hall; everything close to it is treated as "old town"
    centre = None
    for f in feats:
        if (name_of(f['properties']) or '').startswith(CENTRE_NAME):
            c = local(shape(f['geometry'])).centroid; centre = (c.x, c.y)
    if centre is None: centre = (SIZE_X / 2, SIZE_Z / 2)

    out, towers = [], []
    for f in feats:
        p = f['properties']
        if p.get('is_underground'): continue
        for poly in polys(local(shape(f['geometry']))):
            poly = poly.buffer(0)
            if poly.is_empty or poly.area < 4 or not WORLD.contains(poly.centroid): continue
            if isinstance(poly, MultiPolygon): poly = max(poly.geoms, key=lambda g: g.area)
            poly = poly.simplify(0.15)
            bid = p['id']; cls = p.get('class') or ''; sub = p.get('subtype') or ''
            name = name_of(p); lname = (name or '').lower()
            c = poly.centroid
            dcentre = math.hypot(c.x - centre[0], c.y - centre[1])
            old = dcentre < 260
            area = poly.area

            # oriented bounding box -> ridge direction
            rect = poly.minimum_rotated_rectangle
            rc = list(rect.exterior.coords) if isinstance(rect, Polygon) else None
            if not rc: continue
            e1 = (rc[1][0] - rc[0][0], rc[1][1] - rc[0][1]); e2 = (rc[2][0] - rc[1][0], rc[2][1] - rc[1][1])
            l1, l2 = math.hypot(*e1), math.hypot(*e2)
            if l1 < 0.5 or l2 < 0.5: continue
            if l1 >= l2: ax, L, Wd = (e1[0] / l1, e1[1] / l1), l1, l2
            else: ax, L, Wd = (e2[0] / l2, e2[1] / l2), l2, l1
            ocx = (rc[0][0] + rc[2][0]) / 2; ocz = (rc[0][1] + rc[2][1]) / 2
            fill = area / (l1 * l2)

            tower = cls == 'tower' or 'turm' in lname or lname.endswith('tor') or cls == 'transformer_tower'
            church = cls in ('church', 'chapel', 'cathedral') or sub == 'religious'

            # ---- roof shape
            shape_name = p.get('roof_shape')
            if shape_name: roof = ROOF_CODE.get(shape_name, 1)
            elif tower: roof = 2
            elif cls in FLAT_CLASSES or (area > 700 and not church) or (cls == '' and area < 30): roof = 0
            elif cls == 'shed': roof = 3
            else: roof = 1
            if roof == 1 and fill < 0.72: roof = 2   # L/T shaped footprints: hip everything
            pitch = math.radians(50 if (old or church) else 36 + 8 * h01(bid, 'p'))
            if roof == 0: rh = 0
            elif roof == 3: rh = min(Wd * 0.25, 2.5)
            elif tower: rh = Wd * 0.9
            else: rh = min(Wd / 2 * math.tan(pitch), 9 if church else 6.5)
            if p.get('roof_height'): rh = float(p['roof_height'])

            # ---- height
            floors = p.get('num_floors')
            if p.get('height'):
                total = float(p['height'])
                if church and cls != 'chapel': total = max(total, 16)
                if total - rh < 2.3: rh = max(0, total - 2.3)
            else:
                if tower: wall = 9 if cls == 'transformer_tower' else 15 + 6 * h01(bid, 'h')
                elif cls == 'church': wall = 13
                elif church: wall = 5
                elif floors: wall = floors * 2.9 + 0.4
                elif cls in ONE_FLOOR or area < 35: wall = 2.5 + 0.4 * h01(bid, 'h')
                elif cls in ('industrial', 'warehouse', 'sports_centre', 'supermarket'): wall = 6 + 3 * h01(bid, 'h')
                elif cls in ('apartments', 'school', 'hotel', 'office', 'civic', 'public') or old:
                    wall = 3 * 2.9 + 0.4 if h01(bid, 'h') < 0.7 else 2 * 2.9 + 0.4
                else: wall = (2 if h01(bid, 'h') < 0.65 else 1) * 2.9 + 0.6
                total = wall + rh
            total = min(total, 45)

            # ---- facade
            win = 1
            if tower or church or 'mauer' in lname: style, tint = STONE, 0xffffff
            elif cls in ('garage', 'garages'): style, tint, win = GARAGE, PLASTER_TINTS[int(h01(bid, 't') * len(PLASTER_TINTS))], 0
            elif cls in WOOD or (cls == '' and area < 30): style, tint, win = WOODEN, 0xffffff, 0
            elif cls in ('industrial', 'warehouse', 'storage_tank', 'silo'): style, tint, win = CONCRETE, 0xffffff, 0
            elif cls in ('commercial', 'retail', 'office', 'supermarket', 'sports_centre', 'train_station') and not old:
                style, tint = MODERN, 0xffffff
            elif old and h01(bid, 's') < 0.5 and area > 40: style, tint = TIMBER, TIMBER_TINTS[int(h01(bid, 't') * 5)]
            elif h01(bid, 's') > 0.95: style, tint = BRICK, 0xffffff
            else: style, tint = PLASTER, PLASTER_TINTS[int(h01(bid, 't') * len(PLASTER_TINTS))]
            if p.get('facade_color') and str(p['facade_color']).startswith('#') and len(p['facade_color']) == 7:
                tint = int(p['facade_color'][1:], 16)
            if total < 3.2: win = 0

            # ---- roof material
            if roof == 0: rmat = R_FLAT
            elif style in (CONCRETE, MODERN): rmat = R_METAL
            elif tower or h01(bid, 'r') < (0.12 if old else 0.3): rmat = R_DARK
            else: rmat = R_TILE

            # base elevation: highest ground under the footprint so no door ends up buried
            pts = list(poly.exterior.coords)
            base = max(elev(x, z) for x, z in pts + [(c.x, c.y)])

            b = {'p': rings(poly), 'h': r1(total), 'rh': r1(rh), 'rs': roof, 'st': style, 'ti': tint,
                 'rm': rmat, 'w': win, 'b': r1(base - MIN_ELEV),
                 'ob': [r1(ocx), r1(ocz), round(ax[0], 3), round(ax[1], 3), r1(L / 2), r1(Wd / 2)]}
            if name: b['n'] = name
            out.append(b)
            if cls == 'church' and area > 500:
                towers.append((ocx, ocz, ax, L, Wd, base))
    # Parish churches are mapped as one outline; give them their towers (a tall west tower and two
    # smaller ones flanking the choir, as on St. Peter und Paul).
    for ocx, ocz, ax, L, Wd, base in towers:
        if ax[0] > 0: ax = (-ax[0], -ax[1])            # axis pointing west
        nx, nz = -ax[1], ax[0]
        def tower(along, side, half, wall, spire):
            cx, cz = ocx + ax[0] * along + nx * side, ocz + ax[1] * along + nz * side
            sq = Polygon([(cx + ax[0] * a * half + nx * b_ * half, cz + ax[1] * a * half + nz * b_ * half)
                          for a, b_ in ((1, 1), (1, -1), (-1, -1), (-1, 1))])
            out.append({'p': rings(sq), 'h': r1(wall + spire), 'rh': r1(spire), 'rs': 2, 'st': STONE, 'ti': 0xffffff,
                        'rm': R_DARK, 'w': 1, 'b': r1(base - MIN_ELEV),
                        'ob': [r1(cx), r1(cz), round(ax[0], 3), round(ax[1], 3), r1(half), r1(half)]})
        tw = Wd * 0.2
        tower(L / 2 - tw + 1.5, 0, tw, 34, 14)
        te = Wd * 0.13
        for sd in (-1, 1): tower(-L * 0.22, sd * (Wd / 2 - te + 0.5), te, 24, 9)
    return out, centre

# ---------------------------------------------------------------- roads & rails
ROAD_W = {'motorway': 9, 'trunk': 8, 'primary': 7.5, 'secondary': 7, 'tertiary': 6.5, 'residential': 5.5,
          'unclassified': 5, 'living_street': 5, 'service': 3.4, 'pedestrian': 5, 'track': 2.8, 'footway': 1.9,
          'path': 1.3, 'steps': 1.9, 'cycleway': 2.4, 'bridleway': 2, 'unknown': 3}
# surface codes (must match src/materials.js)
S_ASPHALT, S_PAVERS, S_COBBLE, S_GRAVEL, S_DIRT, S_STEPS = range(6)

def make_roads(centre):
    roads, rails = [], []
    for f in load('segment'):
        p = f['properties']
        flags = p.get('road_flags') or p.get('rail_flags') or []
        if any('is_tunnel' in (fl.get('values') or []) and not fl.get('between') for fl in flags): continue
        cls = p.get('class') or 'unknown'
        for ln in lines(local(shape(f['geometry'])).intersection(WORLD)):
            ln = ln.simplify(0.2)
            if ln.length < 1: continue
            if p.get('subtype') == 'rail':
                rails.append({'p': flat(ln.coords)})
                continue
            if p.get('subtype') != 'road': continue
            surf = ((p.get('road_surface') or [{}])[0] or {}).get('value')
            c = ln.centroid
            old = math.hypot(c.x - centre[0], c.y - centre[1]) < 260
            if cls == 'steps': s = S_STEPS
            elif surf == 'paving_stones': s = S_COBBLE if old and cls in ('pedestrian', 'living_street', 'residential', 'footway') else S_PAVERS
            elif surf in ('gravel',): s = S_GRAVEL
            elif surf in ('unpaved', 'dirt'): s = S_DIRT if cls in ('path', 'footway') else S_GRAVEL
            elif surf == 'paved': s = S_ASPHALT
            elif cls == 'track': s = S_GRAVEL
            elif cls == 'path': s = S_DIRT
            elif cls in ('footway', 'pedestrian'): s = S_PAVERS
            else: s = S_ASPHALT
            r = {'p': flat(ln.coords), 'c': cls, 's': s, 'w': ROAD_W.get(cls, 3)}
            if cls in ('primary', 'secondary', 'tertiary', 'residential') : r['sw'] = 1   # sidewalks
            if cls in ('primary', 'secondary'): r['ml'] = 1                                # centre line
            n = name_of(p)
            if n: r['n'] = n
            roads.append(r)
    # wide roads last so they win over paths crossing them
    roads.sort(key=lambda r: r['w'])
    return roads, rails

# ---------------------------------------------------------------- land / water areas
# ground codes (must match src/materials.js)
G = {k: i for i, k in enumerate(['grass', 'meadow', 'farmland', 'forest', 'scrub', 'orchard', 'garden', 'sand',
                                   'pitch', 'plaza', 'parking', 'ballast', 'cemetery', 'yard', 'water', 'park',
                                   'residential', 'urban', 'hedge', 'tartan', 'bare'])}
LANDUSE = {'grass': 'grass', 'meadow': 'meadow', 'farmland': 'farmland', 'playground': 'sand', 'orchard': 'orchard',
           'allotments': 'garden', 'farmyard': 'yard', 'pitch': 'pitch', 'park': 'park', 'railway': 'ballast',
           'garden': 'garden', 'residential': 'residential', 'commercial': 'urban', 'industrial': 'urban',
           'retail': 'urban', 'plaza': 'plaza', 'cemetery': 'cemetery', 'village_green': 'park', 'track': 'tartan',
           'construction': 'bare', 'kindergarten': 'residential', 'school': 'residential', 'grassland': 'meadow',
           'forest': 'forest', 'wood': 'forest', 'scrub': 'scrub', 'wetland': 'meadow', 'vineyard': 'orchard',
           'recreation_ground': 'grass', 'golf_course': 'pitch'}
COVER = {'forest': 'forest', 'crop': 'farmland', 'shrub': 'scrub', 'grass': 'meadow', 'barren': 'bare'}

def make_areas():
    layers = []  # (priority, area, type, poly)
    def add(feats, prio, key, table):
        for f in feats:
            t = table.get(f['properties'].get(key))
            if not t: continue
            for poly in polys(local(shape(f['geometry'])).buffer(0).intersection(WORLD)):
                if poly.area < 6: continue
                poly = poly.simplify(0.6 if prio == 0 else 0.3)
                for q in polys(poly):
                    layers.append((prio, q.area, t, q))
    add(load('land_cover'), 0, 'subtype', COVER)
    add(load('land_use'), 1, 'class', LANDUSE)
    add(load('land'), 2, 'class', LANDUSE)
    infra = load('infrastructure')
    add([f for f in infra if f['geometry']['type'] != 'LineString'], 3, 'class',
        {'parking': 'parking', 'parking_space': 'parking', 'platform': 'plaza', 'bus_station': 'parking',
         'hedge': 'hedge'})
    add([f for f in load('water') if 'Polygon' in f['geometry']['type']], 4, 'subtype',
        {k: 'water' for k in ('water', 'reservoir', 'pond', 'lake', 'river', 'canal', 'human_made')})
    add([f for f in infra if f['properties'].get('class') == 'fountain'], 4, 'class', {'fountain': 'water'})
    layers.sort(key=lambda l: (l[0], -l[1]))
    return [{'p': rings(q), 't': G[t]} for _, _, t, q in layers]

def make_waterways():
    out = []
    W = {'river': 7, 'stream': 2.2, 'canal': 3, 'drain': 1.2, 'ditch': 1.2}
    for f in load('water'):
        if 'Line' not in f['geometry']['type']: continue
        p = f['properties']
        w = W.get(p.get('class')) or W.get(p.get('subtype')) or 1.5
        for ln in lines(local(shape(f['geometry'])).intersection(WORLD)):
            if ln.length > 2: out.append({'p': flat(ln.simplify(0.3).coords), 'w': w})
    return out

def make_barriers():
    # type: 0 wall, 1 city wall, 2 hedge, 3 fence
    T = {'wall': 0, 'retaining_wall': 0, 'city_wall': 1, 'hedge': 2, 'fence': 3, 'guard_rail': 3}
    out = []
    for f in load('infrastructure'):
        t = T.get(f['properties'].get('class'))
        if t is None or f['geometry']['type'] != 'LineString': continue
        for ln in lines(local(shape(f['geometry'])).intersection(WORLD)):
            if ln.length > 1: out.append({'p': flat(ln.simplify(0.2).coords), 't': t})
    return out

def make_props():
    trees, props = [], []
    for f in load('land'):
        g = local(shape(f['geometry'])); c = f['properties'].get('class')
        if c == 'tree' and isinstance(g, Point) and WORLD.contains(g):
            trees += [r1(g.x), r1(g.y)]
        elif c == 'tree_row':
            for ln in lines(g.intersection(WORLD)):
                d = 0
                while d <= ln.length:
                    q = ln.interpolate(d); trees += [r1(q.x), r1(q.y)]; d += 8
    # prop type: 0 street lamp, 1 bench, 2 fountain, 3 artwork/monument, 4 post box, 5 bus stop, 6 hydrant, 7 bin
    T = {'street_lamp': 0, 'bench': 1, 'fountain': 2, 'artwork': 3, 'post_box': 4, 'bus_stop': 5,
         'fire_hydrant': 6, 'waste_basket': 7}
    for f in load('infrastructure'):
        t = T.get(f['properties'].get('class'))
        if t is None or f['geometry']['type'] != 'Point': continue
        g = local(shape(f['geometry']))
        if WORLD.contains(g): props += [t, r1(g.x), r1(g.y)]
    return trees, props

# ---------------------------------------------------------------- main
if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    buildings, centre = make_buildings()
    roads, rails = make_roads(centre)
    areas = make_areas()
    trees, props = make_props()
    q = np.clip(np.round((HEIGHT - MIN_ELEV) * 10), 0, 65535).astype('<u2')
    q.tofile(os.path.join(OUT, 'height.bin'))
    world = {
        'meta': {'id': MAP, 'name': NAME, 'bbox': [WEST, SOUTH, EAST, NORTH], 'sizeX': r1(SIZE_X), 'sizeZ': r1(SIZE_Z),
                 'minElevation': MIN_ELEV, 'hgrid': {'w': GW, 'h': GH, 'cell': HCELL},
                 'centre': [r1(centre[0]), r1(centre[1])],
                 'attribution': '© OpenStreetMap contributors (ODbL) via Overture Maps Foundation; '
                                'elevation: Mapzen Terrain Tiles (SRTM/EU-DEM and others)'},
        'buildings': buildings, 'roads': roads, 'rails': rails, 'areas': areas,
        'waterways': make_waterways(), 'barriers': make_barriers(), 'trees': trees, 'props': props,
    }
    path = os.path.join(OUT, 'world.json')
    json.dump(world, open(path, 'w'), separators=(',', ':'), ensure_ascii=False)
    # register the map in the manifest the app reads its map list from
    mpath = os.path.join(PUBLIC, 'maps.json')
    man = json.load(open(mpath)) if os.path.exists(mpath) else {'default': DEFAULT_MAP, 'maps': []}
    man['maps'] = [m for m in man['maps'] if m['id'] != MAP] + [{'id': MAP, 'name': NAME, 'path': 'data/' + MAP}]
    man['maps'].sort(key=lambda m: m['name'])
    json.dump(man, open(mpath, 'w'), indent=2, ensure_ascii=False)
    print({k: (len(v) if isinstance(v, list) else '') for k, v in world.items()})
    print('world.json %.2f MB, height grid %dx%d, elevation %.0f..%.0f m, size %.0f x %.0f m' % (
        os.path.getsize(path) / 1e6, GW, GH, HEIGHT.min(), HEIGHT.max(), SIZE_X, SIZE_Z))
