# Rera Coordinator Attendance App: notes for Claude Code

The live app at https://attendance.reracorp.com records field coordinators' check-ins and check-outs (GPS, selfie and site photo) at client sites. Project managers (PMs) and super admins manage it from the admin pages.

## Stack
- Next.js 14.2 (App Router) in **plain JavaScript**. It is a PWA, and coordinators install it on their home screen.
- Supabase project `vcmjdfnbobhfjocowliq` on the free plan: Postgres with RLS, Auth, Storage (photos), Edge Functions (Deno), pg_cron and pg_net.
- Vercel (Hobby) project `rera-coordinator-app`. A push to `main` deploys to production, and each PR gets a preview build.
- Errors go to Sentry, org `rera-corp`, project `rera-attendance`, via `lib/monitoring.js` (`@sentry/browser`).

## Roles
| `profiles.role` | Shown as | Can do |
|---|---|---|
| `coordinator` | Coordinator | Check in and out at assigned sites, from `app/checkin` |
| `hr_admin` | Admin, i.e. a **project manager (PM)** | Manage only their own coordinators (`profiles.admin_id = PM`) |
| `super_admin` | Super admin | Everything. There can be several. |

Key SQL helpers: `is_super_admin()`, `is_hr_admin()` (true for admins and super admins), `can_manage(coordinator_id)` and `is_site_pm(pm_names)`.

## Sites (v1.9.0, the shared-sites model)
- `locations` holds the sites, about 1,120 of them. **Every admin can see every site.** A coordinator sees only the sites they're assigned to or have history at.
- Each site has:
  - `site_code`: `PREFIX-###`, e.g. SMCO-014. Codes are permanent and never reused. The prefixes are listed in `lib/sites.js` → `CHAINS`. If an insert sends just `"SMCO-"`, the DB trigger `locations_guard` fills in the next number.
  - `chain`, `city`, `province`.
  - `pm_names text[]`: PM labels. These are matched **by full name** to `hr_admin` accounts, so a PM account created later with the same name picks up its sites automatically.
  - Review fields: `needs_review`, `review_reason`, `suggested_lat`/`suggested_lng`/`suggested_label`, `pin_note`, and `reviewed_by`/`reviewed_at`. The trigger sets the last two when the flag is cleared.
- Edit rights: super admins, the site's creator, or a PM named in `pm_names`. Only super admins can change `site_code`, `pm_names` or `created_by`; the trigger enforces this.
- Archive or delete is blocked for non-super admins when another PM's coordinators are assigned to the site.
- `location_assignments` links a coordinator to a site, with an optional `expected_time` and `store_label`. The store label is for a store inside a mall, and it shows at check-in.
- Supabase returns at most 1,000 rows per request, so use `fetchAll()` from `lib/sites.js` for big lists.

## Other rules already in place
- Check-in photos are compressed on the device: selfie max 560 px, site photo max 720 px, JPEG quality 0.55.
- The `purge-old-photos` edge function, run by cron, deletes photos older than **60 days**. The attendance rows are kept.
- `verify_attendance` (a DB trigger) checks distance and site status, and that the photo files exist in storage. A check-out needs a check-in at the same site in the 24 hours before the check-out's own `captured_at`, not before the sync time, so check-outs saved offline still sync the next day (v1.9.1). Records older than 7 days are refused.
- `lib/offlineQueue.js` queues check-ins while offline. Postgres errors P0001, 23503 and 23514 are permanent and go to a rejected list. A 23505 duplicate counts as success.
- Edge functions:
  - `create-admin`: a super admin creates admin accounts.
  - `manage-coordinator`: create, reset password and delete coordinators.
  - `purge-old-photos`.
- The radius must be between 10 and 5,000 m (a DB constraint).

## Release workflow
1. Branch off `main`. Bump the version in **both** `package.json` and `lib/version.js`. The version shows in the admin header and on the sign-in page.
2. Schema changes go in `supabase/migrations/YYYYMMDDHHMMSS_name.sql`. Apply each one to the Supabase project as well, because they aren't applied automatically.
3. Open a PR, wait for the Vercel preview check, squash-merge, then confirm the production deploy.
4. Commit edge-function source under `supabase/functions/` and deploy it separately.

## Local dev
`npm install && npm run dev`. This needs `.env.local` with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Get them from Supabase → Project Settings → API, and never commit them.

## Open items (as of v1.9.1, Dec 2026)
- **PM accounts:** done. Joel Casimiro, Lalaine Ymasa, Jessica Maniclang, Lauren Avenido and Rose Maninang have admin accounts.
- **744 sites still flagged for review:** the PMs clear them from the Sites page.
- **Leftover tables:** temporary tables from the one-off map matching and import can be dropped: `geo_staging`, `geo_result`, `osm_places`, `osm_tiles`, `imp`, plus the functions `geo_match()`, `geo_match3()`, `osm_tile_claim()` and `geo_claim(int)`. The `geo-lookup` edge function is already a stub that returns 410; it can be deleted from the dashboard.
- **JCI Manila Clubhouse** has no site code yet.
- **Ideas offered but not built:**
  - an "update available, tap to refresh" banner for installed copies of the app;
  - 2FA for admins;
  - security headers;
  - a Next.js patch upgrade;
  - a timesheet export;
  - a super-admin tool to merge duplicate sites.
