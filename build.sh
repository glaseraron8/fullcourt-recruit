#!/bin/sh
# Build for static hosting (Cloudflare Pages or Vercel): fill in the public settings and copy assets into dist/.
set -e
: "${SUPABASE_URL:?set SUPABASE_URL}" "${SUPABASE_ANON_KEY:?set SUPABASE_ANON_KEY}"
SCORECARD_API_KEY="${SCORECARD_API_KEY:-DEMO_KEY}"
rm -rf dist && mkdir -p dist
sed -e "s|YOUR_SUPABASE_URL|$SUPABASE_URL|" -e "s|YOUR_SUPABASE_ANON_KEY|$SUPABASE_ANON_KEY|" -e "s|YOUR_SCORECARD_KEY|$SCORECARD_API_KEY|" index.html > dist/index.html
cp -r fonts vendor dist/
cp _headers dist/_headers
