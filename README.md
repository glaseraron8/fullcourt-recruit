# FullCourt Recruit

Basketball recruiting platform for high school men's basketball players: profile, NCAA college database, 23-stage recruiting pipeline, communication log, and an AI "What Should I Say?" message drafter.

- `index.html` is the whole app. `vercel.json` injects `SUPABASE_URL` and `SUPABASE_ANON_KEY` at build time.
- `schema.sql` creates the Supabase tables with row-level security.
- `supabase/functions/coach-lookup` is the optional verified coach lookup.
- `SETUP.md` and `DEPLOY.md` have the setup steps.
- `standalone-demo.html` is the device-only demo build (no backend needed).
