# Deploy FullCourt Recruit: GitHub + Vercel

Do SETUP.md steps 1-2 first (Supabase project + schema.sql), then:

## 1. Put the project on GitHub
1. github.com > New repository > name it `fullcourt-recruit` (private is fine) > Create.
2. On the empty repo page click "uploading an existing file". Drag in everything from this folder: index.html, vercel.json, .gitignore, schema.sql, SETUP.md, DEPLOY.md and the supabase folder. Commit.

## 2. Deploy on Vercel
1. vercel.com/new > Import the `fullcourt-recruit` repo (Vercel will ask to connect GitHub the first time).
2. Framework Preset: Other. Leave build and output settings alone; vercel.json sets them.
3. Environment Variables, add:
   - SUPABASE_URL = your Supabase Project URL
   - SUPABASE_ANON_KEY = your Supabase anon public key (never the service_role key)
4. Deploy. Every later push to GitHub redeploys automatically.

## 3. Tell Supabase your live address
Supabase > Authentication > URL Configuration: set Site URL to your Vercel address (https://....vercel.app) and add it under Redirect URLs. Sign-up confirmation and password-reset emails depend on this.

## 4. Coach lookup (optional but recommended)
Follow "Verified coach lookup" in SETUP.md (Supabase CLI, ANTHROPIC_API_KEY secret, deploy the function).

## 5. Test
Create two accounts in two browsers, edit each profile, and confirm neither sees the other's data.
