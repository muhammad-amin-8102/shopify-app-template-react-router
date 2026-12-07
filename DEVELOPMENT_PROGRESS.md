# Development progress

## Milestone 1 — Shopify foundation

**Status: Development preview verified; the user confirmed it is deployed to
the Shopify development store.** Shopify CLI reached “Ready, watching for
changes” after the application URL fix. The embedded page was not visually
rechecked because Shopify sign-in was not available.

### Implemented

- Initialized the official Shopify React Router app template.
- Kept Shopify-managed authentication, App Bridge embedding, and Admin
  navigation.
- Replaced the template's product-creation demo with a read-only authenticated
  store overview.
- Configured Prisma for Neon's pooled `DATABASE_URL` and direct
  `DATABASE_URL_UNPOOLED` migration URL.
- Added local setup instructions and a safe environment-variable example.
- Installed Neon CLI 9.5.0. The existing `.neon` link targets the requested
  production branch, and `neon.ts` declares Auth, AI Gateway, Object Storage,
  Functions, and Realtime.
- Deployed the config to the production branch: Auth, AI Gateway, Object
  Storage, Functions, and Realtime are configured, and the declared `hello`
  function is deployed.
- Neon wrote the branch's environment variables to the ignored `.env.local`.

### Remaining verification

- Visually confirm the overview shows the authenticated store domain after
  signing in to Shopify Admin.

### Validation completed

- Prisma client generation and PostgreSQL schema validation passed.
- TypeScript checks, ESLint, and production build passed.
- Production migration status is up to date. The existing session table was
  confirmed before applying the store-management migration.
- `npm audit --omit=dev` reports six dependency advisories (four high, two
  moderate); the available automatic fix requires a major Prisma upgrade and
  was not applied.

The Shopify CLI scaffold command was attempted, but Shopify requires a
developer organization ID or app client ID in this non-interactive environment.
The official template source was initialized directly; account-linked install
and live development-store verification remain blocked on developer access.

The existing Neon link and `neon.ts` were preserved; `neon init` was not
re-run because it would rewrite the existing service and branch configuration.
No connection string or secret value was printed or copied into chat.

## Milestone 2 — Database and store management

**Status: Implemented and validated.**

### Implemented

- Added normalized `Shop`, `ShopSettings`, `ShopCredential`, and `ActivityLog`
  models with unique constraints, indexes, timestamps, foreign keys, and
  cascading shop-data cleanup.
- Register authenticated shops and create initial settings and an activity
  event. Every settings, credential, and activity query is scoped to the
  authenticated shop ID.
- Added editable general and brand settings in the embedded admin app.
- Added server-side AES-256-GCM encryption for third-party credentials. The
  browser receives only credential provider and configured status, never
  secret values. The encryption key is stored locally in ignored
  `.env.local`.
- Added activity log navigation and recent activity on the dashboard.
- On uninstall, remove the shop's sessions and app-owned store data
  idempotently.

### Database changes

- Added migration `20261114120000_store_management`.
- It is additive and intended for the linked Neon production branch. Do not
  run it against a different database without confirming that database's
  ownership and migration state.

### Validation

