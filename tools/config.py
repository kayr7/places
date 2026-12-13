# Shared configuration for the data pipeline.
# Bounding box of the simulated area (Weil der Stadt, Baden-Württemberg).
WEST, SOUTH, EAST, NORTH = 8.850, 48.739, 8.893, 48.762
OVERTURE_RELEASE = '2026-11-18.0'
DEM_ZOOM = 15
import math, os
LAT0 = (SOUTH + NORTH) / 2
M_PER_DEG_LAT = 111132.92 - 559.82 * math.cos(2 * math.radians(LAT0)) + 1.175 * math.cos(4 * math.radians(LAT0))
M_PER_DEG_LON = 111412.84 * math.cos(math.radians(LAT0)) - 93.5 * math.cos(3 * math.radians(LAT0))
SIZE_X = (EAST - WEST) * M_PER_DEG_LON    # metres, west -> east
SIZE_Z = (NORTH - SOUTH) * M_PER_DEG_LAT  # metres, north -> south
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, 'cache')
OUT = os.path.join(HERE, '..', 'public', 'data')

def to_local(lon, lat):
    """lon/lat -> local metres. x grows east, z grows south, origin = NW corner."""
    return (lon - WEST) * M_PER_DEG_LON, (NORTH - lat) * M_PER_DEG_LAT
