import { mapFrame, project } from './place-map'
import { chapterSlugFor } from './places'
import type { SyncResult } from './types'

/** The /places overview draws every outing on this frame. */
export const OVERVIEW_MAP = 'elsewhere'

export interface PhotoLocation {
  climb_id: string
  latitude: number
  longitude: number
  photo_id: string
}

export interface ClimbLocationsResult extends SyncResult {
  /** Outings that still have no pin: no geotagged photo is linked to them yet. */
  unplaced: string[]
  /** Pins that fall outside a map they belong on, so that map needs a wider frame (`npm run maps`). */
  outside_map: { climb: string; map: string }[]
}

/** Published positions are approximate: never store more than 2 decimals. */
const round = (value: number) => Math.round(value * 100) / 100 || 0

export async function fetchPhotoLocations(
  origin: string,
  fetchFn: typeof fetch = fetch,
): Promise<PhotoLocation[]> {
  const response = await fetchFn(new URL('/api/climb-locations', origin), {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`photos-api returned ${response.status}`)
  const body = (await response.json()) as { locations?: PhotoLocation[] }
  return (body.locations ?? []).filter(
    location =>
      Number.isFinite(location.latitude) &&
      Number.isFinite(location.longitude) &&
      Math.abs(location.latitude) <= 90 &&
      Math.abs(location.longitude) <= 180,
  )
}

const label = (climb: { date: string | null; title: string | null; id: string }) =>
  `${climb.date?.slice(0, 10) ?? 'undated'} ${climb.title ?? climb.id}`

/**
 * Pin every outing that has no location yet, from its linked photos' GPS in
 * photos-api. Existing rows, including hand-corrected and hidden ones, are never
 * changed. Reports outings that still lack a pin and pins outside their maps
 * without failing the sync: both need a person, not a retry.
 */
export async function syncClimbLocations(
  DB: D1Database,
  photoLocations: PhotoLocation[],
): Promise<ClimbLocationsResult> {
  const result: ClimbLocationsResult = {
    table: 'climb_locations',
    inserted: 0,
    updated: 0,
    deleted: 0,
    errors: [],
    unplaced: [],
    outside_map: [],
  }

  const climbs = await DB.prepare(
    `SELECT c.id, c.date, c.title, c.state, l.latitude, l.longitude, l.hidden
     FROM climbs c LEFT JOIN climb_locations l ON l.climb_id = c.id
     ORDER BY c.date DESC`,
  ).all<{
    id: string
    date: string | null
    title: string | null
    state: string | null
    latitude: number | null
    longitude: number | null
    hidden: number | null
  }>()

  const byClimb = new Map(photoLocations.map(location => [location.climb_id, location]))
  const insert = DB.prepare(
    `INSERT INTO climb_locations (climb_id, latitude, longitude, source)
     VALUES (?, ?, ?, 'exif') ON CONFLICT(climb_id) DO NOTHING`,
  )
  const statements: D1PreparedStatement[] = []

  for (const climb of climbs.results ?? []) {
    let latitude = climb.latitude
    let longitude = climb.longitude
    if (latitude === null || longitude === null) {
      const found = byClimb.get(climb.id)
      if (!found) {
        result.unplaced.push(label(climb))
        continue
      }
      latitude = round(found.latitude)
      longitude = round(found.longitude)
      statements.push(insert.bind(climb.id, latitude, longitude))
    }
    if (climb.hidden) continue

    for (const map of new Set([chapterSlugFor(climb.state), OVERVIEW_MAP])) {
      const frame = mapFrame(map)
      if (frame && !project(frame, latitude, longitude)) {
        result.outside_map.push({ climb: label(climb), map })
      }
    }
  }

  if (statements.length > 0) {
    const writes = await DB.batch(statements)
    result.inserted = writes.reduce((sum, write) => sum + (write.meta?.changes ?? 0), 0)
  }
  return result
}