- `npm test` — passed (four credential encryption tests).
- `npm run typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed.
- `npm run setup` — passed; applied the migration on the linked Neon production
  branch after the same migration succeeded on an isolated schema-only branch.
- `npm run test:db` — passed on the isolated migration branch, verifying
  separate settings, credentials, activity, encrypted storage, and cascading
  shop deletion.
- `prisma migrate status` — passed; production schema is up to date.
- Shopify Polaris component validator was attempted three times but could not
  initialize JSX type validation (missing Preact/JSX types in the toolkit
  validator environment). The repository's TypeScript checks and production
  build pass.

## Milestone 3 — AI content studio

**Status: Implemented; live model generation is blocked until Neon AI Gateway
credits enable a Gemini model.**

### Implemented

- Added per-shop Gemini model and prompt settings using the live Neon AI
  Gateway model catalog. Gateway credentials remain server-side.
- Added authenticated, store-scoped article generation, draft storage, editing,
  usage-token records, and activity events.
- Added keyword, search-intent, audience, locale, URL-reference, target-length,
  language, and tone inputs. Competitor URLs are not fetched and no keyword
  metrics or rankings are fabricated.
- Added deterministic checks for keyphrase placement, content length,
  metadata presence, and Markdown subheadings.
- Added request timeouts, bounded retries for transient gateway errors,
  validation of model output, and a hard stop when the selected model is not
  enabled.
- Added migration `20261114150000_ai_content_studio`.

### Database changes and validation

- Applied the AI content migration on the isolated schema-only branch before
  applying the additive migration to production.
- `npm test` — passed (nine encryption, gateway, prompt, parser, and quality
  checks).
- `npm run test:db` — passed against the isolated schema-only branch.
- `npm run typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed.
- Prisma schema validation and formatting — passed.
- Production `prisma migrate deploy` — passed; the migration status is
  up-to-date.
- No live model completion was requested. The Gateway catalog previously
  reported Gemini models disabled with `paid_plan_required`.

### Remaining external setup

- Add prepaid AI Gateway credits in the Neon Console and verify that at least
  one Gemini model is enabled before testing live generation.
- `npm audit` reports 28 vulnerabilities (2 moderate, 26 high) across existing
  dependency chains. The production-only audit reports six; the reported paths
  include Prisma 6 / `deepmerge-ts` and `minimatch` under React Router. The
  newly added AI SDK, Neon provider, and Markdown packages are not on the
  reported paths. No force-upgrade was applied because the suggested Prisma
  upgrade is breaking and the audit reports no available `minimatch` fix.

## Milestone 4 — Image generation and Shopify publishing

**Status: Implemented; live image generation and Shopify store verification
remain gated on account permissions and Gateway credits.**

### Implemented

- Added the featured-image and Shopify article publishing fields, tested the
  additive migration on the isolated schema-only branch, and applied it to
  production.
- Added Neon AI Gateway image generation using `gpt-5-mini` and `gpt-image-2`,
  with live model gating, JPEG validation, Shopify staged upload, alt text, and
  explicit handling for upload/processing errors.
- Added paginated Shopify blog discovery, safe Markdown-to-HTML rendering,
  article draft creation with SEO title/description metafields, and a separate
  explicit publish confirmation.
- Added store-scoped article state locks to prevent duplicate creation or
  publication requests, plus activity log events.
- Added `read_content`, `write_content`, `read_files`, and `write_files` scopes.
- Added focused tests for Markdown safety, Shopify GraphQL response/user-error
  handling, article-state validation, explicit confirmation, and generated
  image-data validation.

### Validation and remaining external setup

- M4 migration applied successfully on the schema-only branch and production;
  both report up to date.
- `npm test` — passed (15 tests).
- `npm run typecheck`, `npm run lint`, and `npm run build` — passed.
- Prisma schema validation and Shopify CLI `app config validate --json` —
  passed.
- No image inference request or Shopify article mutation was made. Neon reports
  the image model disabled until prepaid credits are added. The dev store must
  grant the new Shopify scopes (reinstall/update the app) before live publishing
  can be verified.

## Milestone 5 — Content manager

**Status: Implemented.**

- Added `/app/content`, a searchable and asynchronously paginated library of
  the authenticated shop's generated articles.
- Added case-insensitive title/keyphrase search and separate filters for local
  article status and Shopify lifecycle status.
- Added navigation from the app shell and links from each result to its
  content-studio editor.
- Added store-scoped article selection and confirmed bulk publication for up to
  10 linked Shopify drafts at a time.
- Added filtered CSV export (up to 1,000 articles) and selected CSV export (up
  to 25 articles), with CSV quoting and spreadsheet-formula injection
  mitigation.
- Enabled edits to linked Shopify drafts and published articles. Updates to a
  live article require an explicit confirmation; confirming publication status
  is a separate action.
- Kept publication non-automatic: both individual and bulk publication require
  explicit confirmation.
