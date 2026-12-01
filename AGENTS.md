# climb-log - Agent Guidelines

This repository deploys `kylies.photos`, including climbs, long-form content, gear, peaks, and the photo-gallery consumer.

## Structure

| Task | Location |
|---|---|
| Astro pages and API routes | `src/pages/` |
| Published Markdown content | `src/content/` |
| React components | `src/components/` |
| Notion synchronization | `src/pages/api/cron.ts` (endpoint), `src/lib/notion-sync.ts` (mapping and writes) |
| Photo fallbacks | `src/lib/photo-fallbacks.ts` |
| D1 migrations | `migrations/` |
| Generated seed inputs and outputs | `data/`, `db/` |
| Worker bindings and routes | `wrangler.jsonc` |

`photos-api` is the canonical photo service. The embedded legacy photo service and the `R2_IMAGES` binding are retired: `/img/{id}` proxies only to `photos-api`, and `/images/photos/{id}/…` redirects to it. The local `photos` table and `climb-log-images` bucket are unread and await a separate, confirmed deletion (tracked in `docs/specs/photos-api-consumer.md`). Never read from or write to them.

## Photo References

- Preserve relative `/img/{id}` URLs. Published Markdown, climb previews, homepage heroes, OG generation, fallbacks, and the 404 page use them.
- Legacy identifiers include Notion UUIDs, canonical photo IDs, and eight-character `short_id` values. A published `short_id` is `sha256(dashed-notion-page-id).slice(0,8)`; note `climb-log` `photos.id` is the *dashed* Notion id while `photos-api` `photos.id` is the undashed 12-char id and its `notion_id` is dashed. The canonical service resolves these via `photo_aliases`. Do not rewrite or remove identifiers without a complete reference audit.
- Two `short_id` values are hard-coded and must keep resolving: `991d0662` (`src/pages/404.astro` hero) and `9943163a` (`src/pages/api/og/[...slug].ts` OG default).
- Treat `exclude` as hidden from the gallery, not unused. Excluded photos can still be embedded in published posts.
- Prefer canonical `photos-api` IDs for new content. Keep the local `/img/:id` route as a compatibility redirect while legacy URLs exist.
- Do not add new direct reads from the local `photos` table. New photo features consume the canonical API.
- Do not copy canonical originals or transforms into `climb-log-images`.
- Canonical rows can come from Notion, desktop imports, or blog assets. Never assume `notion_id` is present or that the legacy Notion Photo Directory is the source of an imported row.
- Use the date-ordered compatibility list for recent-photo surfaces and the `portfolio` collection endpoint for curated galleries. Collection order is not capture-date order.
- /about rotates through photos-api's `about` collection (`src/lib/about-photos.ts`), falling back to `kylie`-tagged photos in the compatibility list. About is a photos-api feature: Link-only photos can be featured there, so a photo can rotate on /about without appearing elsewhere. The nightly cron asks photos-api to add newly tagged photos through the `PhotoCollections` RPC (`PHOTO_COLLECTIONS` binding); like the gear step, it is skipped under `astro dev`.
- Blog images become figures at build time (`src/lib/blog-figures.ts`). The caption is the photo's photos-api caption, else the Markdown text, never the photo title. Captions are fixed at build, so admin caption edits reach posts on the next deploy; `npm run build` uses `--force` so the content cache never serves stale captions.
- The home page always features the newest outing. Without its own preview it borrows the newest photo taken on or before its date (`latestFeature` in `src/lib/journal-data.ts`).

## Photo Pages And Slugs

- `/photos/{slug}` pages and `/photos/{slug}.{jpg,webp}` images use title-only slugs stored in climb-log's `photo_slugs` table (`src/lib/photo-slugs.ts`). This table owns only the URL space; photo metadata stays in photos-api.
- A slug, once issued, always points at the same photo. Never delete rows or reassign a slug: when a title changes the photo gets a new current slug and old slugs 301 to it.
- Only photos public on kylies.photos (`visibility = 'public'`, `site` of `climb-log` or `both`) get pages. Canonical IDs and legacy aliases at `/photos/{id}` 301 to the slug.
- The nightly cron issues slugs for the whole `portfolio` collection, oldest photo first, so the earliest photo with a shared title keeps the plain slug. Pages and `/api/photo-slugs` also issue a slug on demand for photos the sync has not reached.
- Production deploys do not apply migrations. Apply a new migration to `climb-log-db` before merging code that needs it.

## Generated And Synced Data

