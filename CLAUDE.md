# সবমিলবে — rules for anyone changing this code

## 🖥️ Where the shop runs and how a change goes live (owner, 2026-11-13 — read this first)

The shop runs on the owner's own **OVHcloud VPS** (51.79.166.142, Singapore, Ubuntu):
Cloudflare → nginx → `next start` (systemd service `shobmilbe`, user `shop`, folder `/home/shop/app`), with its own
PostgreSQL on the same server.

**The owner only talks to Claude. Claude → GitHub → the VPS goes live by itself:**
1. Make the change, keep the tests green (below), commit, and get it onto **main** — push to main, or open a pull
   request and merge it (the owner wants the work finished, so merge it unless they asked to look first).
2. `.github/workflows/tests.yml` runs; when it passes on main, `.github/workflows/deploy.yml` logs into the VPS with
   the deploy key (repository secret `VPS_DEPLOY_KEY`) and runs `/usr/local/bin/shobmilbe-deploy`: newest main →
   `npm ci` if package-lock changed → `npm run build` in a copy (`app-new`) → swap → restart → check the home page.
   About 3–4 minutes after the push the site is live. Look at the Actions run "deploy" to confirm.
3. Safety built in: tests fail → no deploy; build fails → the site keeps the old version; the new version doesn't
   answer → the old one is put back by itself. All of these turn the run red (GitHub e-mails the owner).

