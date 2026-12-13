# Shared configuration for the data pipeline.
# Every entry of MAPS is one world that can be built and selected in the app.
# Build another one with:  MAP=<id> npm run data
#   bbox   west, south, east, north (degrees). Keep it to a few km: the whole map is loaded at once.
#   centre name prefix of the building that marks the town centre (spawn point, old-town styling).
MAPS = {
    'weil-der-stadt': {'name': 'Weil der Stadt', 'bbox': (8.850, 48.739, 8.893, 48.762), 'centre': 'Rathaus'},
}
DEFAULT_MAP = 'weil-der-stadt'
import os
MAP = os.environ.get('MAP', DEFAULT_MAP)
if MAP not in MAPS: raise SystemExit(f'unknown MAP "{MAP}" - add it to MAPS in tools/config.py ({", ".join(MAPS)})')
NAME, CENTRE_NAME = MAPS[MAP]['name'], MAPS[MAP].get('centre', 'Rathaus')
WEST, SOUTH, EAST, NORTH = MAPS[MAP]['bbox']
OVERTURE_RELEASE = '2026-11-18.0'
DEM_ZOOM = 15
import math
LAT0 = (SOUTH + NORTH) / 2
M_PER_DEG_LAT = 111132.92 - 559.82 * math.cos(2 * math.radians(LAT0)) + 1.175 * math.cos(4 * math.radians(LAT0))
M_PER_DEG_LON = 111412.84 * math.cos(math.radians(LAT0)) - 93.5 * math.cos(3 * math.radians(LAT0))
SIZE_X = (EAST - WEST) * M_PER_DEG_LON    # metres, west -> east
SIZE_Z = (NORTH - SOUTH) * M_PER_DEG_LAT  # metres, north -> south
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE_SHARED = os.path.join(HERE, 'cache')          # downloads shared by all maps (textures)
CACHE = os.path.join(CACHE_SHARED, MAP)             # raw map layers and elevation tiles of this map
PUBLIC = os.path.join(HERE, '..', 'public')
OUT = os.path.join(PUBLIC, 'data', MAP)

def to_local(lon, lat):
    """lon/lat -> local metres. x grows east, z grows south, origin = NW corner."""
    return (lon - WEST) * M_PER_DEG_LON, (NORTH - lat) * M_PER_DEG_LAT
