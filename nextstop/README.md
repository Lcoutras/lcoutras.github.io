# Next Stop

The travel sibling of Savor. Save places and adventures from any link, then turn them into trips.

- `index.html` is the page you send to friends.
- `app/` is the app:
  - **Ideas:** paste a TikTok, Instagram, YouTube or web link (optionally the caption or screenshots). Claude reads the whole post and finds every place in it, grouped by country and then region. You untick the ones you don't want (places you already saved start unticked), and each one you keep becomes its own idea with the kind, location, cost, time needed, best time, booking advice, tips and a photo. One link counts as one import, however many places it holds. The Ideas board is grouped the same way (country, then region), with filters for kind, been/not been and favorites.
  - **Trips:** a trip has days, either dated or just numbered. Drag ideas into days, add notes ("flight 9:40") and start times, and use **Sort into days** to let Claude group nearby places. You see the plan before it's applied.
  - **Packing:** a shared checklist per trip, with Claude suggestions for the destination, season and plans.
  - **On the day:** one stop at a time, with directions, a route for the whole day in Google Maps, and the screen kept awake.
- `app/shim.js` is Savor's account layer (sign in, sync, photos, sharing, Claude) pointed at the `ns_*` functions.
- `supabase/schema.sql` sets up the database (already applied). It uses the **same Supabase project as Savor**, so the same logins work, but every table is separate (`ns_*`). Nothing in Savor's `sv_*` tables is touched.
- `supabase/functions/ns-claude/` is the Claude function (deployed). It uses the same `ANTHROPIC_API_KEY` secret as Savor's. Free accounts get 10 link imports a week (`ns_profiles.weekly_imports`), and `plan = 'owner'` means unlimited.

## One-time setting in the Supabase dashboard
Authentication → URL Configuration → **Redirect URLs**: add `https://lcoutras.github.io/nextstop/app/`.
Without this, Google and Apple sign-in return people to Savor instead of Next Stop. Email sign-in works either way.
