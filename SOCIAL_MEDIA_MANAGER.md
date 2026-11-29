# Social Media Manager / AI Command Center

Open `/social-manager` after signing in. The first tab is **AI Command Center**: attach an MP4 and transcript/source files, send Hindi/English text or a supported-browser voice command, and AI prepares the current post, selected channels and schedule. Follow-up commands use the current draft and recent conversation. Review & run plan opens the publishing review; a confirmed plan is placed in the queue. AI never receives bot tokens. Files may be attached without selecting accounts; a real channel is required before publishing.

## Local testing (current configuration)

Use Node.js 24 (minimum 22.16). Run `npm run setup:social` once, then `npm run dev`. The setup command preserves an existing encryption key, generates one if missing, and configures `SOCIAL_STORAGE_DRIVER=local` and `SOCIAL_WORKER_ENABLED=true` in the ignored `.env` file. No Supabase social migration or DATABASE_URL is required for local testing. Existing Supabase login/history/other app services are unchanged.

Social metadata is persisted in `.social-data/social.sqlite`; uploaded videos are private files under `.social-data/media`. These files are ignored by Git and explicitly denied by the Vite development server. Back up this directory together with SOCIAL_TOKEN_KEY; losing the key requires reconnecting accounts. The 30-second background worker starts with the local server. The UI shows scheduler online only after a heartbeat in the last three minutes. Keep the server running for scheduled posts.

Telegram channels connect using a bot token and @username or numeric -100... ID. Make the bot a channel administrator with Post Messages permission. Connection verifies permissions without sending a post. Tokens use AES-256-GCM authenticated with the owner ID. The connection form is accessible even if setup is incomplete and explains what is missing.

YouTube channels connect through Google OAuth: `GET /api/social/accounts/youtube/start` returns a short-lived, HMAC-signed state and redirects the browser to Google's consent screen (offline access, `youtube.upload` + `youtube.readonly` scopes); Google redirects back to `GET /api/social/accounts/youtube/callback`, which has no session of its own and trusts only that signed state to recover the owner. The channel on the authorizing Google account is read via `channels.list?mine=true`; only its refresh token is stored (AES-256-GCM, owner-bound), never an access token. Set `SOCIAL_YOUTUBE_CLIENT_ID`, `SOCIAL_YOUTUBE_CLIENT_SECRET` and `SOCIAL_YOUTUBE_REDIRECT_URI` (the callback URL above, reachable from the browser) in `.env`, and add that redirect URI to the OAuth client in Google Cloud Console. Until these are set, the YouTube connection action explains which server settings are missing. Publishing uses the YouTube Data API's resumable upload: the draft's internal title becomes the video title (max 100 characters) and the caption becomes the description (public visibility); a video is required, YouTube cannot publish text-only posts. The access token is refreshed from the stored refresh token on every publish rather than cached, keeping the stored credential to one encrypted value per account.

## Files, AI and delivery

- Attach one MP4 up to 2 GB and one or more TXT/SRT/VTT/MD source files (240 KB each, 60,000 combined characters). Files can be dragged into the command box. Video uploads occur when sending the command or saving a draft. The library supports multiple sequential uploads and virtual folders with default channels.
- Source text stays with a draft. Only the caption/video are published. Automatic transcription, subtitle generation, video editing and image/PDF/DOCX interpretation are not implemented.
- AI can prepare drafts, suggest a schedule, answer from recent queue data or open Telegram, Google or Meta account connection. Clarification questions block plan execution. Unknown account IDs and unsupported actions are filtered out. Voice uses the browser speech recognition service if supported; typed commands always work.
- Local videos are sent to Telegram as multipart file uploads; a localhost URL is never passed to Telegram. Previews and browser uploads use short-lived signed links.
- SQLite transactions atomically submit all destinations and claim queue items. Repeated submissions are idempotent. Cancellation only affects queued items. A processing delivery can finish after disconnection.
- Successful delivery stores a receipt and post URL. Explicit rejections allow manual retry. Timeouts, malformed receipts, gateway failures and lost receipts become uncertain. Stale processing claims become uncertain after five minutes and are never automatically re-sent. Check the channel before creating a replacement; exactly-once delivery cannot be guaranteed across the network/provider/database boundary.
- Drafts and attached media are saved; the current chat conversation is held in memory and resets on reload. The UI shows the latest 200 uploads/posts and 500 delivery records. Older records remain on disk.

