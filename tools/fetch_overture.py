"""Download OpenStreetMap-derived map layers for the bbox from Overture Maps (public S3 bucket).

Usage: python3 tools/fetch_overture.py            # fetches every layer into tools/cache/<map>/raw
Requires: pip install pyarrow shapely
"""
import sys, os, json, time
import pyarrow.fs as fs, pyarrow.dataset as ds, pyarrow.compute as pc
import shapely, shapely.wkb
from config import WEST, SOUTH, EAST, NORTH, OVERTURE_RELEASE, CACHE

THEME = {'building': 'buildings', 'building_part': 'buildings', 'segment': 'transportation',
         'land_use': 'base', 'water': 'base', 'land': 'base', 'land_cover': 'base',
         'infrastructure': 'base', 'place': 'places'}

def fetch(t, out):
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', proxy_options=os.environ.get('HTTPS_PROXY'),
                         request_timeout=120, connect_timeout=30)
    path = f'overturemaps-us-west-2/release/{OVERTURE_RELEASE}/theme={THEME[t]}/type={t}/'
    d = ds.dataset(path, filesystem=s3, format='parquet')
    f = ((pc.field('bbox', 'xmin') < EAST) & (pc.field('bbox', 'xmax') > WEST) &
         (pc.field('bbox', 'ymin') < NORTH) & (pc.field('bbox', 'ymax') > SOUTH))
    t0 = time.time()
    tb = d.to_table(filter=f)
    print(t, tb.num_rows, 'rows', round(time.time() - t0), 's', file=sys.stderr)
    feats = []
    for row in tb.to_pylist():
        g = shapely.wkb.loads(row.pop('geometry'))
        row.pop('bbox', None)
        feats.append({'type': 'Feature', 'geometry': json.loads(shapely.to_geojson(g)), 'properties': row})
    json.dump({'type': 'FeatureCollection', 'features': feats}, open(out, 'w'), default=str)

if __name__ == '__main__':
    os.makedirs(os.path.join(CACHE, 'raw'), exist_ok=True)
    for t in (sys.argv[1:] or [k for k in THEME if k != 'place']):
        fetch(t, os.path.join(CACHE, 'raw', t + '.geojson'))
