// Keep unit tests away from the app's real local database. Local-store tests
// construct their own disposable directories and pass the store explicitly.
process.env.SOCIAL_STORAGE_DRIVER = 'supabase';
// Server modules load .env, which never overrides variables that already exist. Defining the
// shared-storage variables as empty keeps tests away from the real cloud bucket.
for (const name of ['PROVIDER', 'ENDPOINT', 'ACCOUNT_ID', 'BUCKET', 'KEY_ID', 'SECRET', 'CORS_ORIGINS', 'LIMIT_GB', 'CLEANUP_AT_GB']) process.env[`SOCIAL_STORAGE_${name}`] = '';
process.env.SOCIAL_TELEGRAM_API_URL = '';