- Added input parsing tests for supported filters, pagination, unsupported
-  values, oversized search requests, CSV escaping, and formula injection.
- Added coverage for Shopify article update variables and preserved publication
  state. The Shopify Admin GraphQL validator confirmed the `articleUpdate`
  mutation against API version 2026-10.
- The database integration suite passed against the isolated schema-only
  branch, including a two-shop search/status isolation check.
- `npm.cmd test` — passed (20 tests).
- `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` — passed.

## Milestone 6 — Keyword intelligence and Search Console

**Status: Core implementation and migrations deployed; external integrations
and live verification remain.**

- Added a store-scoped keyword manager with validated CSV import/export,
  normalized duplicate detection, pagination, and manual keyword creation.
- Added an encrypted DataForSEO credential path and one-keyword, one-request
  organic SERP checks. Checks are explicit user actions, limited to the first
  10 results, and are not scheduled or represented as paid-volume estimates.
- Added Google OAuth using the Search Console read-only scope, hashed,
  single-use state, encrypted refresh/access tokens, property selection, and
  explicit analytics sync for ranges up to 90 days. Analytics rows are
  validated before storage and matched to tracked keywords for historical
  snapshots.
- Added unit tests for SERP response parsing, OAuth scope/state, and Search
  Console analytics row validation.
- Added environment placeholders and setup guidance for Google OAuth and
  DataForSEO. No provider credentials or connection strings were added.
- Migration `20261114170000_keyword_intelligence` was applied and verified on
  the isolated schema-test branch, then applied to production.
- `npm.cmd test` — passed (37 tests).
- `npm.cmd run typecheck` — passed.
- `npm.cmd run lint` — passed.
- Shopify Polaris validator cannot type-check the route's `s-*` JSX in this
  environment because its JSX intrinsic-element types are unavailable; the
  repository typecheck is the working UI type validation.
- No DataForSEO billable request or Google OAuth request has been made. Live
  use still requires configured credentials and authorized property access.

## Later milestones

- Milestone 7 — Competitor tracking, SERP analysis, keyword gaps, and reports.
- Milestone 8 — Technical/on-page audits, scoring, recommendations, and
  internal-link suggestions.
- Milestone 9 — Usage and API-cost reporting, developer billing, invoices,
  PDF reports, and analytics.
- Milestone 10 — Background jobs, scheduled audits/rank checks, notifications,
  webhooks, security/performance hardening, and deployment documentation.

These milestones are not marked complete. M6 still requires Google OAuth setup
and property authorization, DataForSEO credentials, and live verification.
M8 currently audits only locally saved
generated articles; broader technical auditing and crawl scope remain open.
Gemini recommendations require an enabled AI Gateway model. M9 reports
recorded internal usage, but dollar costs and invoices need an authoritative
rate source. M10's non-billable audit worker and disabled hourly trigger are
deployed to production, but scheduled production processing remains disabled;
the end-to-end scheduled execution was verified on the isolated schema-test
branch. Automated rank checks still need an approved request budget, and
outbound notifications need a selected provider. The app will not display
estimated search volumes, unconfigured provider results, or other fabricated
metrics.

M7's initial competitor and SERP workflow is implemented at
`/app/competitors`. It stores store-scoped competitor domains, up to 10 organic
results per explicit keyword check, and per-competitor rank snapshots for
matching markets. Migration `20261114200000_competitor_reporting` was applied
to the isolated schema-test branch and production. No paid SERP request has
been made; the keyword selector is limited to the first 200 tracked keywords
and only the first 500 competitors are displayed.

M8's initial `/app/audit` page checks saved generated articles for title and
metadata lengths, keyphrase placement, content length, subheading structure,
relative internal links, and featured-image alt text. It shows a transparent
passed-check count rather than a search-ranking score and suggests internal
link candidates from exact focus-keyphrase or tag overlap. The page does not
crawl storefront URLs or modify content; full technical audits and broader
Shopify blog coverage remain open.

The internal usage-reporting portion of M9 is now implemented at `/app/usage`.
It reports recorded AI token counts, article/job counts, ranking snapshots,
and synced Search Console clicks/impressions by 7/30/90-day window. It does not
estimate provider dollar costs, create invoices, or charge merchants.

