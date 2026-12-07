# Shopify SEO Console

An embedded Shopify Admin application for managing SEO. Development is
organized into verified milestones; the Shopify foundation, store management,
AI content studio, content manager, and Shopify article publishing workflow
are implemented. Keyword management and provider integration code is in
progress and still needs external setup and database deployment.

## Current foundation

- Official Shopify React Router app template with Shopify-managed authentication.
- Embedded Shopify Admin navigation and an overview showing the authenticated
  store domain.
- Prisma session persistence configured for PostgreSQL.
- Store-isolated settings, encrypted provider credentials, and activity logs.
- AI content studio using the server-side Neon AI Gateway, with editable
  article drafts and deterministic content checks.
- Optional featured image generation, Shopify blog draft creation, SEO
  metafields, and explicit article publication.
- Store-scoped content library with case-insensitive search, lifecycle filters,
  asynchronous pagination, bulk publication with confirmation, and safe CSV
  exports.
- Linked Shopify draft/live article editing, explicit confirmation for live
  changes, and a separate action to confirm a published article's status.
- Store-scoped keyword management with CSV import/export and individually
  triggered DataForSEO checks limited to the first 10 organic results.
- Read-only Google Search Console OAuth, property selection, and explicit
  analytics synchronization; it remains disabled until Google OAuth is
  configured.
- Store-scoped internal usage reporting for AI tokens, generated articles,
  ranking snapshots, and synced Search Console clicks/impressions.
- Competitor domain management and explicit per-keyword SERP snapshots using
  the same paid DataForSEO provider.
- Deterministic on-page checks and internal-link candidates for saved article
  drafts; the checklist is not a ranking prediction.
- A disabled-by-default Neon Function worker with a durable, versioned queue
  for hourly non-billable article audits. Paid rank checks remain manual.
- No storefront or catalog mutations. The dashboard does not display sample
  metrics.

## Prerequisites

