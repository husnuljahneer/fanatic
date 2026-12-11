# Supabase setup

Fanatic uses Supabase Auth for creator accounts and Postgres for storefront drafts and published pages.

1. Create a Supabase project.
2. In the Supabase SQL editor, run migrations in order: `migrations/20261211000000_creator_storefronts.sql`, `migrations/20261211010000_creator_page_features.sql`, `migrations/20261211020000_appointments.sql`, `migrations/20261211030000_creator_media_storage.sql`, `migrations/20261211040000_dashboard_features.sql`, and `migrations/20261212000000_creator_offerings.sql`. These add storefronts, social/design settings, appointments, creator-owned uploads, aggregate analytics, private free downloads, webinar registrations, and standalone landing pages.
3. Configure the Supabase URL and public key in the workspace `.env` (one folder above `fanatic-prototype`) as `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Alternatively, use `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. These public keys are intended for browser use; never put a `service_role` key in a client-exposed variable.
4. In Supabase Auth settings, configure the site URL and allowed redirect URLs for the local development origin and production domain.
5. Deploy the private download delivery function from the `fanatic-prototype` folder after linking the Supabase project:

   ```sh
   supabase link --project-ref <your-project-ref>
   supabase functions deploy deliver-free-download
   ```

   The function uses Supabase's server-side `SUPABASE_SERVICE_ROLE_KEY` secret to create 60-second signed URLs. Never expose that key in browser code or a `VITE_` variable.
6. Start the Vite app. Creators can register, sign in, save drafts, and publish at `/s/<handle>`. Standalone landing pages use `/p/<handle>/<slug>`.

The migrations enable row-level security: creators can access their own draft and contact records. Unauthenticated visitors cannot read the draft table; they can call restricted database functions that return only published content. Free calendar bookings use the creator's published weekly availability and timezone. Appointment times are confirmed without payment, and customer contact details are visible only to the creator. The Customers view remains appointment-only; download signups are listed separately in Leads.

Free digital downloads use the private `creator-downloads` bucket. A visitor who requests an email-gated download is recorded as a lead before the server-side function creates a short-lived signed file URL. The file is not sent by email. A free webinar collects a registration and reveals its private meeting link on the confirmation screen. Fanatic does not send webinar invitations, reminders, or marketing emails; the optional marketing-consent field is stored only. Creators must use a supported external meeting provider.

Creators can make standalone landing pages at `/p/<handle>/<slug>`. Storefront and landing-page analytics are daily aggregates. Fanatic records a sanitized UTM source or referring hostname, but not unique visitor identifiers or IP addresses. It does not process or verify payments, track revenue, or deliver paid files. Paid checkout remains deferred.

Creator signup includes an optional step for adding public social profile URLs. These links are saved to the new storefront; Fanatic does not request social-account authorization.

Creator cover and gallery images are stored in the public `creator-media` bucket. Uploads require an authenticated creator account, are limited to 5 MB, and are scoped to that creator's storage folder. Download files are stored in the private `creator-downloads` bucket, limited to 50 MB, and available only through the delivery function. Only upload content you have permission to share.

If image uploads report `Bucket not found`, run `migrations/20261211030000_creator_media_storage.sql` in the SQL editor for the same project configured in `.env`. It creates the public bucket and the creator-folder upload, update, and delete policies.

If free download uploads fail with `Bucket not found`, run the latest creator offerings migration. If a download reports that delivery is not configured, deploy `deliver-free-download` to the same Supabase project used by the app.
