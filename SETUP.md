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
"What Should I Say?" can write drafts with Claude instead of the built-in templates. The writer is `functions/api/draft.js` and runs on Cloudflare Pages for both site addresses. In Cloudflare > Workers & Pages > the Pages project > Settings > Variables and Secrets add a secret named `ANTHROPIC_API_KEY` (from platform.claude.com, keep it private) for Production, then redeploy. Without it, the site uses the templates. Optional: `DRAFT_MODEL`. `api/draft.js` is the older Vercel copy and is not used.

## Before you publish: email confirmation and password reset
Supabase's built-in email sender allows only about 3 emails per hour, so confirmation and password-reset emails will fail once a few people register. Use your own email sender (SMTP) first.

1. Create a free account at resend.com, add and verify a sending domain (or use their test sender for a small trial), and create an SMTP/API key.
2. Supabase dashboard > Authentication > Emails > SMTP Settings > turn on Custom SMTP. Host `smtp.resend.com`, port `465`, username `resend`, password = your Resend API key, sender = an address on your verified domain.
3. Authentication > URL Configuration: set Site URL to `https://fullcourt-recruit.vercel.app` and add the same address under Redirect URLs.
4. Authentication > Providers > Email: turn ON "Confirm email".
5. Test: sign up with a real inbox, click the link, sign in. Then use "Forgot password?" and set a new password.
The app already handles the "check your email" message, resending the confirmation, and the reset-link flow.

## Contact email
Set `CONTACT` near the top of the "Legal" block in `index.html` (search for `const LEGAL_DATE`) so the Privacy Policy and Terms show your contact address.

## Paid subscription (Stripe)
The $18.99-every-30-days plan runs on Supabase Edge Functions, so it works on any host.
1. Run `supabase/subscriptions.sql` in the Supabase SQL editor.
2. Deploy the three functions in `supabase/functions/` (`stripe-checkout`, `stripe-portal`, `stripe-webhook`). Each is one self-contained file. Turn **Verify JWT off for `stripe-webhook` only**.
3. In Supabase, Edge Functions > Secrets, add `STRIPE_SECRET_KEY` (a Stripe secret or restricted key), `STRIPE_PRICE_ID` and `SITE_URL` (the site's address, no trailing slash).
4. In Stripe, add a webhook endpoint pointing to `<supabase url>/functions/v1/stripe-webhook` for `checkout.session.completed`, `customer.subscription.*` and `invoice.paid` / `invoice.payment_failed`. No signing secret is needed: the function only reads the event id and re-fetches the event from Stripe.
5. In `index.html`, set `PAY_ON=true`. Until then nobody is asked to pay.
To give an account free access, insert a `subscriptions` row for that user with `status` = `comped`.
Test mode uses Stripe's test keys; switch to live keys and a live price only when ready to take real payments.

## Live profile links
Run `supabase/live-link.sql` in Supabase (SQL Editor > New query > paste > Run). It adds two tables and one function. If you ran an earlier version, run it again after it changes: it adds what is missing and keeps saved links and data. Run it before you publish a new `index.html` that needs it.

## Search engines and analytics

- `robots.txt` and `sitemap.xml` tell search engines to read the site. `indexnow-*.txt` proves ownership when notifying Bing and other IndexNow search engines.
- Google Analytics uses the measurement ID set as `GA_ID` in `build.sh` (empty turns it off). It runs only for visitors who allow it, and never on live profile links.
- Logo files are in `img/`.

## Daily limits
Run `supabase/limits.sql` once in Supabase (SQL Editor > New query). It caps AI drafts at 20 a day per account and 150 a day for the whole site, limits how much one account can store, and caps live links at 300 per athlete. The AI writer refuses to run until this is in place. Keep auto-reload off in the Claude Console so prepaid credit is the most it can ever spend.

## Limits, backups, error log and uptime

- **Database:** run `supabase/hardening.sql` in the Supabase SQL Editor (after `limits.sql` and `live-link.sql`). It adds rate limits, an error log, daily copies of each athlete's saved work, account deletion and faster lookups. Safe to run again.
- **Payments:** `supabase/functions/stripe-checkout`, `stripe-portal` and `stripe-webhook` replace the versions in Edge Functions. Keep "Verify JWT" off for `stripe-webhook` only. The secrets stay the same.
- **Error log:** Supabase > Table Editor > `error_log`. No names, emails or accounts are stored. Kept 30 days.
- **Uptime:** `.github/workflows/uptime.yml` checks the site, sign-in, database and payments every 15 minutes. GitHub emails you when a check fails. GitHub turns scheduled checks off after 60 days without a change to the repository, and emails you first.
- **Backups:** the free Supabase plan has no full backups. Athletes can restore their own last 7 days from My Profile > Account. For a full copy of everything, use a paid plan or export the tables.
- **Spending:** AI drafts stop at 20 per person and 150 for the whole site per day (`limits.sql`). Also set a monthly limit in the Anthropic console.
- **Policy pages:** `pages/` holds /privacy, /terms, /cookies, /refunds, /help, /contact, the 404 page and icons.
