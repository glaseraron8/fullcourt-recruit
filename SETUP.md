# FullCourt Recruit: real sign-in with Supabase

1. Create a free project at supabase.com.
2. SQL Editor > New query > paste schema.sql > Run. This adds one new table with row-level security, so each user can only read and write their own data. It also grants the signed-in role access to the table; without that grant, profiles never save or sync across devices.
3. Project Settings > API: copy the Project URL and the anon public key. Open index.html and replace YOUR_SUPABASE_URL and YOUR_SUPABASE_ANON_KEY near the top of the script. (The anon key is meant to be public; never put the service_role key in this file.)
4. Host index.html on any HTTPS static host (Netlify Drop, Vercel, GitHub Pages, Cloudflare Pages). Note the final site URL.
5. Supabase > Authentication > URL Configuration: set Site URL to your site URL and add it under Redirect URLs. Password-reset and confirmation links need this.
6. Authentication > Providers > Email: leave Email enabled. Keep "Confirm email" on if you want verified addresses.
7. Optional: Authentication > SMTP Settings. Supabase's built-in email sender is rate-limited, so add your own SMTP provider before real users sign up.

To move your current data: in the existing version go to My Profile > Backup > Show my data, copy it, then in this version sign in and use Backup > Import pasted data.

## Verified coach lookup (all schools)
The page can't browse the web itself, so this runs as a Supabase Edge Function:
1. Install the Supabase CLI and run `supabase login` then `supabase link --project-ref YOUR_REF`.
2. `supabase secrets set ANTHROPIC_API_KEY=sk-ant-...` (an Anthropic API key with web search enabled). Optional: `ANTHROPIC_MODEL=...`.
3. `supabase functions deploy coach-lookup` (code is in supabase/functions/coach-lookup/index.ts).
4. In the app, choosing a school now checks its official coaching staff. A name only appears in the coach dropdown if the cited official page was fetched and really contains that name. Anything unverifiable is left out, and the app tells you it couldn't verify. Results are cached for 14 days; use Re-check coaches to refresh.
This costs a small amount of Anthropic API usage per school looked up. I could not test this function against live services, so run one school (try a Division I and a Division III school) and check the names against the staff page.

## College Scorecard key (school academic data)
School pages load SAT, acceptance rate, graduation rate and cost live from the U.S. Dept. of Education College Scorecard API.
1. Get a free key at https://api.data.gov/signup (email only).
2. In Vercel, add an environment variable `SCORECARD_API_KEY` with that key (Production), then redeploy.
Without a key the site uses the shared `DEMO_KEY`, which is rate limited (about 30 requests per hour per visitor).

## AI drafting (optional)
"What Should I Say?" can write drafts with Claude instead of the built-in templates. In Vercel > Project > Settings > Environment Variables add `ANTHROPIC_API_KEY` (from console.anthropic.com, keep it secret), then redeploy. The `/api/draft` function only answers signed-in users. Without the key the app falls back to the templates.
