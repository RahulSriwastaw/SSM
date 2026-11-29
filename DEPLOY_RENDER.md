# Deploy on Render (free)

A free Render web service runs the website, the publishing worker and the storage clean-up. Its disk is temporary, so the app keeps its data in **Supabase** and its videos in the **shared B2/R2 bucket** (`SOCIAL_STORAGE_*`). No card is needed for Render's free plan.

Free-plan limits to know: the service sleeps after 15 minutes without requests (scheduled posts wait until it wakes — step 7 keeps it awake); 750 free instance hours a month (enough for one service running all month); a monthly outbound-bandwidth allowance (videos sent to YouTube, Facebook, Telegram, LinkedIn count; Instagram fetches from the bucket and does not); about 512 MB memory; no self-hosted Telegram Bot API server (Telegram videos stay limited to 50 MB).

## 1. Create the Supabase tables (once)

Supabase dashboard → your project → **SQL Editor** → New query → paste the whole of `supabase_social_schema.sql` → **Run**. It is safe to run again later (after updates).

## 2. Copy your local data to Supabase

On this computer, with `.env` complete (it already has `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SOCIAL_TOKEN_KEY` and `SOCIAL_STORAGE_*`):

```
npx tsx scripts/migrate-social-to-supabase.ts           # dry run: shows what will be copied
npx tsx scripts/migrate-social-to-supabase.ts --apply   # copies accounts, posts, history; uploads local-only videos to the bucket
```

Queued posts are copied as cancelled so nothing is posted twice; schedule them again on the hosted site. After this, stop using the local copy for publishing (or set `SOCIAL_WORKER_ENABLED=false` locally).

## 3. Push the code to GitHub

Commit and push this branch to `github.com/RahulSriwastaw/text_extract` (`.env` and `.social-data/` are ignored and are never uploaded).

## 4. Create the service

render.com → sign up with GitHub → **New → Blueprint** → choose the repository → Render reads `render.yaml` and creates the service (no secrets are asked here). Then open the service → **Environment** → **Add from .env** and paste the variables from your local `.env`: `SOCIAL_TOKEN_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_FIREBASE_*` (7), `ANTHROPIC_API_KEY`, `GEMINI_API_KEY(S)`, `ADMIN_EMAILS`, `ADMIN_PASSWORD`, `SOCIAL_STORAGE_PROVIDER|ENDPOINT|BUCKET|KEY_ID|SECRET`, `SOCIAL_STORAGE_CORS_ORIGINS`, `SOCIAL_YOUTUBE_CLIENT_ID|CLIENT_SECRET|REDIRECT_URI`. Save, then **Manual Deploy → Deploy latest commit** (the `VITE_*` values are baked in at build time).

- `SOCIAL_TOKEN_KEY` **must be exactly the same** as locally — connected accounts are encrypted with it.
- `SOCIAL_STORAGE_CORS_ORIGINS`, `SOCIAL_YOUTUBE_REDIRECT_URI`: fill after step 5 (first deploy gives the address), then **Manual Deploy → Deploy latest**.

## 5. Point the sign-ins to the new address

With your address, e.g. `https://textextract.onrender.com`:

- Firebase console → Authentication → Settings → **Authorized domains** → add `textextract.onrender.com`.
- Render env: `SOCIAL_STORAGE_CORS_ORIGINS=https://textextract.onrender.com,http://localhost:3001` (the server sets the bucket's upload rule on start).
- Google Cloud → OAuth client → Authorized redirect URIs → add `https://textextract.onrender.com/api/social/accounts/youtube/callback`; set the same in `SOCIAL_YOUTUBE_REDIRECT_URI`.
- Meta (if you use Meta app sign-in) → Valid OAuth redirect URIs → `https://textextract.onrender.com/api/social/accounts/meta/callback`. Page-token connections need nothing.
- LinkedIn (if used) → redirect `https://textextract.onrender.com/api/social/accounts/linkedin/callback` and the `SOCIAL_LINKEDIN_*` variables.

## 6. Check

Open `https://<address>/healthz` (should show `ok: true`), sign in, open Social Manager → Accounts: your accounts and **Video storage: Shared storage, set up by the server** should appear. The Render log shows `[social] Shared b2 storage … ready · direct browser upload on …`.

## 7. Keep it awake (free)

uptimerobot.com (free) → New monitor → HTTP(s) → URL `https://<address>/healthz` → every 5 minutes. This keeps the worker running so scheduled posts go out on time.