Because the user was unavailable to choose integrations, the implementation
defaults are: Search Console read-only access, DataForSEO for rank/SERP data,
saved blog drafts as the initial audit scope, internal usage reporting without
merchant billing, manual-only paid rank checks, in-app activity summaries, and
no outbound notification provider until one is selected. These are design
defaults; M6–M9 external providers are not live. M10's scheduled execution was
verified on the isolated test branch; its production trigger remains disabled.

### External setup needed for M6–M10

- **Search Console:** Create or use a Google Cloud project, enable the Search
  Console API, configure the OAuth consent screen and OAuth client, and ensure
  the authorizing Google account can access the verified Search Console
  property. The app should request only
  `https://www.googleapis.com/auth/webmasters.readonly`. Google docs:
  [API authorization](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing)
  and [API prerequisites](https://developers.google.com/webmaster-tools/v1/prereqs).
- **Rank/SERP data:** Create a DataForSEO account and obtain its API login and
  password. Configure credentials only through the app's encrypted provider
  settings; never paste them into chat or commit them. The current UI submits
  one request only when an individual ranking check is explicitly selected.
  DataForSEO docs:
  [authentication](https://docs.dataforseo.com/v3/general/how-to-authenticate/)
  and [Google organic SERP endpoint](https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/).
- **M8 recommendations:** Enable prepaid credits for an AI Gateway model
  before requesting Gemini recommendations. The current branch previously
  reported no enabled model; no inference request has been made.
- **M9 reporting:** Token usage can be reported from recorded usage, but dollar
  costs and invoices remain unavailable until an authoritative rate source and
  invoice requirements are selected. No estimated costs or merchant charges
  will be shown.
- **M10 scheduling:** Decide where scheduled job outcomes should be delivered
  before enabling outbound notifications. Do not schedule live rank checks
  until the DataForSEO credentials and acceptable request budget are
  configured.

### Milestone 10 — Durable article-audit processing (partial)

- Added `ArticleAuditJob`, keyed to an article content version, with
  store-scoped ownership, idempotent enqueueing, retry counts, leases, status,
  and persisted audit results.
- Added a disabled-by-default hourly Neon Function Trigger worker that only
  runs deterministic saved-article audits. Batches are bounded to 250 jobs;
  stale leases are recovered, retries are capped at three attempts, and
  superseded article versions are not reported as current.
- Validated trigger deliveries with Neon's `parseTriggerDelivery`; the route
  rejects requests without Neon trigger provenance and does not expose a
  browser/public API or require app-user credentials.
- Completed trigger-auth unit tests and added an isolated-database integration
  test for result persistence, store isolation, activity summaries, and
  cascading deletion.
- The activity page displays only validated completion/failure counts for
  scheduled audits; raw activity JSON is not sent to the browser.
- `npm.cmd test` — passed (42 tests); `npm.cmd run test:db` — passed (3 tests)
  on the isolated schema-test branch.
- `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` — passed.
- The Shopify Polaris validator cannot type-check this UI in its current
  environment because Preact JSX runtime/types are unavailable; repository
  typecheck, lint, and build pass.
- The new migration is applied and verified on both the isolated
  `milestone2-schema-test` branch and production. The worker Function is
  deployed to both branches. An end-to-end scheduled invocation completed an
  audit and persisted its result on the isolated branch; its temporary
  per-minute smoke trigger is disabled and its test data was removed.
- Production's hourly trigger is created but disabled. The production endpoint
  rejects requests without Neon trigger provenance. A full config apply was
  avoided because its plan includes an unrelated update to the existing
  `hello` Function; the worker was deployed directly and the trigger was
  created disabled. The current config plan still proposes updates to the
  existing `hello` and `auditworker` Functions; do not apply it wholesale
  without reviewing those changes.
- Automated DataForSEO requests and outbound notifications remain disabled.
  Paid rank checks are manual, and scheduled job summaries stay in the
  existing in-app activity log.
