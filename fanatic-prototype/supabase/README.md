# Supabase setup

Fanatic uses Supabase Auth for creator accounts and Postgres for storefront drafts and published pages.

1. Create a Supabase project.
2. In the Supabase SQL editor, run `migrations/20261211000000_creator_storefronts.sql`.
3. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from the project's API settings. The anon key is intended for browser use; never put a `service_role` key in a `VITE_` variable. `.env.local` is ignored by git.
4. In Supabase Auth settings, configure the site URL and allowed redirect URLs for the local development origin and production domain.
5. Start the Vite app. Creators can register, sign in, save drafts, and publish at `/s/<handle>`.

The migration enables row-level security: creators can access their own draft. Unauthenticated visitors cannot read the draft table; they can call a restricted database function that returns only the published snapshot. Payments, file delivery, booking fulfillment, and analytics are not part of this first release.
