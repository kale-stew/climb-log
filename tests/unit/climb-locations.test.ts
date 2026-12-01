import { describe, expect, it, vi } from 'vitest'
import { fetchPhotoLocations, syncClimbLocations } from '../../src/lib/climb-locations'
import { sqliteD1 } from '../helpers/sqlite-d1'

vi.mock('cloudflare:workers', () => ({ env: {} }))
const { syncLocations } = await import('../../src/pages/api/cron')

const MIGRATIONS = [
  'migrations/0001_initial_schema.sql',
  'migrations/0002_fix_nullable.sql',
  'migrations/0006_climb_locations.sql',
  'migrations/0007_climb_summits.sql',
]

function seededDb() {
  const db = sqliteD1(MIGRATIONS)
  const climb = db.sqlite.prepare('INSERT INTO climbs (id, date, title, state) VALUES (?, ?, ?, ?)')
  climb.run('guagua', '2026-11-30', 'Hike Volcán Guagua', 'Ecuador')
  climb.run('pasochoa', '2026-11-28', 'Hike Volcán Pasochoa', 'Ecuador')
  climb.run('snowmass', '2026-02-24', 'Ski Aspen-Snowmass', 'Colorado')
  climb.run('bierstadt', '2021-07-07', 'Climb Mount Bierstadt', 'Colorado')
  db.sqlite
    .prepare(
      "INSERT INTO climb_locations (climb_id, latitude, longitude, source) VALUES (?, ?, ?, 'manual')",
    )
    .run('pasochoa', -0.46, -78.47)
  return db
}

const rows = (db: ReturnType<typeof sqliteD1>) =>
  db.sqlite
    .prepare('SELECT climb_id, latitude, longitude, source FROM climb_locations ORDER BY climb_id')
    .all()

describe('syncClimbLocations', () => {
  it('pins outings without a location and leaves existing pins alone', async () => {
    const db = seededDb()
    const result = await syncClimbLocations(db, [
      { climb_id: 'guagua', latitude: -0.176572, longitude: -78.599847, photo_id: 'c3acf0243ecf' },
      { climb_id: 'pasochoa', latitude: 10, longitude: 10, photo_id: 'other' },
      { climb_id: 'bierstadt', latitude: 39.58, longitude: -105.67, photo_id: 'b' },
    ])

    expect(result.inserted).toBe(2)
    expect(result.errors).toEqual([])
    expect(rows(db)).toEqual([
      { climb_id: 'bierstadt', latitude: 39.58, longitude: -105.67, source: 'exif' },
      { climb_id: 'guagua', latitude: -0.18, longitude: -78.6, source: 'exif' },
      { climb_id: 'pasochoa', latitude: -0.46, longitude: -78.47, source: 'manual' },
    ])
    expect(result.unplaced).toEqual(['2026-02-24 Ski Aspen-Snowmass'])
    expect(result.outside_map).toEqual([])
  })

  it('is a no-op on rerun', async () => {
    const db = seededDb()
    const locations = [{ climb_id: 'guagua', latitude: -0.18, longitude: -78.6, photo_id: 'p' }]
    await syncClimbLocations(db, locations)
    const again = await syncClimbLocations(db, locations)
    expect(again.inserted).toBe(0)
    expect(rows(db)).toHaveLength(2)
  })

  it('reports pins that fall outside their maps', async () => {
    const db = seededDb()
    const result = await syncClimbLocations(db, [
      // Filed under Colorado but placed in Utah: off the Colorado map, still on the overview.
      { climb_id: 'snowmass', latitude: 38.57, longitude: -109.55, photo_id: 'p' },
      // Patagonia is south of the overview map.
      { climb_id: 'guagua', latitude: -49.33, longitude: -73.04, photo_id: 'q' },
    ])
    expect(result.outside_map).toEqual([
      { climb: '2026-11-30 Hike Volcán Guagua', map: 'elsewhere' },
      { climb: '2026-02-24 Ski Aspen-Snowmass', map: 'colorado' },
    ])
  })

  it('skips the map check for hidden pins', async () => {
    const db = seededDb()
    db.sqlite
      .prepare('UPDATE climb_locations SET hidden = 1, latitude = -60 WHERE climb_id = ?')
      .run('pasochoa')
    const result = await syncClimbLocations(db, [])
    expect(result.outside_map).toEqual([])
  })
})

describe('fetchPhotoLocations', () => {
  it('reads photos-api and drops impossible coordinates', async () => {
    const fetchFn = (async (url: URL) => {
      expect(String(url)).toBe('https://photos.test/api/climb-locations')
      return Response.json({
        locations: [
          { climb_id: 'a', latitude: 1.23, longitude: 4.56, photo_id: 'x' },
          { climb_id: 'b', latitude: 123, longitude: 4.56, photo_id: 'y' },
          { climb_id: 'c', latitude: null, longitude: 4.56, photo_id: 'z' },
        ],
      })
    }) as unknown as typeof fetch
    const locations = await fetchPhotoLocations('https://photos.test', fetchFn)
    expect(locations.map(location => location.climb_id)).toEqual(['a'])
  })
})

describe('syncLocations', () => {
  it('reports a photos-api failure as a sync error without writing', async () => {
    const db = seededDb()
    const fetchFn = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
    const result = await syncLocations(db, 'https://photos.test', fetchFn)
    expect(result.errors).toEqual(['Failed to sync outing locations: photos-api returned 404'])
    expect(rows(db)).toHaveLength(1)
  })

  it('needs a photos-api origin', async () => {
    const result = await syncLocations(seededDb(), undefined)
    expect(result.errors).toEqual(['PHOTOS_API_ORIGIN is not configured'])
  })
})
