/** Camps mode's address: #camps or #camps,zoom,lat,lon. Sun mode keeps #lat,lon[,date]. */

export interface MapView { zoom: number; lat: number; lon: number }

/** Null when the hash is not a Camps link; a view of null means "wherever the map was". */
export function parseCampsHash(hash: string): { view: MapView | null } | null {
  if (!/^#camps(,|$)/.test(hash)) return null;
  const m = /^#camps,(\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(hash);
  if (!m) return { view: null };
  const [zoom, lat, lon] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const valid = zoom <= 22 && Math.abs(lat) <= 85 && Math.abs(lon) <= 180;
  return { view: valid ? { zoom, lat, lon } : null };
}

export function campsHash({ zoom, lat, lon }: MapView): string {
  return `#camps,${zoom.toFixed(2)},${lat.toFixed(4)},${lon.toFixed(4)}`;
}
