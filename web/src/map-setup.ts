// MapLibre runs its tile/geometry work in a Web Worker shipped as a separate file. Hand its bundled
// URL to the map components (src/ui/map.tsx), which load MapLibre only when a map is on screen.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';

(globalThis as { __maplibreWorkerUrl?: string }).__maplibreWorkerUrl = workerUrl;
