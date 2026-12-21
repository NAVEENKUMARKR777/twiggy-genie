export interface LatLng {
  lat: number;
  lng: number;
}

/** Roads are longer than the straight line: distance is scaled by this factor. */
export const ROAD_FACTOR = 1.3;
/** Average rider speed in city traffic. */
export const RIDER_SPEED_KMPH = 25;

const EARTH_RADIUS_KM = 6371;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Rider travel time in whole minutes (at least 1). */
export function travelMinutes(distanceKm: number): number {
  return Math.max(1, Math.ceil(((distanceKm * ROAD_FACTOR) / RIDER_SPEED_KMPH) * 60));
}

/** Delivery ETA as the dataset defines it: prep time plus travel time. */
export function deliveryEta(prepMinutes: number, travel: number): number {
  return prepMinutes + travel;
}

export function roundKm(km: number): number {
  return Math.round(km * 10) / 10;
}