- Do not hand-edit generated seed output. Change its source or generator and regenerate it.
- The Notion cron owns climb, gear, and peak synchronization. Photo metadata and originals are owned by photos-api; do not add photo writes back to the climb-log cron.
- The sync mirrors Notion: it upserts by dashed Notion page ID, using the property names in `scripts/export-data.mjs`, and deletes rows that are gone from Notion. A missing Notion property, an invalid row, or more than 10% of rows disappearing fails the run (HTTP 500, `sync_log.status = 'partial'`) and skips deletes; fix the source rather than loosening the guard.
- An existing `climbs.preview_img_url` that starts with `/img/` is never overwritten by the sync. Change climb previews through photos-api climb assignments, not Notion `related_img`.
- Deploys do not sync data. After changing sync code or secrets, trigger it with `POST /api/cron`, `Authorization: Bearer $CRON_SECRET`, and an `Origin` header matching the host (Astro rejects cross-origin POSTs). Both Workers need `NOTION_TOKEN`, `NOTION_{CLIMBS,PEAKS,GEAR}_DB_ID`, and `CRON_SECRET` set as secrets.
- `@notionhq/client` v2 defaults to `node-fetch`, which fails on Workers; always pass `fetch` to the client.
- Gear images come from the Notion gear `img` file. After the gear table syncs, the cron passes each published page's current file URL to photos-api's `GearAssets` RPC (`GEAR_ASSETS` binding, `src/lib/gear-images.ts`), which normalizes changed images and returns a version stored in `gear.img_version`. `mapGear` never writes `img_version`. The legacy `gear.img` column and `public/gear/` PNGs are retired: nothing reads or writes them, and gear images must not be committed to the repo. The step is skipped under `astro dev` because the remote binding would write to production photos-api. A preview Worker's sync does write there, on purpose, and is idempotent. See `docs/specs/gear.md`.
- `gear.event_ids` and `climbs.calendar_event_ids` are Primary Calendars page ids used only to join gear to climbs. Never select them into a page or API response.
- Preview image values can be external URLs, canonical API URLs, or generated `/img/{id}` fallbacks. Audit all forms before changing resolution behavior.

## Place Maps

- `/places` and `/places/{slug}` draw static maps from `public/maps/` (rebuild with `npm run maps [slug...]`) and pins from `climb_locations`, one approximate position per outing kept outside the Notion-synced `climbs` table. Coordinates are rounded to 2 decimals; never store or publish finer.
- The nightly cron pins new outings automatically (`src/lib/climb-locations.ts`): for each outing without a row it reads photos-api's `GET /api/climb-locations` (the highest geotagged photo linked to the outing, already rounded) and inserts it with `source = 'exif'`, `ON CONFLICT DO NOTHING`. It never edits existing rows, so hand corrections and `hidden` rows stand. Linking a photo to an outing in photos-api admin is all a new pin needs.
- The `climb_locations` step result lists `unplaced` outings (no geotagged linked photo) and `outside_map` pins (off their place's map or the `/places` overview, which uses the `elsewhere` frame). Neither fails the sync. An `outside_map` entry means the frame in `scripts/build-place-maps.mjs` needs widening, then `npm run maps <slug>` and a commit.
- For outings with no geotagged linked photo, locate them by hand with the `photo-locations` skill (Apple Photos, by date):
  1. `curl -s https://kylies.photos/api/climbs/options > outings.json`
  2. `python3 <skill>/scripts/locate.py outings.json > located.json` (needs `osxphotos` and Full Disk Access)
  3. `node scripts/outing-locations-sql.mjs outings.json located.json > locations.sql`. It skips points that land outside the outing's state and prints them. Coastal outings often read as "ocean"; check them, then pass `--include id,id`.
  4. Apply `locations.sql` to `climb-log-db`. The insert is `ON CONFLICT DO NOTHING`, so hand-corrected rows survive reruns.
- Outings with no geotagged photos that day (or a wrong-state match) need a manual or geocoded row with `source = 'manual'` or `'geocode'`.

## Deployment

- Production is a Cloudflare Worker with static assets and the `kylies.photos` custom domain.
- `main` is the production branch. Use the preview environment for production-like validation before deploying production.
- Inspect D1 and R2 bindings before running remote migrations or deployment commands.
- Never remove the local photo table, R2 binding, or compatibility routes in the same change that first switches consumers to the canonical service.
- Before diagnosing a preview deploy failure, verify authentication in the active profile. Profile-scoped XDG paths can hide Wrangler credentials. Use the authenticated profile or Cloudflare MCP rather than changing project auth.
- If a local build cannot resolve a `remote: true` service binding, use a temporary build-only override and restore the real config before deployment. Never commit the override.

## Authentication And Secrets

- `/admin/*` and `/api/admin/*` accept Cloudflare Access assertions or the configured cron bearer secret.
- Keep Notion and Cloudflare credentials in ignored local environment files. Never print or commit them.
- Do not weaken middleware while moving photo administration to `photos-api`.

## Commands

```bash
npm run build
npm run dev
npm run deploy:preview
```

Run production deployment only when explicitly requested.

## Verification

- Derive the image-reference inventory from source and generated data; do not rely on a hard-coded count.
- Verify every literal and generated `/img/{id}` against the canonical resolver before retiring local storage.
- Exercise the gallery, homepage hero, climb previews, blog body images, OG generation, 404 page, and admin flows after photo-routing changes.
- Validate deployed previews at desktop and mobile widths using real interactions, not only screenshots or a successful build. Exercise navigation, menus, gallery density, lightboxes, and transition states.
- Use a browser-capable design reviewer for visual changes. Avoid `transition: all`, all-tile FLIP animation, and View Transitions over large photo grids; animate bounded visible elements and targeted properties.
- Keep temporary screenshots, HTML captures, and review artifacts under `docs/review/` untracked. Check `git status` before committing.
- Keep compatibility and deletion as separate changes so rollback does not require restoring deleted objects.

## Anti-patterns

- Never treat the repository name `climb-log` as a storage-domain boundary.
- Never restore bidirectional photo synchronization.
- Never use title and date as the only permanent mapping between photo records.
- Never delete a local photo object merely because it is excluded from gallery queries.