## Deployment direction

The requested next deployment is Oracle for the application and Cloudflare for media. Those services are not provisioned or connected by this change. The current local driver tests the real workflow without depending on cloud provisioning. An Oracle deployment needs Node.js 24, HTTPS, a persistent data volume, a supervised worker and backups. Cloudflare R2 video storage can be connected in the app (see "Cloudflare R2 video storage" below); existing local files are not copied to R2.

The previous Supabase driver remains an explicit alternative (`SOCIAL_STORAGE_DRIVER=supabase`): apply `supabase_social_schema.sql`, keep the media bucket private, configure server credentials/encryption, and start a persistent worker or an authenticated minute cron to `GET /api/social/worker`. Serverless installations must not use the local disk driver. The worker accepts SOCIAL_CRON_SECRET or CRON_SECRET with at least 32 characters. Development defaults to local; hosted production defaults to Supabase unless explicitly configured.

Facebook and Instagram OAuth/publishing connectors are still **Planned**. This version does not claim to connect those accounts. Recurring campaigns, analytics and unattended folder publishing rules are future work.

## Verification

Run `npm run test:social`, `npm run lint` and `npm run build`. The social tests include real disposable SQLite databases for persistence, ownership, atomic/idempotent scheduling, overlapping worker claims, private media links and multipart uploads. Provider responses are mocked; no real post is sent by tests. Live Telegram connection/publishing requires the user's actual bot/channel. Before production, test those with a dedicated test channel.

During development, a synthetic Hindi transcript was also sent through the configured live AI provider and returned a valid caption/command response. The Command Center UI was checked with isolated fixture data through command → work plan → publishing review. Live HTTP checks confirmed the app route is accessible, social APIs and unsigned media reject anonymous access, and direct database-file requests are denied. No real Telegram message was published during verification.

