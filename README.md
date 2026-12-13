# Weil der Stadt – open voxel world

Walk (or fly) through a voxel reconstruction of **Weil der Stadt**, Baden-Württemberg, built with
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
| `M` | toggle minimap |

The panel in the top right teleports to named landmarks (Rathaus, St. Peter und Paul, Kepler-Museum …),
sets the time of day and the view distance. On touch screens the left half of the screen moves and the
right half looks around.

## What is real and what is generated

| Real data | Generated |
| --- | --- |
| Terrain elevation (≈120 m of relief) | Textures – all painted procedurally at start-up, no image files |
| ~4,000 building footprints, heights / floor counts / roof shapes where mapped | Missing heights, roof pitch, facade style and colour (seeded per building) |
| Roads, paths, steps, railway with surface type and names | Windows, doors, half-timbering patterns |
| Land use (forest, meadow, farmland, orchards, parks, pitches …), rivers, streams, ponds | Individual trees inside forests, orchards and gardens |
| Mapped trees, hedges, walls, the medieval town wall, street lamps, benches, fountains, monuments | Church towers (the church is mapped as a single outline) |

Area covered: 3.2 km × 2.6 km (8.850–8.893° E, 48.739–48.762° N).

## How it works

- `tools/` – data pipeline (Python). `fetch_overture.py` downloads the OpenStreetMap-derived layers from
  the public Overture Maps bucket, `fetch_dem.py` downloads Terrarium elevation tiles, and
  `build_world.py` converts both to local metre coordinates and writes `public/data/world.json`
  (vector features) and `public/data/height.bin` (4 m elevation grid). Re-run with `npm run data`
  (needs `pip install pyarrow shapely numpy pillow`); change the bounding box in `tools/config.py`
  to build a different town.
- `src/worldgen.js` – runs in web workers. For each chunk it rasterises the map features into voxel
  columns, stacks terrain, buildings (with pitched roofs), walls, trees and street furniture into a
  voxel grid and greedy-meshes it. The same code produces three levels of detail (0.5 m, 1 m and 2 m
  voxels) that are swapped by distance.
- `src/textures.js` – paints the texture array (ground, facades, roofs, foliage) on canvases.
- `src/main.js` – renderer, sky, sun / moon / street-lamp lighting with shadows, shader hooks that pick
  window / door variants per facade bay and light windows at night, HUD and minimap.
- `src/player.js` – first-person controller with voxel-column collision.

## Data sources & licences

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL, obtained through
  the [Overture Maps Foundation](https://overturemaps.org) release `2026-11-18.0`
  (a small share of building footprints comes from Microsoft ML Buildings, also ODbL).
- Elevation: [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS Open Data
  (SRTM, EU-DEM and other sources).

Google Maps / Street View data is not used: its terms do not allow extracting map content, so the world
is built from open data only.
