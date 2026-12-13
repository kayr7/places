"""Download Terrarium elevation tiles (Mapzen/AWS Terrain Tiles, public) covering the bbox."""
import math, os, urllib.request
from config import WEST, SOUTH, EAST, NORTH, DEM_ZOOM, CACHE

def tile(lon, lat, z=DEM_ZOOM):
    n = 2 ** z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n

if __name__ == '__main__':
    os.makedirs(os.path.join(CACHE, 'dem'), exist_ok=True)
    x0, y0 = tile(WEST - 0.004, NORTH + 0.003)
    x1, y1 = tile(EAST + 0.004, SOUTH - 0.003)
    for x in range(int(x0), int(x1) + 1):
        for y in range(int(y0), int(y1) + 1):
            out = os.path.join(CACHE, 'dem', f'{DEM_ZOOM}_{x}_{y}.png')
            if not os.path.exists(out):
                urllib.request.urlretrieve(
                    f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{DEM_ZOOM}/{x}/{y}.png', out)
                print('fetched', out)
