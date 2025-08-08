import { AfterViewInit, Component, OnDestroy } from '@angular/core';
import * as L from 'leaflet';
import { HttpClient } from '@angular/common/http';
import proj4 from 'proj4';
import { debounceTime, fromEvent, Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { MultiPolygon } from 'geojson';

const EPSG3857 = '+proj=merc +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs';
const EPSG4326 = '+proj=longlat +datum=WGS84 +no_defs';

type HexagonFeatureCollection = {
  type: 'FeatureCollection';
  features: Array<HexagonFeature>;
}

type HexagonFeature = {
  type: 'Feature';
  geometry: MultiPolygon;
  properties: { COLOR_HEX: string; ID: number };
};

@Component({
  selector: 'app-map',
  imports: [],
  templateUrl: './map.component.html',
  styleUrl: './map.component.scss'
})
export class MapComponent implements AfterViewInit, OnDestroy {
  private map!: L.Map;
  private destroy$ = new Subject<void>();
  private worker!: Worker | null;
  private pendingRequestId = 0;

  constructor(private http: HttpClient) {}

  ngAfterViewInit(): void {
    this.initWorker();
    this.initMap();
    this.loadData();

    // recalculate cells by every zoom
    fromEvent(this.map, 'zoomend')
      .pipe(
        debounceTime(150),
        takeUntil(this.destroy$))
      .subscribe(() => this.refreshHexagons());

    fromEvent(this.map, 'moveend')
      .pipe(debounceTime(200), takeUntil(this.destroy$))
      .subscribe(() => this.refreshHexagons());
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private initMap(): void {
    this.map = L.map('map').setView([19.76101, 38.95946], 5);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap',
    }).addTo(this.map);
  }

  private initWorker(): void {
    this.worker = new Worker(new URL('../../workers/h3.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data) return;
      if (data.type === 'inited') {
        // worker ready
        console.log('H3 worker initialised');
        // initial refresh now (if needed)
        this.refreshHexagons();
      } else if (data.type === 'polygons') {
        // draw polygons returned by worker
        this.drawPolygonsFromWorker(data.polygons);
      } else if (data.type === 'error') {
        console.error('Worker error:', data.message);
      }
    };
  }

  private loadData(): void {
    this.http
      .get<HexagonFeatureCollection>('assets/data.json')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (featureCollection) => {
          const converted = featureCollection.features.map((f) => this.convertFeatureTo4326(f));
          const resolutions = [1, 2, 3, 4, 5];
          this.worker?.postMessage({ type: 'init', features: converted, resolutions });
        },
        error: (err) => console.error('Failed to load data', err),
      });
  }

  private refreshHexagons(): void {
    if (!this.worker) return;

    const resolution = this.getResolutionForZoom(this.map.getZoom());

    const b = this.map.getBounds();
    const bounds = {
      north: b.getNorth(),
      south: b.getSouth(),
      west: b.getWest(),
      east: b.getEast(),
    };

    const requestId = ++this.pendingRequestId;

    this.worker.postMessage({
      type: 'getPolygons',
      requestId,
      resolution,
      bounds
    });
  }

  private drawPolygonsFromWorker(polygons: Array<{ id: number; cell: string; coords: number[][]; color: string }>) {
    // remove old hex layers
    this.map.eachLayer((layer) => {
      if ((layer as any)._isHexagonLayer) {
        this.map.removeLayer(layer);
      }
    });

    // draw returned polygons (coords already [lat,lng])
    polygons.forEach((p) => {
      const polygon = L.polygon(p.coords as L.LatLngExpression[], {
        color: `#${p.color}`,
        weight: 1,
        fillOpacity: 0.6,
      });
      (polygon as any)._isHexagonLayer = true;
      polygon.addTo(this.map);
    });
  }

  private convertFeatureTo4326(f: HexagonFeature): HexagonFeature {
    const newCoords = f.geometry.coordinates.map((poly) =>
      poly.map((ring) =>
        ring.map(([x, y]) => {
          const [lng, lat] = proj4(EPSG3857, EPSG4326, [x, y]) as [number, number];
          return [lng, lat];
        })
      )
    );

    return {
      ...f,
      geometry: { ...f.geometry, coordinates: newCoords },
    };
  }

  private getResolutionForZoom(z: number): number {
    return Math.max(1, Math.min(5, z - 1));
  }
}
