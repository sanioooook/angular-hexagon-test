import { cellToBoundary, cellToLatLng, polygonToCells } from 'h3-js';
import { MultiPolygon } from 'geojson';

type HexFeature = {
  type: 'Feature';
  geometry: MultiPolygon;
  properties: { COLOR_HEX: string; ID: number };
};

type InitMessage = {
  type: 'init';
  features: HexFeature[];
  resolutions: number[];
};

type GetPolygonsMessage = {
  type: 'getPolygons';
  requestId: number;
  resolution: number;
  bounds: { north: number; south: number; west: number; east: number };
};

type WorkerResponse =
  | { type: 'inited' }
  | {
  type: 'polygons';
  requestId: number;
  polygons: Array<{ id: number; cell: string; coords: number[][]; color: string }>
}
  | { type: 'error'; message: string };

let cache: Record<number, Record<number, string[]>> = {};
let featuresStore: Record<number, HexFeature> = {};

function cellInBounds(cell: string, bounds: { north: number; south: number; west: number; east: number }) {
  const latlng = cellToLatLng(cell);
  const lat = latlng[0];
  const lng = latlng[1];

  return lat <= bounds.north && lat >= bounds.south && lng >= bounds.west && lng <= bounds.east;
}

function cellBoundaryLatLng(cell: string): number[][] {
  const boundary = cellToBoundary(cell);
  return boundary.map(([lat, lng]) => [lat, lng]);
}

function polyfillPolygonRings(polygonRings: any[], resolution: number): string[] {
  try {
    const cells = polygonToCells(polygonRings, resolution, true) as string[];
    return cells || [];
  } catch (e) {
    return [];
  }
}

self.addEventListener('message', (ev: MessageEvent) => {
  const data = ev.data as InitMessage | GetPolygonsMessage;
  if (!data || !data.type) {
    (self as any).postMessage({type: 'error', message: 'Invalid message'} as WorkerResponse);
    return;
  }

  if (data.type === 'init') {
    try {
      const {features, resolutions} = data as InitMessage;
      cache = {};
      featuresStore = {};

      features.forEach((f) => {
        featuresStore[f.properties.ID] = f;
      });

      resolutions.forEach((res) => {
        cache[res] = {};
        features.forEach((f) => {
          try {
            const multi = f.geometry.coordinates as any[];
            const set = new Set<string>();

            for (let pi = 0; pi < multi.length; pi++) {
              const polygon = multi[pi];
              const cells = polyfillPolygonRings(polygon, res);
              for (let ci = 0; ci < cells.length; ci++) set.add(cells[ci]);
            }

            cache[res][f.properties.ID] = Array.from(set);
          } catch (err) {
            cache[res][f.properties.ID] = [];
          }
        });
      });

      (self as any).postMessage({type: 'inited'} as WorkerResponse);
    } catch (err) {
      (self as any).postMessage({type: 'error', message: (err as Error).message} as WorkerResponse);
    }
    return;
  }

  if (data.type === 'getPolygons') {
    const msg = data as GetPolygonsMessage;

    try {
      const resCache = cache[msg.resolution];
      if (!resCache) {
        (self as any).postMessage({
          type: 'polygons',
          requestId: msg.requestId,
          polygons: []
        } as WorkerResponse);
        return;
      }

      const polygonsResult: Array<{ id: number; cell: string; coords: number[][]; color: string }> = [];

      for (const fidStr of Object.keys(resCache)) {
        const fid = Number(fidStr);
        const cells = resCache[fid];
        if (!cells || cells.length === 0) continue;

        const visibleCells = cells.filter(c => cellInBounds(c, msg.bounds));

        const color = featuresStore[fid]?.properties.COLOR_HEX || '000000';
        for (const cell of visibleCells) {
          const coords = cellBoundaryLatLng(cell);
          polygonsResult.push({ id: fid, cell, coords, color });
        }
      }

      (self as any).postMessage({
        type: 'polygons',
        requestId: msg.requestId,
        polygons: polygonsResult
      } as WorkerResponse);

    } catch (err) {
      (self as any).postMessage({
        type: 'error',
        message: (err as Error).message
      } as WorkerResponse);
    }
    return;
  }
});