- Node.js 22.12 or newer.
- npm.
- [Shopify CLI](https://shopify.dev/docs/apps/tools/cli/getting-started).
- A Shopify developer organization and development store.
- A PostgreSQL database and its connection URL.

## Local setup

1. Sign in to the [Shopify Dev Dashboard](https://dev.shopify.com/dashboard)
   and create a development store if you do not already have one. See Shopify's
   [development store guide](https://shopify.dev/docs/apps/build/stores/development-stores).
2. Install Shopify CLI if needed:

   ```sh
   npm install -g @shopify/cli@latest
   ```

3. Sign in to the Neon CLI with `neon auth` if you have not already. Verify the
   linked branch before running `neon deploy`: it applies the services,
   `auditworker` Function, and disabled hourly trigger declared in `neon.ts`
   to that branch. Apply and verify pending migrations on a disposable branch
   first; do not deploy the worker to production before the audit-job migration
   is applied and the production target is confirmed. Enable the trigger only
   after verifying the intended branch. `neon deploy` also pulls the branch
   environment into `.env.local`. Keep this file private; it is ignored by Git.
   The app loads `.env.local` on the server.
   The Neon CLI supplies a pooled `DATABASE_URL` for normal Prisma queries and
   a direct `DATABASE_URL_UNPOOLED` for migrations. Before saving third-party
   API credentials in Settings, set `CREDENTIAL_ENCRYPTION_KEY` in `.env.local`
   to a randomly generated 64-character hexadecimal key. Generate one with
   `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`
   and keep the value private and stable; rotating it requires re-encrypting
   stored credentials. The Neon CLI supplies AI Gateway environment variables
   for the linked branch; do not copy the Gateway token into source code.
4. Install dependencies with `npm install`.
5. Generate the Prisma client and apply pending migrations:

   ```sh
   npm run setup
   ```

6. Run `npm run dev`. Shopify CLI will ask you to sign in, select your
   developer organization, connect or create the Shopify app, and choose the
   development store. It provides the app's Shopify credentials and tunnel URL
   to the local process.
7. Follow the CLI's install link to install the app on your development store.
   The overview should show that store's `*.myshopify.com` domain.

To enable Google Search Console, set
`GOOGLE_SEARCH_CONSOLE_CLIENT_ID`,
`GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET`, and
`GOOGLE_SEARCH_CONSOLE_REDIRECT_URI` in the server environment. The redirect
URI must exactly match the authorized URI in Google Cloud and end with
`/auth/search-console/callback`. Enable the Search Console API and grant the
app read-only access to the verified property. The OAuth flow requests only
`webmasters.readonly`; tokens are encrypted with `CREDENTIAL_ENCRYPTION_KEY`.
For ranking checks, save a DataForSEO API login/password JSON object through
Store settings. Each explicit check is a paid request, checks only the first
10 organic results, and is never scheduled automatically.

The keyword-intelligence and competitor-reporting migrations are currently
validated only on the isolated Neon schema-test branch. The scheduled
article-audit migration and Neon Function trigger are implemented in code but
have not been deployed. Apply pending migrations to the intended database
through the normal deployment process before using keyword, competitor, or
Search Console routes; do not point that process at production without
verifying the target.

The app requests `read_content`, `write_content`, `read_files`, and `write_files`
for blog discovery, article publishing, and featured image uploads. Merchants
must grant these scopes when installing or updating the app. If running Shopify
CLI non-interactively, provide the app's client ID or the organization ID as
requested by the CLI. Do not commit credentials.

## Useful commands

- `npm run dev` — start Shopify's local development flow and tunnel.
- `npm run typecheck` — generate React Router types and run TypeScript checks.
- `npm run lint` — run ESLint.
- `npm run build` — create the production build.
- `npm run setup` — generate Prisma Client and deploy migrations.
- `npm test` — run credential encryption, AI Gateway, content generation,
  image validation, Shopify content API, keyword and competitor helpers,
  DataForSEO, Search Console parsing, on-page audit, and trigger-auth tests.
- `npm run test:db` — run shop-isolation integration tests after setting
  `TEST_DATABASE_URL` to a disposable, non-production database. The test runner
  verifies queued audit results and store isolation, and refuses to use the
  normal `DATABASE_URL` implicitly.

## Current milestone status

The content studio fetches the live Gemini model catalog and only submits
generation requests for enabled models. The currently linked Neon branch has
no enabled Gemini model, so live generation remains disabled until prepaid AI
Gateway credits are added and an eligible model becomes available. The app
does not fabricate keyword metrics, search rankings, or competitor research.

Live verification of Shopify publishing and image generation is pending the
Shopify content scopes above and an enabled image model. Featured image
generation uses Neon AI Gateway `gpt-5-mini` with `gpt-image-2`; the linked
branch currently has no enabled image model, so the app will not submit an
inference request until credits enable it. Shopify article creation is draft
only; publishing is a separate, explicitly confirmed action. The M4 database
migration has been tested on the isolated schema branch and applied to
production. End-to-end Shopify publishing still requires the dev store to grant
the new scopes and a user to exercise the workflow.

The content manager is available at `/app/content`. It lists generated articles
for the authenticated shop, supports title/keyphrase search and article/Shopify
status filters, and loads pages asynchronously. CSV exports are limited to
1,000 filtered or 25 selected articles. Bulk publishing is limited to 10 linked
Shopify drafts and requires an explicit confirmation; articles are never
published automatically. Editing a published Shopify article also requires
confirmation.

Keyword CSV management, single-keyword DataForSEO checks, and read-only Search
Console synchronization are implemented in code but are not live-verified.
They require the isolated-branch migration to be applied to the intended
database, DataForSEO credentials, Google OAuth configuration, and an authorized
verified property. Broader keyword-gap reports, sitewide technical audits,
billing, and automation remain unimplemented. They require real provider data,
defined scoring/billing criteria, notification providers, and scheduling requirements. See
[DEVELOPMENT_PROGRESS.md](./DEVELOPMENT_PROGRESS.md) for milestone details.
The usage report counts persisted app activity only; provider dollar costs,
invoices, and merchant billing are intentionally not estimated.
The `/app/audit` checks only saved generated articles and suggests candidate
internal links from shared tags or focus keyphrases; it does not crawl the
storefront or change any article.

## Shopify references

- [Scaffold a Shopify app](https://shopify.dev/docs/apps/build/scaffold-app)
- [Build an app with React Router](https://shopify.dev/docs/apps/build/build)
- [Shopify developer accounts](https://help.shopify.com/en/partners/manage-account/dashboard)
- [Shopify React Router template](https://github.com/Shopify/shopify-app-template-react-router)
- [Shopify Admin GraphQL API](https://shopify.dev/docs/api/admin-graphql)