References: [Telegram Bot API](https://core.telegram.org/bots/api), [Node SQLite](https://nodejs.org/api/sqlite.html).


YouTube audience: the post editor and AI approval card offer “Yes, it's made for kids.” and “No, it's not made for kids.” AI proposes the audience from the source text and intended audience, preserving an existing choice unless asked to change it. Unclear content requires a choice before publishing. Drafts, duplication and queued edits preserve the setting. Uploads send the explicit boolean as `status.selfDeclaredMadeForKids` (including `false`). Local storage needs no migration; existing Supabase installations must reapply `supabase_social_schema.sql` to add the nullable audience column and the audience-aware queue editing function. Older YouTube posts without a choice need their audience set before publishing.


YouTube keyword tags now have a dedicated `youtube_tags` list, separate from caption hashtags. AI fills relevant search phrases with each YouTube proposal, and the editor/approval card supports editing or “Generate tags with AI”. Tags are persisted with drafts, copies and queued edits, then sent as `snippet.tags`. Values are deduplicated and constrained to YouTube's 500-character budget (including commas and implied quotes for phrases with spaces). Legacy posts with null/missing tags fall back to caption hashtags, preserving Hindi vowel marks; an explicit empty list disables that fallback. Local storage requires no migration. Existing Supabase installations must reapply `supabase_social_schema.sql` for the tags column and tags-aware queued-edit RPC. Existing published YouTube videos are not modified by this change.


## Facebook and Instagram through Meta

The Accounts screen now has “Connect with Meta” for Facebook and Instagram. Sign in, grant access, then explicitly choose which Pages or linked Instagram accounts to save. Connecting never publishes content. Facebook personal profiles are not publishing destinations; Instagram must be a Business/Creator account linked to a Facebook Page for this Facebook Login flow.

For an existing Meta app, open **Accounts → Meta app setup**. Enter the App ID and App Secret, check the prefilled callback URL, and save. No Meta `.env` changes or server restart are required. The **Connect with Meta** buttons open this setup automatically if it has not been saved. Saving from that flow continues directly to the requested platform's sign-in. The same setup can connect multiple Pages and Instagram accounts; repeat sign-in to add more accounts or another Facebook login. Advanced settings expose Graph API version and an optional Facebook Login for Business configuration ID.

Settings belong to the signed-in app user and are encrypted server-side in `social_meta_configs`. The browser receives only public configuration plus `secretSaved`, never the saved secret. Leaving the secret blank keeps it for the same App ID; changing App ID requires its new secret. Credentials remain in form memory only until the setup closes. They are not saved in browser local storage. The existing server encryption key protects stored settings and connected accounts.

Each OAuth session snapshots the selected Meta app settings, and each connected account keeps that snapshot in its encrypted credential. Updating the current setup does not switch existing accounts to a different Meta app. Legacy environment-based connections remain compatible as a fallback.

Use the actual app origin/port for the callback. Register the exact callback as a Valid OAuth redirect URI in the Meta app's Facebook Login settings. Use HTTPS for deployed origins; localhost HTTP is accepted for development. Enable Facebook Login for Business and the appropriate Page/Instagram use cases in the Meta app. The chosen Graph version must be supported by that app. The form defaults to v27.0; use the version shown for your Meta app if different.

Facebook requests `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Instagram requests `pages_show_list`, `pages_read_engagement`, `instagram_basic`, `instagram_content_publish`. Grant the requested permissions and Page access; the signed-in person needs content publishing rights on those Pages. In development mode use an eligible app role/test account; connecting people outside app roles can require Meta App Review/advanced access. Accounts whose Page permissions were assigned via Business Manager may additionally require `ads_read` or `ads_management` as described by Meta; configure the Login for Business permission set accordingly. The app verifies its core scopes after token exchange and explains missing access rather than saving unusable accounts.

The callback checks signed, expiring, provider-bound state plus an HttpOnly SameSite cookie. A persistent one-use session guards callback replay. Temporary Page tokens are encrypted, only account names/IDs reach the chooser, and only selected accounts are persisted with encrypted tokens. Temporary token payloads are cleared when a session finishes. Reconnect to replace expired/revoked credentials; disconnect cancels queued deliveries through the existing account flow.

Facebook supports text posts and MP4 Page videos; Instagram supports MP4 Reels, with captions limited to 2,200 characters. Reels must meet Meta's codec/duration requirements; this app does not transcode videos or publish photos/carousels/stories. Both use the existing queue and per-account receipts. The worker transfers video bytes directly to Meta (Instagram resumable upload), so local video files do not need public hosting. Instagram processing is checked before the final publish request; a timeout after a potentially successful publish is recorded as uncertain and must be checked before reposting.

Local storage needs no migration. Existing Supabase installations must reapply `supabase_social_schema.sql` for the `social_meta_configs` and `social_oauth_sessions` tables, expanded platform constraint and submission validation. Existing Telegram/YouTube accounts and receipts are preserved. Live account connection still requires valid Meta app configuration and user consent; automated tests use simulated provider responses and do not publish to real accounts.

Sources: [Meta manual login flow](https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow), [Page setup](https://developers.facebook.com/documentation/pages-api/getting-started), [Instagram Facebook Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started), [Instagram publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing), [Page video API](https://developers.facebook.com/docs/graph-api/reference/page/videos/).


Meta setup verifies the App ID and matching App Secret with Meta before saving, and displays the verified app name. Existing unverified settings are checked before starting OAuth. Use the Facebook/Meta App ID under Developer Dashboard → your app → App settings → Basic; an Instagram account ID, Page ID or Business ID is not an OAuth App ID. Verification failures preserve the previously saved setup and return a safe message without exposing the App Secret or provider response. This check verifies app identity/credentials; Facebook Login products, permissions and redirect configuration must still be configured in the Meta app.


Account maintenance: In Accounts, use Add account for each additional destination. Existing connections stay saved. Edit name changes the workspace label only. Reconnect is available even for active connections; Facebook/Instagram reconnect requires the original provider account and preserves the stored account ID and custom name. To replace a wrong destination, disconnect it and add the correct one through provider sign-in. Disconnect cancels queued deliveries; reconnect does not automatically restart them. Meta app credentials remain editable separately in Edit Meta app setup, without .env changes.


## Multiple accounts on every platform, Discord and LinkedIn

Every platform card in **Accounts** shows how many accounts are connected and offers **Add another account**; connect as many Telegram channels, YouTube channels, Facebook Pages, Instagram accounts, Discord channels and LinkedIn profiles as needed. In Create post, the **All <platform>** chips select every connected account of that platform in one click. In the AI Command Center, say "sabhi accounts par bhejo" or "all Telegram channels" and AI selects every matching active account, skipping YouTube/Instagram when there is no video and keeping the caption within the strictest selected limit (Telegram video 1,024 · Discord 2,000 · Instagram 2,200 · LinkedIn 3,000). The approval card remains the single confirmation; AI never publishes by itself.

**Discord**: Server Settings → Integrations → Webhooks → New Webhook → choose the channel → Copy Webhook URL, then Accounts → Discord → Add account. The URL is verified with a read-only request (nothing is posted) and stored encrypted. One webhook = one channel; add one per channel. Posts send text (mentions are never pinged) or the MP4 as an attachment; most servers accept files up to 10 MB, larger videos are rejected by Discord. A deleted webhook shows as a rejection; reconnect with a new webhook.

**LinkedIn** (personal profile): create an app at linkedin.com/developers, add the products "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn", and register `SOCIAL_LINKEDIN_REDIRECT_URI` (`/api/social/accounts/linkedin/callback` on your origin) as an authorized redirect URL. Set `SOCIAL_LINKEDIN_CLIENT_ID`, `SOCIAL_LINKEDIN_CLIENT_SECRET` and `SOCIAL_LINKEDIN_REDIRECT_URI` in `.env` and restart. Scopes are `openid profile w_member_social`; the callback trusts only the signed, provider-bound state. Access tokens last about 60 days and the self-serve product has no refresh token, so the app shows "reconnect" once a token has expired. Posts use the versioned Posts API (`SOCIAL_LINKEDIN_VERSION`, YYYYMM, default 202509; LinkedIn supports each version for about a year). Videos are uploaded through the Videos API before the post is created. Company Pages need LinkedIn's Community Management API approval and are not included.

Existing Supabase installations must reapply `supabase_social_schema.sql` for the expanded platform constraint and caption checks. Local storage needs no migration. X (Twitter, paid API) and Threads (separate Meta use case) are not included yet.


## Cloudflare R2 video storage

Accounts → **Video storage** → **Connect Cloudflare R2**. Enter the Account ID (or the bucket's S3 API URL), bucket name, and the Access Key ID / Secret Access Key of an R2 API token with **Object Read & Write** on that bucket. No `.env` change or restart is needed; settings are per signed-in owner and encrypted like other credentials (`social_r2_configs`), and the secret is never returned to the browser.

On save the server writes, reads back and deletes a test object. It then tries to set the bucket's CORS rule for this site (works only with an **Admin Read & Write** token); finally this browser uploads a test file through a short-lived presigned link. Only after that browser test passes do new uploads go to R2. If the CORS rule could not be set automatically, the app shows the exact JSON to paste into R2 → bucket → Settings → CORS policy, then **Test browser upload**.

With R2 connected, the browser uploads each video directly to the bucket (key `textextract/<owner>/<asset>.mp4`) using a 1-hour presigned PUT; the server confirms size and type with a HEAD request. Previews use 10-minute presigned GETs. The worker downloads the bytes through a 15-minute presigned link and publishes exactly as before (Telegram still receives a multipart upload). Each asset remembers its bucket; videos uploaded before connecting stay on local disk and keep working. Disconnecting R2 does not delete anything from the bucket, but posts that use R2 videos need R2 reconnected (same bucket) to publish.

R2's free plan includes 10 GB-month of Standard storage and free egress; see Cloudflare's pricing page for current limits. Videos up to 2 GB are supported (see "Large videos (up to 2 GB)"). Existing Supabase installations must reapply `supabase_social_schema.sql` for `social_r2_configs` and the `social_assets.storage_backend/storage_bucket` columns.

### Backblaze B2 (free 10 GB, no card) and the upload relay

Video storage also supports **Backblaze B2** through its S3-compatible API. In Accounts → Video storage → Connect cloud storage → Backblaze B2, enter the bucket's **S3 Endpoint** (`s3.<region>.backblazeb2.com`, shown on the bucket card), the bucket name, and an application key's **keyID** and **applicationKey** (Read and Write). Backblaze's web UI only offers download CORS rules, so the app sets an upload rule (`textextract-uploads`, other rules kept) through B2's native API; this needs a key that may change bucket settings, typically an "All buckets" Read and Write key.

Cloud storage no longer depends on CORS: until a direct browser upload is proven, the browser sends the video to `PUT /api/social/storage/relay` with a signed one-hour link, and the server forwards it to the bucket (size and MP4 signature checked). Once the direct test passes, uploads go straight to the bucket. Both R2 and B2 settings share `social_r2_configs`; older saved R2 settings are read as provider `r2`.

## Large videos (up to 2 GB)

**Upload.** The browser sends videos in 16 MB parts, three at a time, retrying each part up to four times, so a dropped connection does not restart the whole file. With cloud storage connected and its CORS rule in place, parts go straight to the bucket through presigned UploadPart links (S3 multipart upload); otherwise they go to `PUT /api/social/assets/:id/parts/:n` and the server forwards them to the bucket or writes them to disk at their offset. Completion is decided by the bucket's own part list (ListParts), so ETags never pass through the browser; a failed upload is aborted so unfinished parts do not use storage. Supabase Storage mode stays single-request and limited to 50 MB.

**Publishing.** Videos up to 50 MB are read into memory as before. Larger videos are read in parts (from disk, or from the bucket with HTTP Range requests):
- **YouTube**: resumable upload in 16 MB chunks; after a dropped connection the worker asks YouTube how much arrived and continues.
- **LinkedIn**: each part of LinkedIn's upload plan is read separately.
- **Facebook** (up to 1 GB): the file is streamed from disk (cloud videos are first downloaded to a temporary file, removed afterwards).
- **Instagram** (up to 300 MB), **Discord** (10 MB), **Telegram** (50 MB, or 2000 MB with `SOCIAL_TELEGRAM_API_URL` pointing at a self-hosted Bot API server).
Sizes are checked when a post is reviewed and scheduled, with a message naming each channel the video is too big for.

**Long deliveries.** While a delivery is being sent, the worker refreshes its claim every minute, so a long upload is not mistaken for a crashed worker after five minutes. The worker handles one delivery at a time; a 2 GB upload delays other queued posts until it finishes.

Not yet supported: resuming an upload after the page is closed or reloaded, and Facebook videos over 1 GB (Meta's newer Resumable Upload API). Existing Supabase installations must reapply `supabase_social_schema.sql` for `social_assets.upload_id`.

## Staying inside the free storage plan

Accounts → Video storage shows cloud usage against the plan (default **10 GB**, Backblaze B2's free tier) with an automatic clean-up point (default **9 GB**). After every cloud upload and every 30 minutes, the server: deletes hidden old file versions (B2 keeps them after a delete and still bills them), aborts multipart uploads unfinished for more than a day, measures the bucket, and — at or above the clean-up point — deletes the oldest videos and thumbnails that no queued, sending or draft post uses until usage is 1 GB below that point. Deleted files are removed completely (every version) and their library records become `expired`; published posts stay on the platforms. Limit, clean-up point and on/off are editable; "Clean up now" runs it immediately.

The video library also lets you edit a video's name and folder, and delete a video (removed from storage; refused while a scheduled or sending post uses it; drafts using it lose the video after a confirmation). Existing Supabase installations must reapply `supabase_social_schema.sql` (2 GB size limit, `expired` status, image status).
