# Next Stop

The travel sibling of Savor. Save places and adventures from any link, then turn them into trips.

- `index.html` is the page you send to friends.
- `app/` is the app:
  - **Ideas:** paste a TikTok, Instagram, Facebook, YouTube or web link (optionally the caption or screenshots). Claude reads the whole post and finds every place in it; you untick the ones you don't want (places you already saved start unticked), and each one you keep becomes its own idea with the kind, location, cost, time needed, best time, booking advice and tips. One link counts as one import, however many places it holds.
  - **Browsing:** the home page shows one tile per country. A country opens its states (in the US) or regions (everywhere else), and a state or region shows its places under each city, with chips to narrow to one city. Search and the been/favorites filter work at every level, and "Newest first" lists everything by date.
  - **Photos:** each place gets a real photo of itself from Wikipedia / Wikimedia Commons (credited with the photographer and license) or from its own website, with Claude choosing the best one. "Find photos" fills in any idea without one.
  - **Trips:** a trip has days, either dated or just numbered. Drag ideas into days, add notes ("flight 9:40") and start times, and use **Sort into days** to let Claude group nearby places. You see the plan before it's applied.
  - **Packing:** a shared checklist per trip, with Claude suggestions for the destination, season and plans.
  - **On the day:** one stop at a time, with directions, a route for the whole day in Google Maps, and the screen kept awake.
- `app/shim.js` is Savor's account layer (sign in, sync, photos, sharing, Claude) pointed at the `ns_*` functions.
- `supabase/schema.sql` sets up the database (already applied). It uses the **same Supabase project as Savor**, so the same logins work, but every table is separate (`ns_*`). Nothing in Savor's `sv_*` tables is touched.
- `supabase/functions/ns-push/` sends leave-time alerts and the morning brief as phone notifications (it looks up the brief's weather again just before sending it) (deployed, no secrets needed: it makes its own signing key and keeps it in the database). `supabase/push.sql` sets up its tables and the once-a-minute job (already applied).
- `supabase/regions.sql` (applied): a place's region is always its country's first-level division from GeoNames (Lazio for Rome, Catalonia for Barcelona, a US state), never the city. A database trigger sets it on every saved place however it was added; a region typed in Edit is kept (`areaByHand`). Names that clash with a city get their word (Community of Madrid, Kyoto Prefecture, Cairo Governorate); Portugal uses its regions (Algarve, Centro…); city-states are their own region. `ns_geo_load` applies the same names on a rebuild.
- `supabase/functions/ns-claude/` is the Claude function (deployed). It uses the same `ANTHROPIC_API_KEY` secret as Savor's. Free accounts get 10 link imports a week (`ns_profiles.weekly_imports`), and `plan = 'owner'` means unlimited.

## One-time setting in the Supabase dashboard
Authentication → URL Configuration → **Redirect URLs**: add `https://lcoutras.github.io/nextstop/app/`.
Without this, Google and Apple sign-in return people to Savor instead of Next Stop. Email sign-in works either way.

## Before a public launch (parked until Next Stop goes mainstream)
Fine for a personal and family app; revisit these before opening it to the public, charging for it, or getting press.
- **Done (December 2026):** [Privacy](privacy.html) and [Terms](terms.html) pages, linked from the home page, Create account and Account. Delete my account in Account (`ns_delete_me` in `supabase/launch.sql`): books only you are in are deleted; in shared books you leave and ownership passes on. The daily Claude allowance can no longer be reset from the app. Supabase advisor fixes for Next Stop's functions.
- **Still open:** a contact address on both pages (marked in yellow); Supabase's leaked-password check (Authentication settings); a backup/retention line once the Supabase plan is settled; the other apps in the same project (`sv_`, `rb_`) weren't reviewed, and `sv_use` likely has the allowance hole fixed in `ns_use`.
- **Place photos.** Photos from Wikimedia Commons are licensed and credited. Photos taken from a place's own website or from a social post belong to whoever took them, and the trip share link shows them to anyone with the link. Options: show only Wikimedia and people's own uploads on shared links, or move to a licensed source (Google Places photos, Unsplash).
- **Reading other sites.** Google Maps shared lists and Facebook, Instagram and TikTok posts are read without those sites' official APIs, which their terms generally forbid. Move to official APIs, or to pasting captions and screenshots, at scale.
- **Map tiles.** The maps use OpenStreetMap's free tile server, which allows only light use. Heavy public traffic needs a tile provider (MapTiler, Stadia, or similar), keeping the OpenStreetMap credit.
- **Weather.** Forecasts come from Open-Meteo's free API, which is for non-commercial use (credited as CC BY 4.0 on the On the day page). A paid or commercial app needs Open-Meteo's commercial plan or another weather provider.
- **Hotel, car and flight bookings (tabled December 2026).** Two routes with Expedia Group. (1) Affiliate program (Travel Creator Program: Expedia, Hotels.com, Vrbo): links only, up to about 4% on hotels and cars, almost nothing on flights, 7-day cookie, paid after the trip. Fits as one "Find a place to stay" link in a day's "Where are you staying tonight?" slot. Needs an affiliate-link line in Privacy and Terms. (2) Rapid API: booking inside the app (lodging, cars, flights, packages), partners only, approval by traffic and volume, margin by marking up net rates or commission on sell rates, plus support and cancellation duties. Start with (1); apply for (2), hotels first, once there are real users.
- **Trademarks and partners.** Keep naming Google Maps, Viator and others only to say what works with what: no logos, nothing that suggests they endorse Next Stop. Check that the Viator use matches its partner terms. Check that no one owns "Next Stop" as a trademark for travel apps.
- **A lawyer's check.** A short review of the terms of service, trademarks and patents. The features themselves (booking import, cost splitting, offline, route reorder, journal, map export) are common across travel apps, and none of their code, wording or design was copied.