**Repository visibility (2026-11-20): PUBLIC again** (owner's order — GitHub minutes were running out; the owner may make it private again later, so keep the private setup below working). Before 2026-11-20: PRIVATE. The server fetches main over ssh with its own read-only GitHub
deploy key "shobmilbe server" (user `shop`: /home/shop/.ssh/github_deploy + ~/.ssh/config Host github.com; origin =
git@github.com:contactmeready786-cmd/shobmilbe-ecommerce-.git). The workers' files are read with the owner's key
(Admin → ছবির ব্যাকগ্রাউন্ড সাদা → ⚡ সাথে সাথে শুরু, `whiten_gh_token`, needs Contents: Read), see lib/services/ghfile.ts.
The customer app is served from public/downloads, not GitHub. Private = 2000 free Actions minutes a month: keep
scheduled workflows rare (whiten-cloud and smoke every 3 h exit in about a minute when there is nothing to do).

**Background jobs wake themselves (2026-11-13):** lib/scheduler.ts (started from instrumentation.ts, only on the real
server — not in CI, tests or builds) runs `runShopJobs` every 5 minutes and `runAiJobs` every 15
(lib/api/files.ts). GitHub's "hourly" market-research workflow really starts only 3–4 times a day, so it is just a
spare. A new scheduled job goes into `runShopJobs` with `P.timeJob(name, fn, { optional })` (lib/services/perf.ts:
optional jobs wait while the server is busy; every job's cost shows on Admin → সার্ভার ও ডাটাবেস).

Never ask the owner to open a terminal, SSH or the server for a normal change — that is what the pipeline is
for. Never change files on the server directly: the deploy then stops on purpose (so that work isn't lost) until it
is in git. Database layout changes need nothing extra: lib/db.ts migrates on start.
Only these need someone on the server itself (tell the owner plainly, don't improvise): a new or changed secret or
environment value (they live in `/etc/shobmilbe.env`, not in GitHub — e.g. ENCRYPTION_KEY, DATABASE_URL,
IMAGEKIT_*), nginx/Cloudflare/firewall changes, and the deploy script itself.
The country block (services/geolock.ts) only looks at web pages: it never blocks SSH, so it never blocks a deploy.

## One setup per service — never ask the owner to enter the same thing twice

The owner sets each outside service up **once**, in one admin page. Every feature — today's and any added later —
uses that one setup. Never add a second Gmail / App Password / SMS / API-key field for a new feature.

| Service | The one place it is set | Code every feature must use |
|---|---|---|
| Gmail (all e-mail: order news, customer sign-up codes, delete codes, password-reset links, security alerts, any future code or mail) | Admin → সেটিংস → **আমার নোটিফিকেশন** (`notify_email` + `gmail_app_password`) | `services/notify.ts` → `sendEmail(settings, subject, text, html, to)` |
| SMS (all SMS: checkout OTP, customer login codes, order SMS, any future code) | Admin → মার্কেটিং → কাস্টমারকে মেসেজ → **SMS** | `services/sms.ts` → `send(settings, phone, text, { kind })` |
| Telegram to the owner (order news, alerts — WhatsApp removed 2026-11-17, no free route worked) | bot: অটো মার্কেটিং → Telegram (`telegram_bot_token`); owner's chat: আমার নোটিফিকেশন (`tg_owner_chat`) | `services/notify.ts` → `sendTelegram(settings, text)` |
| Sentry (site error alerts) | আমার নোটিফিকেশন (`sentry_dsn`; `SENTRY_DSN` on the server wins if set) | `services/errors.ts` → `report(error, context)` |
| Offer / news e-mail to customers (campaigns, welcome, weekly, review, win-back) | Admin → মার্কেটিং → মেসেজ → **ইমেইল** (Brevo key, or the Gmail above — capped) | `services/mailer.ts` → `sendOne(settings, sub, {...})` — only to people on `email_subs` |

- A new feature that needs to send a code or a mail calls the function above. If the service isn't set up yet,
  the feature shows a link to that one page — it never shows its own credential form.
- `sendEmail` already retries with the older code saved on the customer-accounts page (`acct_gmail_password`)
  when Gmail refuses the main one, and promotes a code that works. Keep that behaviour.
- A new Google code is tested before it is saved (admin/notify.ts), so a wrong code never replaces a working one.

## Other standing rules from the owner
- Self-service first (owner, 2026-11-28): the owner will not always have an AI. Everything day-to-day (adding a phone,
  products, categories, prices, offers, limits, texts, on/off switches) must be doable from the admin by the owner alone —
  no number, list or rule the owner might want to change is fixed in code; give it a setting with a sensible default,
  a clear English label and a short how-to on the page. Only genuinely new features should need a programmer.
- Product prices: ৳0.50 – ৳2000 only (`util.priceProblem`). ৳10 or more = whole taka.
- Product cards (owner, 2026-10-20 and again 2026-10-22 — don't break it again): EVERY card looks the same, with
  "কার্টে যোগ করুন" + "এখনই কিনুন" — also pack products (adding puts the smallest pack in the cart; the cart/checkout
  switch packs) and products with colours/sizes (owner, 2026-10-22: the buttons put the first available colour/size —
  `first_variant`, smallest pack — straight in the cart; the cart and checkout have colour / size dropdowns next to the
  pack buttons, client/shop/cartpage.tsx VariantChoice). Never a different card button such as "অপশন বাছুন".
- Offer SMS (bulk) skip customers with `promo_sms = false` and stay within `sms_mkt_day` / `sms_mkt_month`, so the free SIM plan keeps room for checkout codes.
- Permanent deletes need the e-mailed delete code (`services/delcode.ts`).
- Roles (owner, 2026-10-22): owner / 👔 manager / staff. A manager has every staff permission without ticks
  (`staff.can`), never the owner's own things (`OWNER_ONLY`: `see_cost`, `owner` routes — buying prices and profit,
  staff, security, backups, recycle bin, notifications, purchase corrections). Keep `MANAGER_CAN` / `OWNER_KEEPS` in
  lib/models/staff.ts true when adding a page; a new owner-only page uses `perm: 'owner'`.
- Purchases and supplier payments can be corrected by the owner only (lib/admin/inventory.tsx purchaseEdit /
  paymentEdit → finance.editPurchase / editSupplierPayment): only the stock difference moves ("পারচেজ সংশোধন"),
  the buying price is worked out again, stock never below zero, every change is kept in `purchase_edits`.
- 📦 Packing costs (owner, 2026-10-23; lib/models/packing.ts, Admin → লাভ-ক্ষতি → প্যাকিং খরচ, owner only): things at cost
  per use (price ÷ parcels), sets (per piece or once per product line), set per product (else main product, else
  category / parent category) + one set per order (`packing_order_set`). Written into `order_packing` when an order goes
  to `shipped`/`delivered` (orders.setStatusTx, inside a SAVEPOINT — never blocks the status change); a thing linked to
  a shop product and used whole comes out of its stock. Returned parcel with good packing → "reused" (cost out, stock
  back). Profit & loss subtracts `packing.cost`.
- Admin menu: related small pages are tabs (`TABS` in lib/admin/layout.tsx), not new menu lines.
- The camera face check was removed on purpose; only the fingerprint / passkey login lock stays.
- 📱 Android app releases (owner, 2026-10-20 — never ask the owner again): every change to the customer app that customers
  should get MUST raise `appVersionCode` and `appVersionName` in android/gradle.properties AND set the same version in
  lib/app-release.ts and client/app-release.ts (tests/app-release.test.ts fails otherwise). The "android" workflow then
  signs both apps with the owner's key (repository secrets ANDROID_KEYSTORE_B64 + ANDROID_KEY_PASS) and publishes them
  itself (android/publish.sh): the customer app becomes the latest GitHub release `app-v<version>` (file `shobmilbe.apk`)
  that the shop's download button opens (/app → /app/download → …/releases/latest/download/shobmilbe.apk), older customer
  releases are deleted; the admin app is a private draft release `admin-v<version>`. Older apps then show "নতুন সংস্করণ
  এসেছে" (client/shop/appinvite.tsx) and /app says so. Check the workflow's "Sign and publish" step after merging; if it
  warns that the key is missing, tell the owner. Never put the key or its password in the repository (it is public).
  The APK is served by GitHub, not by the web host, so it keeps working whatever the web host is (the repo must
  stay public for that link; if it ever goes private, move the file to the new host first).
  ⚠️ As of 2026-10-20 the owner chose NOT to put the key in the secrets, so the workflow only warns and nothing is
  published there. Until that changes, the app is served from the shop itself: the signed file is
  public/downloads/shobmilbe-v<version>.apk and lib/app-release.ts `file` points to it. For a new version: ask the
  owner for shobmilbe-release-2026.jks + its password note, sign the workflow's unsigned APK (android-builds branch)
  with apksigner, put the new file in public/downloads/ and DELETE the old one, update both app-release.ts files, and
  hand the signed admin APK to the owner. Delete your copies of the key afterwards. (A session cannot set repository
  secrets or create GitHub releases itself.)
- Automatic SEO (`services/autoseo.ts`) only fills EMPTY fields, never overwrites or re-adds what the owner wrote or removed,
  logs every change for undo; the auto description is made at page view and never saved over the owner's text.
- Admin script rule (2026-10-17): admin pages run only scripts that carry the page nonce. Every inline `<script>` in an
  admin template is written `<script nonce="${cspNonce()}">` (from `lib/security`), no `onclick="…"`-style handlers and no
  `javascript:` links — use `data-print` / `data-autosubmit` / `data-back` (client/admin/page-actions.ts) or client/admin.
  `tests/admin-scripts.test.ts` fails otherwise. Blocked scripts show up on Admin → সার্ভার ও ডাটাবেস (error list).
- Tests (2026-10-17): every change must pass `.github/workflows/tests.yml` (typecheck + `npm test` + build) before it
  goes to main — main only goes live after they pass (deploy.yml waits for them). New money, OTP, order or security code gets a test in `tests/`. Database tests (`*.db.test.ts`) run only on
  `TEST_DATABASE_URL` (a throw-away Postgres) and refuse any address that is not this computer's own throw-away database. SMS in tests goes through
  `sms.setFakeSender`. SMS ways offered (owner, 2026-11-28 — only these two, everything else removed): `ownapp` = the shop's OWN SMS app
  (android-sms/, services/smsgw.ts, /api/smsgw/*: the owner's phone takes each SMS straight from the shop via
  sms_outbox, paired with a 6-digit admin code; up to 10 phones (`MAX_PHONES`) — the owner picks the ⭐ main one, a backup takes an SMS
  the main phone hasn't taken within 8 s or at once while it is away, and retries once what a phone failed) — the main way; `bulksmsbd` — emergency spare. The old SMS Gate
  (sms-gate.app) and textbee are gone; a saved old value counts as `ownapp`. Tests use one of the two. New app
  version: see android-sms/README.md (owner's key).
- The database certificate is checked against DATABASE_CA_CERT when that is set on the server (lib/pg.ts); if a check
  ever fails the shop keeps running encrypted-unchecked and the owner is e-mailed — never remove that net.

## ⚛️ React + Next.js (2026-10-18: the whole site)
- Every shop and admin page is React. Pages and their pieces live in `components/` (hand-written: Pages, Complaint,
  Account, the page frames) and `lib/views/*.tsx`, `lib/admin/*.tsx`, `lib/shop/*.tsx` (React components and functions
  that return JSX). There are no html`…` templates, no toHtml wrapper and no attribute snippets any more
  (tests/admin-scripts.test.ts stops them coming back).
- A piece stays React all the way. HTML text is made only where text is really needed, with `renderHtml(piece)` from
  lib/react/html: every shop page (lib/site.ts and the customer forms — finished HTML, see below; their frames are
  text on purpose — React 19 would reorder the head), the print pages (invoice, checklist, labels, memo, VAT: text frame + `${htmlValue(x)}` for each value), the
  product cards the shop's API sends as HTML. renderHtml needs lib/react/render's `loadRenderer()` (Next.js refuses
  react-dom/server imported up front; route handlers load it lazily). Never write a piece into text with String(x),
  `${x}` or x + '' — that is "[object Object]"; tests run with SM_STRICT_PIECES=throw and the parity run with =1, so it
  is caught and named (SM_PIECE_AS_TEXT).
- Values whose type isn't known (database rows, settings) are shown with `<Val v={x}/>` (text escaped; the shop's own
  ready-made HTML — `raw(…)`, a `Raw` — as HTML) and put into attributes with `attrValue(x)`. Known text, numbers and
  pieces go in directly: `{x}`. Ready-made HTML strings (owner-written content, the shop's own markup) go in as
  `<RawHtml html={…}/>`.
- Form fields stay the visitor's to change: a box ticked from the start is `defaultChecked`, a filled box
  `defaultValue` (React holds a `checked` / `value` field fixed once it takes the page over). ui.input / ui.textarea /
  ui.select take HTML-style attributes ({ maxlength, class, required }) and make React props of them.
- tests/golden holds pages as they were before they moved to React; tests/react-views.test.ts and tests/chrome.test.ts
  keep them identical. Every push to the `nextjs-migration` branch runs tools/parity: all ~577 pages of a seeded shop
  compared with main (0 differences), the same actions on both (orders, uploads, every admin form — must be identical),
  a real browser (no script errors, React takes over without hydration trouble, shop.js / admin.js start, every box
  can be ticked and unticked and every text box typed in) — only then merge to main. A change that is meant to change a
  page shows up there as exactly that difference; say so when merging.
- ⚡ Shop pages are finished HTML (owner, 2026-12-05 — smaller, faster pages): there are NO Next.js shop pages.
  proxy.ts lets every shop address through to lib/site.ts (the fallback rewrite in next.config.ts → app/api/site),
  which runs the shop's front gate (blocked IPs, hacking checks, country lock, blocked bots), draws the page on the
  server with the shop's React pieces inside lib/views/layout.tsx (head tags + components/shop/chrome) and sends it as
  one HTML page with the security headers. The visitor's phone gets no React, no Next.js scripts and no second copy
  of the page (the React data a Next.js page carries was 60 % of the home page). Never add a page.tsx under
  app/(shop) — tests/routes.test.ts fails. A missing item is the resolver's `{ kind: 'notFound' }` (the shop's real 404).
- A page is drawn by one function (lib/shop/router.tsx: home, lists, categories, brands, products; lib/shop/more.tsx:
  live, cart, wishlist, compare, checkout, kits, lessons, tools, landing pages, order pages; lib/shop/blog.tsx:
  articles; lib/shop/forms.tsx: account, complaint, return, gift card) — change it there, once.
  The customer forms (account, own-order cancel/edit, complaint, /track, return, gift card) are route handlers:
  lib/shopx.tsx has one handler per form, lib/next/shop-form.ts (`formRoute`) runs the gate and draws the pages.
  proxy.ts sends every request for those addresses (opening the page too) to its /api/forms/… route
  (`formRouteFor` in lib/next/routes.ts); /account/… and /order/<code>/cancel|edit are app/(shop)/…/route.ts.
- The browser code is TypeScript in `client/` (2026-10-18: no hand-written .js files anywhere): `client/shop` (cart,
  checkout, OTP, gallery, live scores, search …), `client/i18n` (বাংলা ⇄ English), `client/admin` (menus, uploads,
  pickers, handover, POS, stock scan, import, login lock …), `client/sw` (the two service workers). `npm run build:client`
  (part of `npm run build`, `npm run dev`) compiles it to `public/js/**` and `public/sw.js` / `public/admin-sw.js` —
  generated, not kept in git. Pages load them with `<script type="module" src="/js/<part>/<file>.js">`.
  Changes to the page are made with JSX (`client/jsx.ts`: `<div>{text}</div>` makes real DOM nodes, text is never
  HTML) and `paint(el, …)` — never innerHTML strings; ready-made HTML from the shop's own API goes through
  `serverHtml()`. tests/client.test.ts keeps it that way. On the shop's pages (no React) they start at once; on an
  admin page after React has taken it over (`whenReady` in client/dom.ts, components/admin/Hydrated.tsx). The district list loads by itself where an
  address form is (`loadGeo`, client/geo-data.ts — the same data as lib/data/bd-geo.json).
- The only scripts inside a page are the tiny boot scripts that must run before it is drawn (lib/boot-scripts.ts:
  language, side menu, Tawk) and the country-lock checks (services/geolock.ts) — modern JavaScript, tested to parse.
- Admin in Next.js: every admin GET page is drawn by app/(admin)/admin/[[...path]] — lib/next/admin.ts runs the
  admin's own handler (lib/admin) with `drawPage` catching the page's pieces, and the React frame (AdminBody /
  AdminBare in lib/admin/layout.tsx; tests/admin-frame.test.ts) draws them. proxy.ts makes the nonce and the script
  rule (lib/security adminHeaders) and runs the admin's front checks (lib/gate.ts adminGateOk). Forms (POST),
  /admin/api, files and exports go to app/api/admin (lib/next/admin-route.ts; `ADMIN_SITE` in lib/next/routes.ts);
  a handler that answers with anything but a page is sent there too (?__site=1). After adding or changing an admin route run
  `npx tsx tools/gen-admin-routes.ts` (lib/next/admin-routes.ts; tests/routes.test.ts checks it).
- Shop APIs, pictures, robots/sitemap/feeds, e-mail counters, payments, webhooks and the scheduled jobs are Next.js
  route handlers (app/api/…, app/media, app/pay, app/webhook …) with their code in lib/api/*.ts; `apiRoute()`
  (lib/next/api.ts) runs the shop's gate first (`{ bots: false }` for pictures and robots.txt). A method or address a
  route doesn't handle goes to lib/site.ts (`otherMethods` / `toSite`), so its answer stays exactly the same.
- lib/site.ts (app/api/site → siteAnswer(Request) → Response) answers every shop page (above), the shop's own 404 /
  redirect answers, a page switched off, the country-lock page, verification files and methods a route doesn't take. The admin's forms
  and files: lib/next/admin-route.ts (app/api/admin). The customer forms: lib/shopx.tsx. All of them share
  lib/next/answers.ts (the request as the shop reads it, send/json/redirect, the fixed pages). Handlers answer through
  ctx.send(status, body, type?, headers?) / ctx.json(status, data) / ctx.redirect(to) and, for a file,
  ctx.reply.answer(status, headers, body) (lib/reply.ts → a Web Response). There is no Node req/res anywhere:
  ctx.req is a plain object (headers, url, method, socket.remoteAddress, the body text).
- E-mails are drawn with React too (lib/emails.tsx: the offer mail, new order, delete code, account code, plain alerts)
  and turned into HTML only when sent (`emailHtml`). A mail sent without its own HTML gets its text as a simple HTML mail.
  The only hand-written HTML left is the handful of fixed emergency pages (database down, too many requests, country
  closed, blocked visitor) that must still answer when nothing else works.
- Database rows have types: lib/data/rows.ts (one per table, made by `npx tsx tools/gen-row-types.ts` from the layout in
  lib/db.ts; tests/row-types.test.ts checks it). Read rows through them: `db.q<OrdersRow>(…)`, `OrdersRow & { extra: number }`
  for joined or computed columns. Run the generator after changing the database layout.
- Database: only a dropped connection is retried (lib/pg isConnectionError); an order is retried on a deadlock (db.txRetry).
  Tests run one file at a time (`--test-concurrency=1`): the database tests share one throw-away database.

## 🔒 Neutral names (owner, 2026-12-05)
- Never write the name of another shop, an outside design reference or an old host in code, comments, tests,
  commit messages or the database. Where an example is needed use a neutral one (xyzshop.com, XYZ).
- Where a product was imported from is kept only as a neutral code (lib/services/srcref.ts: "src-…#…", own
  suppliers "own-…"); compare and group with neutralRef / neutralHost, show with sourceLabel.
- Location headers are read only through lib/geo-headers.ts (x-geo-* set by nginx, Cloudflare's cf-* as a spare).
