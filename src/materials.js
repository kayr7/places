// Shared constants between the texture painter (main thread), the shader and the world generator (workers).

// Texture array layers.
export const L = {
  GRASS: 0, MEADOW: 1, FARMLAND: 2, FOREST: 3, DIRT: 4, SAND: 5, GRAVEL: 6, ASPHALT: 7, PAVERS: 8, COBBLE: 9,
  STEPS: 10, WATER: 11, PITCH: 12, TARTAN: 13, BALLAST: 14, RAIL: 15, PAINT: 16, SLEEPER: 17,
  // facades come in triples: plain, window, door
  PLASTER: 18, PLASTER_WIN: 19, PLASTER_DOOR: 20,
  TIMBER: 21, TIMBER_WIN: 22, TIMBER_DOOR: 23,
  STONE: 24, STONE_WIN: 25, STONE_DOOR: 26,
  BRICK: 27, BRICK_WIN: 28, BRICK_DOOR: 29,
  MODERN: 30, MODERN_WIN: 31, MODERN_DOOR: 32,
  METAL_PANEL: 33, PLANKS: 34, GARAGE_DOOR: 35,
  ROOF_TILE: 36, ROOF_DARK: 37, ROOF_FLAT: 38, ROOF_METAL: 39,
  BARK: 40, LEAVES: 41, CONIFER: 42, HEDGE: 43, IRON: 44, LIGHT: 45, YELLOW: 46, RED: 47, BRONZE: 48,
  BLOSSOM: 49,
};
export const LAYER_COUNT = 50;

// Size in metres that one repetition of each texture covers.
export const TILE = new Float32Array(LAYER_COUNT).fill(2);
for (let i = L.PLASTER; i <= L.MODERN_DOOR; i++) TILE[i] = 3;   // one facade tile = one storey x one window bay
TILE[L.GARAGE_DOOR] = 3; TILE[L.METAL_PANEL] = 3; TILE[L.PLANKS] = 2;
TILE[L.FARMLAND] = 4; TILE[L.PITCH] = 8; TILE[L.WATER] = 4; TILE[L.ASPHALT] = 3;
TILE[L.PAINT] = 1; TILE[L.RAIL] = 1; TILE[L.SLEEPER] = 1; TILE[L.IRON] = 1; TILE[L.LIGHT] = 1; TILE[L.YELLOW] = 1;
TILE[L.RED] = 1; TILE[L.BRONZE] = 1; TILE[L.BARK] = 1; TILE[L.LEAVES] = 2; TILE[L.CONIFER] = 2; TILE[L.HEDGE] = 1.5;
TILE[L.STEPS] = 1; TILE[L.ROOF_TILE] = 2; TILE[L.ROOF_DARK] = 2; TILE[L.BLOSSOM] = 2;

// Per-face shader modes.
export const MODE = { PLAIN: 0, FACADE: 1, GLOW: 2, WATER: 3, NATURAL: 4, FOLIAGE: 5, GARAGE: 6, MONUMENT: 7 };

// Codes written by tools/build_world.py
export const STYLE = { PLASTER: 0, TIMBER: 1, STONE: 2, BRICK: 3, CONCRETE: 4, WOODEN: 5, GARAGE: 6, MODERN: 7 };
export const ROOF = { FLAT: 0, GABLED: 1, HIPPED: 2, SKILLION: 3 };
export const SURF = [L.ASPHALT, L.PAVERS, L.COBBLE, L.GRAVEL, L.DIRT, L.STEPS];
export const AREA = {
  GRASS: 0, MEADOW: 1, FARMLAND: 2, FOREST: 3, SCRUB: 4, ORCHARD: 5, GARDEN: 6, SAND: 7, PITCH: 8, PLAZA: 9,
  PARKING: 10, BALLAST: 11, CEMETERY: 12, YARD: 13, WATER: 14, PARK: 15, RESIDENTIAL: 16, URBAN: 17, HEDGE: 18,
  TARTAN: 19, BARE: 20,
};
export const AREA_GROUND = [
  L.GRASS, L.MEADOW, L.FARMLAND, L.FOREST, L.MEADOW, L.MEADOW, L.GRASS, L.SAND, L.PITCH, L.PAVERS,
  L.ASPHALT, L.BALLAST, L.GRASS, L.GRAVEL, L.WATER, L.GRASS, L.GRASS, L.PAVERS, L.GRASS, L.TARTAN, L.DIRT,
];

// Level of detail: voxel edge length in metres. Every chunk is CHUNK x CHUNK columns.
export const CHUNK = 32;
export const LOD_VOXEL = [0.5, 1, 2];
export const BLOCK = 64;              // metres; one block = 4x4 L0 chunks = 2x2 L1 chunks = 1 L2 chunk
