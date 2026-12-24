# Admin dashboard monitoring

The Analytics & Monitoring card uses existing admin account and API log data. Web Vitals measures the current document in the browser. Navigating to another screen in the same document does not start a new page load.

## Free-only setup

Outbound monitoring is off by default, including in development. This replaces the previous automatic PostHog and Sentry configuration. Each provider can be enabled independently.

1. Verify that the PostHog organization has no paid usage enabled, or enforce a free-only [billing limit](https://posthog.com/docs/billing/limits-alerts) for analytics. Check other projects sharing the allowance. Use the public project token in VITE_PUBLIC_POSTHOG_PROJECT_TOKEN and the regional ingestion origin in VITE_PUBLIC_POSTHOG_HOST (https://us.i.posthog.com or https://eu.i.posthog.com). Set VITE_POSTHOG_FREE_ONLY=true after verification.
2. Verify the Sentry organization uses the free Developer plan without paid overages. Check [error quotas](https://docs.sentry.io/pricing/quotas/manage-event-stream-guide/). Use the public hosted project DSN in VITE_SENTRY_DSN and set VITE_SENTRY_FREE_ONLY=true after verification.
3. Build and deploy the frontend. These are Vite build settings. Never place private API tokens in VITE variables. Remove the corresponding flag and rebuild to stop new clients from sending events. Provider controls also cover older builds.
4. Confirm the dashboard shows Enabled in a production browser without tracking opt-outs. This reports configuration only. Check delivery in PostHog Events and Sentry Issues. The app sends no synthetic test traffic.

The flags acknowledge account settings. They cannot change or verify a provider plan. Browser storage limits attempts to 10 PostHog events per UTC day and 2 Sentry errors per UTC month across accounts sharing a browser profile. Each feature is counted once per account per day in that profile. The same error location is suppressed for the rest of the month. Limits can reset when storage is cleared, and devices, concurrent tabs, other apps and old versions can share an allowance. Rely on provider controls for organization-wide enforcement. Events may be dropped.

## Automatic private reports

The dashboard still requires an ATCORA admin login. The Worker independently verifies a Cloudflare Access application JWT against Cloudflare’s public signing keys, issuer, application audience, expiry and one exact email address. No ATCORA session token goes to the Worker. Access authorization is independent of ATCORA roles. When removing an administrator, also remove the Access policy grant, revoke their Access session and update the Worker email. No Supabase key rotation or Auth changes are required.

### One-time setup

1. Confirm the Cloudflare account is on Workers Free. Keep the SQLite Durable Object on that plan. Check the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object allowances](https://developers.cloudflare.com/durable-objects/platform/pricing/) alongside any other workloads. The Worker stays closed until FREE_ONLY is set to confirmed.
2. Set up [Zero Trust Free](https://developers.cloudflare.com/learning-paths/secure-internet-traffic/initial-setup/create-zero-trust-org/) in the same Cloudflare account. Use one authorized administrator seat. After deploying the Worker, enable Access on the production workers.dev route for **atcora-analytics only**. In Access applications, restrict its Allow policy to the exact authorized email, remove any broader grants, use One-time PIN as the only login method and disable bypass policies. Protect the entire hostname, including /connect and /api/report. Obtain the team domain (such as atcora.cloudflareaccess.com without a scheme or slash) and the application AUD tag. The Worker rejects requests if either is missing.
3. Check the origins, PostHog US region and numeric Sentry project in `workers/analytics/wrangler.toml`. Obtain a project-restricted PostHog personal API key for [analytics queries](https://posthog.com/docs/api/queries) with Query Read permission and a [Sentry token](https://docs.sentry.io/api/events/list-an-organizations-issues/) with event:read. Use the numeric PostHog project ID and the Sentry organization slug.
4. Run these commands from the repository root on a trusted machine with Node 22 or later. Wrangler asks for values interactively. Use the intended free account. Deploying before adding secrets leaves the endpoint closed.

```sh
cd workers/analytics
npm ci
npm test
npm run check
npx wrangler login
npm run deploy
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
npx wrangler secret put ACCESS_EMAIL
npx wrangler secret put POSTHOG_PROJECT_ID
npx wrangler secret put POSTHOG_API_KEY
npx wrangler secret put SENTRY_ORG
npx wrangler secret put SENTRY_TOKEN
npx wrangler secret put FREE_ONLY
```

5. Enter `confirmed` at the last prompt only after checking free plan settings. Set `VITE_ANALYTICS_WORKER_URL=https://atcora-analytics.atcora.workers.dev` in the frontend production build using the exact deployed URL. Set the two collection flags described above when ready. Rebuild and deploy the frontend. No secrets belong in the frontend. Open Admin Dashboard → Analytics & Monitoring and choose Connect with Cloudflare Access if prompted. Enter the PIN only on the Cloudflare login page. Keep the window open for automatic updates in browsers that block third-party cookies. Check both last-update timestamps. The provider links indicate whether this browser sends events. They do not indicate report API connectivity.

### Automatic Worker deployment

Workers Builds deploys the Worker from GitHub on each push to `master`. In the Cloudflare dashboard, open atcora-analytics → Settings → Builds and use root directory `workers/analytics`, an empty build command and deploy command `npx wrangler deploy`. With any other root directory Cloudflare builds the website instead. Existing Worker secrets are kept.

### Limits and failure handling

The dashboard requests the last seven days when opened and every 30 minutes while visible. The first report arrives with the Access sign-in, and the sign-in window stays usable while you move between admin pages. Signing out of ATCORA closes it. If updates stop, the last report stays on screen with a reconnect button. An explicit 401 or 403 clears it. Setup mistakes are explained in the sign-in window. Polling pauses when a new Access login is needed. One global Durable Object coalesces requests and persists the refresh cooldown before contacting either provider. With one deployment this allows up to 48 scheduled reads per provider in 24 hours of continuous use. A failed provider is retried after five minutes (up to 288 reads in 24 hours while it keeps failing), or after 30 minutes when it reports a rate limit. The healthy provider is not read again early. There is no cron job. Each dashboard request and browser preflight still uses Cloudflare resources. Reopening the dashboard can add Worker requests. Provider reads are capped independently of the event-collection budgets above. Organization-wide usage, traffic spikes and other projects cannot be guaranteed by client code. The free plan can stop serving requests when a quota is exhausted.

PostHog groups repeated activity and returns up to 10,000 grouped rows. Sentry returns up to 25 recently seen unresolved error issues, with only short IDs and last-seen times. The Worker serves the last successful result for a failed source for up to six hours with a stale label and suppresses retries until the next refresh. If the ATCORA account list cannot be loaded, the dashboard shows the Cloudflare report with unnamed accounts, including accounts missing from the API. Cached data is overwritten on refresh and may remain in Cloudflare storage while idle. Browsers receive private no-store responses. No provider token is returned. To disable access, remove FREE_ONLY from the Worker secrets.

## Optional CSV fallback

Open Admin Dashboard → Analytics & Monitoring → Optional CSV report from PostHog. Run the displayed query in the project's PostHog SQL editor and export the results with CSV headers. Use the file picker in the same section. For large projects, shorten the query window to stay below the row limit. Check the provider's export size limit as well. Reports stay in memory until cleared or the dashboard is closed. The source CSV stays on the admin's device.

PostHog receives a stable pseudonymous account key for authenticated users, coarse device platform, release and allowlisted feature, install, standalone, performance and error signals. The app matches keys to names locally. Standalone use does not prove who installed an app. Installation events require a supporting browser and a signed-in account. The last recorded signal is not a live presence indicator. Measurements start after activation. Error signals are sampled and do not represent confirmed Sentry delivery.

Sentry receives selected error types and static asset locations with an optional pseudonymous account key. No replay, tracing, session monitoring or automatic click collection is enabled. Treat account keys and imported reports as confidential. Direct requests expose network metadata such as IP addresses to the providers. Do Not Track and Global Privacy Control suppress external collection. The browser holds no provider read credentials. No new Supabase tables or Vercel routes are used.
