"""Download CC0 photo textures from Poly Haven and store small tileable copies in public/textures.

Usage: python3 tools/build_textures.py        (needs: pip install pillow, network access to polyhaven)
All Poly Haven assets are CC0 (public domain): https://polyhaven.com/license
"""
import json, os, io, urllib.request
from PIL import Image, ImageEnhance
from config import CACHE_SHARED, PUBLIC

# our name -> (Poly Haven asset id, brightness, saturation)
TEXTURES = {
    'grass': ('sparse_grass', 1.35, 0.9), 'meadow': ('leafy_grass', 1.05, 1.0), 'farmland': ('farm_soil', 1.25, 0.9),
    'forest': ('forest_floor', 0.8, 0.8), 'dirt': ('raked_dirt', 1.0, 1.0), 'sand': ('dirt_floor', 1.0, 0.8),
    'gravel': ('gravel_floor_02', 0.92, 1.0), 'asphalt': ('asphalt_02', 0.95, 1.0), 'pavers': ('concrete_pavers', 1.25, 0.7),
    'cobble': ('cobblestone_floor_08', 0.95, 0.9), 'steps': ('stone_tiles_02', 1.0, 1.0), 'ballast': ('rocky_gravel', 1.25, 0.3),
    'roof_tile': ('clay_roof_tiles_03', 1.0, 0.95), 'roof_old': ('roof_09', 0.95, 1.0), 'roof_dark': ('grey_roof_tiles_02', 0.6, 0.6),
    'plaster': ('plastered_wall_02', 1.12, 0.6), 'stone': ('sandstone_blocks_05', 0.88, 1.25), 'brick': ('red_brick_03', 1.15, 1.0),
    'planks': ('weathered_brown_planks', 1.0, 1.0), 'beam': ('medieval_wood', 0.75, 1.2), 'bark': ('bark_brown_02', 0.9, 1.0),
    'metal': ('corrugated_iron_02', 1.7, 0.5),
}
SIZE = 256

def fetch(asset):
    path = os.path.join(CACHE_SHARED, 'ph', asset + '.jpg')
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        req = lambda u: urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'texture-fetch'}), timeout=90).read()
        files = json.loads(req(f'https://api.polyhaven.com/files/{asset}'))
        open(path, 'wb').write(req(files['Diffuse']['1k']['jpg']['url']))
    return Image.open(path).convert('RGB')

if __name__ == '__main__':
    out = os.path.join(PUBLIC, 'textures')
    os.makedirs(out, exist_ok=True)
    for name, (asset, bright, sat) in TEXTURES.items():
        im = fetch(asset).resize((SIZE, SIZE), Image.LANCZOS)
        im = ImageEnhance.Color(ImageEnhance.Brightness(im).enhance(bright)).enhance(sat)
        im.save(os.path.join(out, name + '.jpg'), quality=86)
        print(name, asset)
