# Weil der Stadt – open world

Walk (or fly) through a 3D reconstruction of **Weil der Stadt**, Baden-Württemberg, built with
[three.js](https://threejs.org) from open map data and real terrain elevation.

![Skyline with St. Peter und Paul](docs/skyline.png)
![Marktplatz](docs/marktplatz.png)

## Run it

```bash
npm install
npm run dev        # then open the printed URL
npm run build      # static site in dist/
```

### Play online (GitHub Pages)

The workflow in `.github/workflows/pages.yml` builds the site and publishes it on every push to `main`.
One-time setup: in the repository open **Settings → Pages** and set **Source** to **GitHub Actions**.
The world is then served at `https://kayr7.github.io/places/`.

| Key | Action |
| --- | --- |
| `W A S D` / arrows | walk |
| mouse | look (click to capture the pointer, `Esc` to release) |
| `Shift` | run |
| `Space` | jump / fly up |
| `F` | toggle flying, `C` fly down |
| `T` / `G` | time of day ±1 h |
| `M` | open the map – click anywhere on it to travel there |

The panel in the top right teleports to named landmarks (Rathaus, St. Peter und Paul, Kepler-Museum …),
sets the time of day and the view distance. The map (`M`, or tap the minimap) shows the whole world:
scroll or pinch to zoom, drag to pan, click to travel to that spot. On touch screens the left half of the screen moves and the
right half looks around.

## What is real and what is generated

| Real data | Generated |
| --- | --- |
| Terrain elevation (≈120 m of relief) | Windows, doors, shutters and half-timbering, painted over the photo textures at start-up |
| ~4,000 building footprints, heights / floor counts / roof shapes where mapped | Missing heights, roof pitch, facade style and colour (seeded per building) |
| Roads, paths, steps, railway with surface type and names | Chimneys, kerbs, road markings |
| Photo textures of real materials (roof tiles, plaster, sandstone, brick, cobbles, asphalt, grass …) | Foliage and water textures |
| Land use (forest, meadow, farmland, orchards, parks, pitches …), rivers, streams, ponds | Individual trees inside forests, orchards and gardens |
| Mapped trees, hedges, walls, the medieval town wall, street lamps, benches, fountains, monuments | Church towers (the church is mapped as a single outline) |

Area covered: 3.2 km × 2.6 km (8.850–8.893° E, 48.739–48.762° N).

## Adding another map

The app reads its list of maps from `public/maps.json` and offers them in the **Map** selector
(`?map=<id>` in the URL selects one directly). To add a town:

1. Add an entry with a name and bounding box to `MAPS` in `tools/config.py`.
2. Run `MAP=<id> npm run data`. This downloads the layers, writes `public/data/<id>/` and registers
   the map in `public/maps.json`.
3. Commit the new files.

Keep the area to a few kilometres across – a map is loaded as a whole.

## How it works

- `tools/` – data pipeline (Python). `fetch_overture.py` downloads the OpenStreetMap-derived layers from
  the public Overture Maps bucket, `fetch_dem.py` downloads Terrarium elevation tiles, and
  `build_world.py` converts both to local metre coordinates and writes `public/data/<map>/world.json`
  (vector features) and `public/data/<map>/height.bin` (4 m elevation grid). Re-run with `npm run data`
  (needs `pip install pyarrow shapely numpy pillow`).
- `tools/build_textures.py` downloads the photo textures and writes small tileable copies to
  `public/textures/`.
- `src/worldgen.js` – runs in web workers. For each chunk it builds a smooth terrain mesh whose ground
  materials (road, kerb, grass, field, water …) are classified per vertex and blended in the shader,
  extrudes every building footprint into walls with a real gabled / hipped / lean-to roof, and adds
  trees, hedges, walls, the town wall, rails, fountains, lamps and benches as small procedural models.
  The same code produces three levels of detail (0.5 m, 1 m and 2 m terrain grid) that are swapped by
  distance.
- `src/textures.js` – assembles the texture array: photo textures for the materials, with windows,
  doors and timber framing painted on top for the facade variants.
- `src/main.js` – renderer, sky, sun / moon / street-lamp lighting with shadows, shader hooks that blend the
  ground materials, pick window / door variants per facade bay and light windows at night, HUD and minimap.
- `src/player.js` – first-person controller colliding against a half-metre height grid.

## Data sources & licences

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL, obtained through
  the [Overture Maps Foundation](https://overturemaps.org) release `2026-11-18.0`
  (a small share of building footprints comes from Microsoft ML Buildings, also ODbL).
- Elevation: [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS Open Data
  (SRTM, EU-DEM and other sources).

- Textures: [Poly Haven](https://polyhaven.com) photo-scanned materials, CC0.

Google Maps / Street View data is not used: its terms do not allow extracting map content, so the world
is built from open data only.
