#!/bin/sh
# Build for static hosting (Cloudflare Pages or Vercel): fill in the public settings and copy assets into dist/.
set -e
# The Supabase URL and anon key are PUBLIC values (they are visible in the page source of every visitor).
# They can be overridden with environment variables. Never put the service_role key here.
SUPABASE_URL="${SUPABASE_URL:-https://olkhsydzyxcmdmdvmpal.supabase.co}"
SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9sa2hzeWR6eXhjbWRtZHZtcGFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc4MTI5ODksImV4cCI6MjExMzM4ODk4OX0.8YvF_CEe7KvkR3uo-bWn_puijn_OUQutsXbOCbWSAVc}"
SCORECARD_API_KEY="${SCORECARD_API_KEY:-DEMO_KEY}"
# Google Analytics measurement ID (G-...). Public. Analytics stays off while this is empty.
GA_ID="${GA_ID:-G-4W0DZD8R1Y}"
rm -rf dist && mkdir -p dist
sed -e "s|YOUR_SUPABASE_URL|$SUPABASE_URL|" -e "s|YOUR_SUPABASE_ANON_KEY|$SUPABASE_ANON_KEY|" -e "s|YOUR_SCORECARD_KEY|$SCORECARD_API_KEY|" -e "s|YOUR_GA_ID|$GA_ID|" index.html > dist/index.html
cp -r fonts vendor img dist/
cp pages/* dist/
cp robots.txt sitemap.xml dist/
cp indexnow-*.txt dist/
cp _headers dist/_headers
