// Database core: query helpers, schema + migrations, settings, activity log.
import * as security from './security';
import * as crypto from 'node:crypto';
import * as pg from './pg';
import { memo } from './cache';
import { slugify, randomCode } from './util';
import type { DbRow, Param, Tx } from './pg';
import type { Settings } from './types';
import * as $services_autocat from './services/autocat';
import * as $services_uiswitch from './services/uiswitch';
import { bnTitle } from './services/bntitle';

/** All rows of a query. */
const q = async <R extends DbRow = DbRow>(sql: string, params: Param[] = []): Promise<R[]> => (await pg.query(sql, params)).rows as R[];
/** The first row of a query, or null. */
const one = async <R extends DbRow = DbRow>(sql: string, params: Param[] = []): Promise<R | null> => ((await pg.query(sql, params)).rows[0] as R | undefined) || null;
const tx = <T>(fn: (t: Tx) => Promise<T>): Promise<T> => pg.transaction(fn);
/** A transaction tried again (up to 3 times) when Postgres had to stop it to break a deadlock with another one
 *  running at the same moment (two orders taking the same products' stock on two servers). Nothing is half-saved:
 *  each try starts over from BEGIN. */
async function txRetry<T>(fn: (t: Tx) => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await tx(fn);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (i >= tries || (code !== '40P01' && code !== '40001')) throw e;
      await new Promise((r) => setTimeout(r, 40 * i + Math.random() * 80));
    }
  }
}

// ---------------------------------------------------------------------------
// Schema. BASE is the original v1 schema (kept so old databases line up);
// MIGRATIONS run once each, in order, and are recorded in settings.schema_version.
// ---------------------------------------------------------------------------
const BASE = `
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text);
CREATE TABLE IF NOT EXISTS categories (
  id serial PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL, icon text DEFAULT '📦', sort int DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products (
  id serial PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL,
  category_id int REFERENCES categories(id) ON DELETE SET NULL,
  price int NOT NULL DEFAULT 0, old_price int, stock int NOT NULL DEFAULT 0, description text DEFAULT '',
  emoji text DEFAULT '📦', image text, featured boolean DEFAULT false, active boolean DEFAULT true,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS orders (
  id serial PRIMARY KEY, code text UNIQUE NOT NULL, customer_name text NOT NULL, phone text NOT NULL,
  address text NOT NULL, area text NOT NULL, note text DEFAULT '', subtotal int NOT NULL, delivery int NOT NULL,
  total int NOT NULL, payment text DEFAULT 'cod', status text DEFAULT 'pending',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS order_items (
  id serial PRIMARY KEY, order_id int REFERENCES orders(id) ON DELETE CASCADE, product_id int,
  name text NOT NULL, price int NOT NULL, qty int NOT NULL
);
CREATE INDEX IF NOT EXISTS products_category_idx ON products(category_id);
CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC);
`;

const MIGRATIONS = [
  // 1 — the big admin upgrade
  `
CREATE TABLE IF NOT EXISTS staff (
  id serial PRIMARY KEY, name text NOT NULL, username text UNIQUE NOT NULL, phone text DEFAULT '', email text DEFAULT '',
  password text NOT NULL, role text NOT NULL DEFAULT 'staff', permissions jsonb NOT NULL DEFAULT '[]',
  active boolean DEFAULT true, note text DEFAULT '', last_login timestamptz, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS activity_log (
  id bigserial PRIMARY KEY, staff_id int, action text NOT NULL, entity text DEFAULT '', entity_id int,
  detail text DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_created_idx ON activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS activity_entity_idx ON activity_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS activity_staff_idx ON activity_log(staff_id, created_at DESC);

CREATE TABLE IF NOT EXISTS media (
  id serial PRIMARY KEY, mime text NOT NULL, data bytea NOT NULL, thumb bytea, width int, height int,
  owner_type text, owner_id int, sort int DEFAULT 0, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_owner_idx ON media(owner_type, owner_id, sort);

ALTER TABLE categories ADD COLUMN IF NOT EXISTS image_id int;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS active boolean DEFAULT true;

ALTER TABLE products ADD COLUMN IF NOT EXISTS sku text DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS short_description text DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_price int DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS youtube_url text DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS product_type text DEFAULT 'single';
ALTER TABLE products ADD COLUMN IF NOT EXISTS image_id int;
ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_title text DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_description text DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS low_stock int DEFAULT 3;
ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_g int DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS unit text DEFAULT 'পিস';
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand text DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS sold_count int DEFAULT 0;
CREATE INDEX IF NOT EXISTS products_sku_idx ON products(sku);

CREATE TABLE IF NOT EXISTS bundle_items (
  id serial PRIMARY KEY, bundle_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, qty int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS bundle_items_bundle_idx ON bundle_items(bundle_id);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS email text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS district text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS thana text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount int DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status text DEFAULT 'unpaid';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_amount int DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS transaction_id text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_number text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS consignment_id text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_code text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_status text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_sent_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS admin_note text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ip text DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source text DEFAULT 'web';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by int;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_id int;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cost_total int DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
CREATE INDEX IF NOT EXISTS orders_phone_idx ON orders(phone);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status);

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS sku text DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost int DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS components jsonb;
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items(order_id);
CREATE INDEX IF NOT EXISTS order_items_product_idx ON order_items(product_id);

CREATE TABLE IF NOT EXISTS customers (
  id serial PRIMARY KEY, name text NOT NULL DEFAULT '', phone text UNIQUE NOT NULL, email text DEFAULT '',
  address text DEFAULT '', district text DEFAULT '', thana text DEFAULT '', note text DEFAULT '',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS blocklist (
  id serial PRIMARY KEY, kind text NOT NULL, value text NOT NULL, reason text DEFAULT '',
  created_by int, created_at timestamptz DEFAULT now(), UNIQUE(kind, value)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id serial PRIMARY KEY, name text NOT NULL, company text DEFAULT '', phone text DEFAULT '', email text DEFAULT '',
  address text DEFAULT '', note text DEFAULT '', opening_due int DEFAULT 0, active boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS purchases (
  id serial PRIMARY KEY, code text UNIQUE NOT NULL, supplier_id int REFERENCES suppliers(id) ON DELETE SET NULL,
  purchase_date date NOT NULL DEFAULT CURRENT_DATE, status text NOT NULL DEFAULT 'received',
  subtotal int NOT NULL DEFAULT 0, discount int NOT NULL DEFAULT 0, shipping int NOT NULL DEFAULT 0,
  other_cost int NOT NULL DEFAULT 0, vat int NOT NULL DEFAULT 0, total int NOT NULL DEFAULT 0,
  note text DEFAULT '', created_by int, received_at timestamptz, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS purchase_items (
  id serial PRIMARY KEY, purchase_id int NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id int REFERENCES products(id) ON DELETE SET NULL, name text NOT NULL, qty int NOT NULL, unit_cost int NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id bigserial PRIMARY KEY, product_id int NOT NULL, change int NOT NULL, balance int, reason text NOT NULL,
  ref_type text DEFAULT '', ref_id int, note text DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements(product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS accounts (
  id serial PRIMARY KEY, name text NOT NULL, type text NOT NULL DEFAULT 'cash', details text DEFAULT '',
  opening_balance int NOT NULL DEFAULT 0, active boolean DEFAULT true, sort int DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transactions (
  id serial PRIMARY KEY, tx_date date NOT NULL DEFAULT CURRENT_DATE, type text NOT NULL, category text DEFAULT '',
  amount int NOT NULL, account_id int REFERENCES accounts(id) ON DELETE SET NULL,
  to_account_id int REFERENCES accounts(id) ON DELETE SET NULL,
  supplier_id int, order_id int, purchase_id int, vat int NOT NULL DEFAULT 0, note text DEFAULT '',
  created_by int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transactions_date_idx ON transactions(tx_date DESC);

CREATE TABLE IF NOT EXISTS coupons (
  id serial PRIMARY KEY, code text UNIQUE NOT NULL, type text NOT NULL DEFAULT 'percent', value int NOT NULL DEFAULT 0,
  min_order int NOT NULL DEFAULT 0, max_discount int NOT NULL DEFAULT 0, starts_on date, ends_on date,
  usage_limit int NOT NULL DEFAULT 0, used_count int NOT NULL DEFAULT 0, per_phone int NOT NULL DEFAULT 0,
  active boolean DEFAULT true, note text DEFAULT '', created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS blog_categories (
  id serial PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL, sort int DEFAULT 0
);
CREATE TABLE IF NOT EXISTS blog_posts (
  id serial PRIMARY KEY, title text NOT NULL, slug text UNIQUE NOT NULL,
  category_id int REFERENCES blog_categories(id) ON DELETE SET NULL, excerpt text DEFAULT '', content text DEFAULT '',
  cover_id int, status text NOT NULL DEFAULT 'draft', published_at timestamptz, seo_title text DEFAULT '',
  seo_description text DEFAULT '', author_id int, views int DEFAULT 0,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pages (
  id serial PRIMARY KEY, title text NOT NULL, slug text UNIQUE NOT NULL, content text DEFAULT '',
  in_footer boolean DEFAULT true, active boolean DEFAULT true, sort int DEFAULT 0, updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS banners (
  id serial PRIMARY KEY, image_id int, title text DEFAULT '', subtitle text DEFAULT '', link text DEFAULT '',
  button text DEFAULT '', placement text NOT NULL DEFAULT 'slider', sort int DEFAULT 0, active boolean DEFAULT true
);
CREATE TABLE IF NOT EXISTS payments (
  id serial PRIMARY KEY, order_id int REFERENCES orders(id) ON DELETE CASCADE, method text NOT NULL,
  amount int NOT NULL, status text NOT NULL DEFAULT 'initiated', gateway_ref text DEFAULT '', trx_id text DEFAULT '',
  raw jsonb, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_ref_idx ON payments(gateway_ref);
CREATE TABLE IF NOT EXISTS integration_logs (
  id bigserial PRIMARY KEY, service text NOT NULL, action text NOT NULL, ok boolean NOT NULL, message text DEFAULT '',
  ref text DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS integration_logs_created_idx ON integration_logs(created_at DESC);
`,
  // 2 — product SEO keywords + visitor analytics
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_keywords text DEFAULT '';

CREATE TABLE IF NOT EXISTS visitors (
  id text PRIMARY KEY, first_seen timestamptz DEFAULT now(), last_seen timestamptz DEFAULT now(),
  visits int NOT NULL DEFAULT 0, pageviews int NOT NULL DEFAULT 0, orders int NOT NULL DEFAULT 0,
  name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS visitors_last_idx ON visitors(last_seen);
CREATE TABLE IF NOT EXISTS visit_sessions (
  id text PRIMARY KEY, visitor_id text NOT NULL, started_at timestamptz DEFAULT now(), last_seen timestamptz DEFAULT now(),
  duration int NOT NULL DEFAULT 0, pageviews int NOT NULL DEFAULT 0, is_new boolean DEFAULT false,
  ip text DEFAULT '', country text DEFAULT '', region text DEFAULT '', city text DEFAULT '',
  device text DEFAULT '', os text DEFAULT '', browser text DEFAULT '', screen text DEFAULT '', lang text DEFAULT '',
  referrer text DEFAULT '', ref_host text DEFAULT '', source text DEFAULT '', medium text DEFAULT '', campaign text DEFAULT '',
  landing text DEFAULT '', exit_path text DEFAULT '', order_code text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS visit_sessions_started_idx ON visit_sessions(started_at DESC);
CREATE INDEX IF NOT EXISTS visit_sessions_last_idx ON visit_sessions(last_seen DESC);
CREATE INDEX IF NOT EXISTS visit_sessions_visitor_idx ON visit_sessions(visitor_id, started_at DESC);
CREATE TABLE IF NOT EXISTS page_views (
  id bigserial PRIMARY KEY, session_id text NOT NULL, visitor_id text NOT NULL, path text NOT NULL, title text DEFAULT '',
  product_id int, duration int NOT NULL DEFAULT 0, scroll int NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS page_views_created_idx ON page_views(created_at DESC);
CREATE INDEX IF NOT EXISTS page_views_session_idx ON page_views(session_id, id);
CREATE INDEX IF NOT EXISTS page_views_product_idx ON page_views(product_id, created_at) WHERE product_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS visit_events (
  id bigserial PRIMARY KEY, session_id text NOT NULL, visitor_id text NOT NULL, event text NOT NULL, label text DEFAULT '',
  ref text DEFAULT '', value int NOT NULL DEFAULT 0, path text DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visit_events_created_idx ON visit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS visit_events_session_idx ON visit_events(session_id, event);
`,
  // 3 — which live-score competitions visitors click on most
  `
CREATE TABLE IF NOT EXISTS live_clicks (
  day date NOT NULL, sport text NOT NULL, cat text NOT NULL, n int NOT NULL DEFAULT 0,
  PRIMARY KEY (day, sport, cat)
);
`,
  // 4 — attack limits (login guessing, order spam) shared by every server instance
  `
CREATE TABLE IF NOT EXISTS rate_limits (
  k text PRIMARY KEY, n int NOT NULL DEFAULT 0, reset_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits(reset_at);
`,
  // 5 — duplicate product guard: image fingerprints + "publish anyway" switch
  `
ALTER TABLE media ADD COLUMN IF NOT EXISTS sha text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS phash text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS phash_m text;
CREATE INDEX IF NOT EXISTS media_sha_idx ON media(sha) WHERE sha IS NOT NULL;
UPDATE media SET sha = encode(sha256(data), 'hex') WHERE sha IS NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS allow_duplicate boolean DEFAULT false;
`,
  // 6 — prices in paisa (৳0.25, ৳0.50 …): every money column keeps 2 decimals
  `
ALTER TABLE products ALTER COLUMN price TYPE numeric(14,2);
ALTER TABLE products ALTER COLUMN old_price TYPE numeric(14,2);
ALTER TABLE products ALTER COLUMN cost_price TYPE numeric(14,2);
ALTER TABLE orders ALTER COLUMN subtotal TYPE numeric(14,2);
ALTER TABLE orders ALTER COLUMN delivery TYPE numeric(14,2);
ALTER TABLE orders ALTER COLUMN total TYPE numeric(14,2);
ALTER TABLE orders ALTER COLUMN discount TYPE numeric(14,2);
ALTER TABLE orders ALTER COLUMN paid_amount TYPE numeric(14,2);
ALTER TABLE orders ALTER COLUMN cost_total TYPE numeric(14,2);
ALTER TABLE order_items ALTER COLUMN price TYPE numeric(14,2);
ALTER TABLE order_items ALTER COLUMN cost TYPE numeric(14,2);
ALTER TABLE purchases ALTER COLUMN subtotal TYPE numeric(14,2);
ALTER TABLE purchases ALTER COLUMN discount TYPE numeric(14,2);
ALTER TABLE purchases ALTER COLUMN shipping TYPE numeric(14,2);
ALTER TABLE purchases ALTER COLUMN other_cost TYPE numeric(14,2);
ALTER TABLE purchases ALTER COLUMN vat TYPE numeric(14,2);
ALTER TABLE purchases ALTER COLUMN total TYPE numeric(14,2);
ALTER TABLE purchase_items ALTER COLUMN unit_cost TYPE numeric(14,2);
ALTER TABLE transactions ALTER COLUMN amount TYPE numeric(14,2);
ALTER TABLE transactions ALTER COLUMN vat TYPE numeric(14,2);
ALTER TABLE payments ALTER COLUMN amount TYPE numeric(14,2);
ALTER TABLE suppliers ALTER COLUMN opening_due TYPE numeric(14,2);
ALTER TABLE accounts ALTER COLUMN opening_balance TYPE numeric(14,2);
`,
  // 7 — product import (where a product was copied from) + automatic SKU numbers
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS import_ref text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS products_import_ref_uq ON products(import_ref) WHERE import_ref <> '';
`,
  // 8 — watermark: a marked copy of each product picture (shown only on the product page's big picture)
  `
ALTER TABLE media ADD COLUMN IF NOT EXISTS wm bytea;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wm_ver text;
`,
  // 9 — sub-categories (a category can sit inside another one, any depth)
  `
ALTER TABLE categories ADD COLUMN IF NOT EXISTS parent_id int REFERENCES categories(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories(parent_id);
`,
  // 10 — market research (owner only): other shops' products, prices and popularity
  `
CREATE TABLE IF NOT EXISTS research_sources (
  id serial PRIMARY KEY, url text UNIQUE NOT NULL, name text NOT NULL DEFAULT '', kind text NOT NULL, segment text NOT NULL DEFAULT 'other',
  active boolean NOT NULL DEFAULT true, last_run timestamptz, last_ok timestamptz, last_error text NOT NULL DEFAULT '',
  items int NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS research_items (
  id bigserial PRIMARY KEY, source_id int NOT NULL REFERENCES research_sources(id) ON DELETE CASCADE, ext_id text NOT NULL,
  title text NOT NULL, url text NOT NULL DEFAULT '', image text NOT NULL DEFAULT '', category text NOT NULL DEFAULT '',
  price numeric(14,2), regular_price numeric(14,2), prev_price numeric(14,2), price_changed_at timestamptz,
  in_stock boolean, sold_out_count int NOT NULL DEFAULT 0, rank int, rank_ref int, rank_ref_at timestamptz, best_rank int,
  rating numeric(3,2), reviews int NOT NULL DEFAULT 0,
  first_seen timestamptz DEFAULT now(), last_seen timestamptz DEFAULT now(), UNIQUE(source_id, ext_id)
);
CREATE INDEX IF NOT EXISTS research_items_seen_idx ON research_items(last_seen DESC);
CREATE TABLE IF NOT EXISTS research_hosts (host text PRIMARY KEY, robots text NOT NULL DEFAULT '', fetched_at timestamptz NOT NULL DEFAULT now());
`,
  // 11 — new home page layout (rows that slide, category rows, best sellers, most viewed …)
  `SELECT 1;`,
  // 12 — recycle bin: everything deleted in the admin waits here until the owner deletes it for good
  `
CREATE TABLE IF NOT EXISTS trash (
  id bigserial PRIMARY KEY, kind text NOT NULL, ref_id int, name text NOT NULL DEFAULT '', data jsonb NOT NULL,
  media int[] NOT NULL DEFAULT '{}', deleted_by int, deleted_by_name text NOT NULL DEFAULT '', from_path text NOT NULL DEFAULT '',
  ip text NOT NULL DEFAULT '', deleted_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trash_deleted_idx ON trash(deleted_at DESC);
CREATE INDEX IF NOT EXISTS trash_kind_idx ON trash(kind);
`,
  // 13 — two more main categories
  `
INSERT INTO categories(name, slug, icon, sort, active, parent_id)
  SELECT 'প্যাকেজিং ম্যাটেরিয়ালস', 'packaging', '📦', coalesce((SELECT max(sort) FROM categories WHERE parent_id IS NULL), 0) + 1, true, NULL
  WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug='packaging');
INSERT INTO categories(name, slug, icon, sort, active, parent_id)
  SELECT 'ডিজিটাল প্রোডাক্ট', 'digital-products', '💾', coalesce((SELECT max(sort) FROM categories WHERE parent_id IS NULL), 0) + 1, true, NULL
  WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug='digital-products');
`,
  // 14 — owner login lock: passkeys (fingerprint / Windows Hello / phone) and face check
  `
CREATE TABLE IF NOT EXISTS owner_passkeys (
  id serial PRIMARY KEY, staff_id int NOT NULL, cred_id text NOT NULL UNIQUE, public_key text NOT NULL, alg int NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0, rp_id text NOT NULL, name text NOT NULL DEFAULT '', transports text NOT NULL DEFAULT '',
  created_at timestamptz DEFAULT now(), last_used timestamptz
);
CREATE TABLE IF NOT EXISTS owner_faces (
  id serial PRIMARY KEY, staff_id int NOT NULL, photo text NOT NULL, descriptor text NOT NULL, source text NOT NULL DEFAULT 'upload',
  created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS login_lock_codes (
  hash text PRIMARY KEY, staff_id int NOT NULL, expires_at timestamptz NOT NULL
);
`,
  // 15 — phone notifications (web push) and the owner's emergency recovery codes
  `
CREATE TABLE IF NOT EXISTS push_subs (
  id serial PRIMARY KEY, staff_id int NOT NULL, endpoint text NOT NULL UNIQUE, p256dh text NOT NULL, auth text NOT NULL,
  device text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now(), last_ok timestamptz, fails int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS recovery_codes (
  id serial PRIMARY KEY, hash text NOT NULL UNIQUE, used_at timestamptz, created_at timestamptz DEFAULT now()
);
`,
  // 16 — English version of the shop: translations of what the owner wrote (product names, descriptions…)
  `
CREATE TABLE IF NOT EXISTS translations (
  id serial PRIMARY KEY, hash text NOT NULL UNIQUE, src text NOT NULL, en text NOT NULL DEFAULT '',
  origin text NOT NULL DEFAULT 'auto', hits int NOT NULL DEFAULT 0,
  last_seen timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS translations_seen_idx ON translations(last_seen DESC);
`,
  // 17 — market research reads any shop page by page (sitemap → category pages → product pages); more shops
  `
ALTER TABLE research_sources ADD COLUMN IF NOT EXISTS seeded_at timestamptz;
CREATE TABLE IF NOT EXISTS research_queue (
  source_id int NOT NULL REFERENCES research_sources(id) ON DELETE CASCADE, url text NOT NULL,
  kind text NOT NULL DEFAULT 'page', depth int NOT NULL DEFAULT 1, lastmod timestamptz, pos int, rank_hint int,
  checked_at timestamptz, is_product boolean, fails int NOT NULL DEFAULT 0, added_at timestamptz DEFAULT now(),
  PRIMARY KEY (source_id, url)
);
CREATE INDEX IF NOT EXISTS research_queue_todo_idx ON research_queue(source_id, checked_at NULLS FIRST);
`,
  // 18 — visitor analytics: phone brand & model, browser time zone, VPN / abroad flag
  `
ALTER TABLE visit_sessions ADD COLUMN IF NOT EXISTS brand text NOT NULL DEFAULT '';
ALTER TABLE visit_sessions ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '';
ALTER TABLE visit_sessions ADD COLUMN IF NOT EXISTS tz text NOT NULL DEFAULT '';
ALTER TABLE visit_sessions ADD COLUMN IF NOT EXISTS net text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS visit_sessions_net_idx ON visit_sessions(net) WHERE net <> '';
`,
  // 19 — incomplete orders (phone typed at checkout, order not finished) and the security watch (attack attempts per IP)
  `
CREATE TABLE IF NOT EXISTS checkout_drafts (
  id text PRIMARY KEY, visitor_id text NOT NULL DEFAULT '', session_id text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '', phone text NOT NULL, district text NOT NULL DEFAULT '', thana text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '', note text NOT NULL DEFAULT '', items jsonb NOT NULL DEFAULT '[]', subtotal int NOT NULL DEFAULT 0,
  ip text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'open', order_code text NOT NULL DEFAULT '', admin_note text NOT NULL DEFAULT '',
  called_by int, called_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkout_drafts_status_idx ON checkout_drafts(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS checkout_drafts_phone_idx ON checkout_drafts(phone);
CREATE TABLE IF NOT EXISTS security_events (
  id bigserial PRIMARY KEY, ip text NOT NULL, kind text NOT NULL, detail text NOT NULL DEFAULT '', path text NOT NULL DEFAULT '',
  ua text NOT NULL DEFAULT '', country text NOT NULL DEFAULT '', city text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_events_ip_idx ON security_events(ip, created_at DESC);
CREATE INDEX IF NOT EXISTS security_events_time_idx ON security_events(created_at DESC);
ALTER TABLE blocklist ADD COLUMN IF NOT EXISTS expires_at timestamptz;
`,
  // 20 — admin security: real login sessions (see / log out each device), login history, two-step login codes for staff
  `
CREATE TABLE IF NOT EXISTS admin_sessions (
  id text PRIMARY KEY, staff_id int NOT NULL, verified boolean NOT NULL DEFAULT false,
  ip text NOT NULL DEFAULT '', ua text NOT NULL DEFAULT '', device text NOT NULL DEFAULT '', place text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  revoked_at timestamptz, revoked_why text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS admin_sessions_staff_idx ON admin_sessions(staff_id, last_seen DESC);
CREATE TABLE IF NOT EXISTS login_history (
  id bigserial PRIMARY KEY, staff_id int, login text NOT NULL DEFAULT '', event text NOT NULL, ok boolean NOT NULL DEFAULT false,
  ip text NOT NULL DEFAULT '', device text NOT NULL DEFAULT '', place text NOT NULL DEFAULT '', detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_history_time_idx ON login_history(created_at DESC);
CREATE INDEX IF NOT EXISTS login_history_staff_idx ON login_history(staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS login_history_ip_idx ON login_history(ip, created_at DESC);
ALTER TABLE staff ADD COLUMN IF NOT EXISTS totp_secret text NOT NULL DEFAULT '';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS totp_on boolean NOT NULL DEFAULT false;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS totp_last_step bigint NOT NULL DEFAULT 0;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
`,
  // 21 — products: brands, model / part number, specifications table, "new" tag; category SEO & banner;
  //      old links keep working after a link change; stock: damaged goods kept apart, usual supplier
  `
CREATE TABLE IF NOT EXISTS brands (
  id serial PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL, logo_id int, description text NOT NULL DEFAULT '',
  seo_title text NOT NULL DEFAULT '', seo_description text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, sort int NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS brands_name_uq ON brands(lower(name));
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id int REFERENCES brands(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS products_brand_idx ON products(brand_id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS specs jsonb NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_new boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS damaged_stock int NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id int REFERENCES suppliers(id) ON DELETE SET NULL;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN IF NOT EXISTS seo_title text NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN IF NOT EXISTS seo_description text NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN IF NOT EXISTS banner_id int;
CREATE TABLE IF NOT EXISTS redirects (
  from_path text PRIMARY KEY, to_path text NOT NULL, hits int NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now()
);
`,
  // 22 — stock history also records damaged goods; a returned order remembers whether its goods went back on the shelf or to damaged
  `
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS damaged_change int NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS returned_to text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS products_supplier_idx ON products(supplier_id) WHERE supplier_id IS NOT NULL;
`,
  // 23 — orders: delivery zone name, refunds, delivery-charge advance for cash on delivery;
  //      customers: tags and group; coupons: only for some products / categories, first order only
  `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS zone_name text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS weight_g int NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tags text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS grp text NOT NULL DEFAULT '';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS product_ids int[] NOT NULL DEFAULT '{}';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS category_ids int[] NOT NULL DEFAULT '{}';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS first_order boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS refunds (
  id serial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE, amount numeric(14,2) NOT NULL,
  method text NOT NULL DEFAULT '', reference text NOT NULL DEFAULT '', note text NOT NULL DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_order_idx ON refunds(order_id);
CREATE INDEX IF NOT EXISTS customers_grp_idx ON customers(grp) WHERE grp <> '';
`,
  // 24 — SEO: hide single products / categories / brands from Google; backups: a record of every backup made
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS noindex boolean NOT NULL DEFAULT false;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS noindex boolean NOT NULL DEFAULT false;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS noindex boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS backups (
  id serial PRIMARY KEY, kind text NOT NULL DEFAULT 'manual', ok boolean NOT NULL DEFAULT true, size_bytes bigint NOT NULL DEFAULT 0,
  tables int NOT NULL DEFAULT 0, rows_count bigint NOT NULL DEFAULT 0, with_images boolean NOT NULL DEFAULT false, encrypted boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
`,
  // 25 — selling more: flash sales, cheaper price for bigger quantity, "buy X get Y" offers, product reviews,
  //      related / upsell / cross-sell products, wishlist counts, loyalty points, SMS to customers
  `
CREATE TABLE IF NOT EXISTS flash_sales (
  id serial PRIMARY KEY, title text NOT NULL, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT true, show_home boolean NOT NULL DEFAULT true, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS flash_items (
  id serial PRIMARY KEY, sale_id int NOT NULL REFERENCES flash_sales(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, price numeric(14,2) NOT NULL,
  max_qty int NOT NULL DEFAULT 0, sold int NOT NULL DEFAULT 0, UNIQUE (sale_id, product_id)
);
CREATE INDEX IF NOT EXISTS flash_items_product_idx ON flash_items(product_id);
CREATE TABLE IF NOT EXISTS price_tiers (
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, min_qty int NOT NULL, price numeric(14,2) NOT NULL,
  PRIMARY KEY (product_id, min_qty)
);
CREATE TABLE IF NOT EXISTS offers (
  id serial PRIMARY KEY, title text NOT NULL DEFAULT '', buy_product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  buy_qty int NOT NULL DEFAULT 1, get_product_id int REFERENCES products(id) ON DELETE CASCADE, get_qty int NOT NULL DEFAULT 1,
  get_percent int NOT NULL DEFAULT 100, max_times int NOT NULL DEFAULT 1, starts_on date, ends_on date,
  active boolean NOT NULL DEFAULT true, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offers_buy_idx ON offers(buy_product_id);
CREATE TABLE IF NOT EXISTS reviews (
  id serial PRIMARY KEY, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, customer_id int, order_id int,
  name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', rating smallint NOT NULL, body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending', reply text NOT NULL DEFAULT '', verified boolean NOT NULL DEFAULT false,
  ip text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now(), approved_at timestamptz
);
CREATE INDEX IF NOT EXISTS reviews_product_idx ON reviews(product_id, status);
CREATE INDEX IF NOT EXISTS reviews_status_idx ON reviews(status, created_at DESC);
CREATE TABLE IF NOT EXISTS product_links (
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, linked_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  kind text NOT NULL, sort int NOT NULL DEFAULT 0, PRIMARY KEY (product_id, kind, linked_id)
);
CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id bigserial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id) ON DELETE CASCADE, order_id int,
  points int NOT NULL, kind text NOT NULL, note text NOT NULL DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loyalty_customer_idx ON loyalty_ledger(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS loyalty_order_idx ON loyalty_ledger(order_id) WHERE order_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS sms_log (
  id bigserial PRIMARY KEY, phone text NOT NULL, body text NOT NULL, kind text NOT NULL DEFAULT '', ok boolean NOT NULL DEFAULT false,
  detail text NOT NULL DEFAULT '', order_id int, staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sms_log_time_idx ON sms_log(created_at DESC);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS points int NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS points_used int NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS points_discount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS points_earned int NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS ref_id int;
ALTER TABLE products ADD COLUMN IF NOT EXISTS wish_count int NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS rating_avg numeric(3,2) NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS rating_count int NOT NULL DEFAULT 0;
`,
  // 26 — reviews come only from delivered orders (one per product per order); the shop's minimum is on the whole order
  `
CREATE UNIQUE INDEX IF NOT EXISTS reviews_order_product_uq ON reviews(order_id, product_id) WHERE order_id IS NOT NULL;
`,
  // 27 — a profile for the owner and every staff member: picture, job title, address, emergency number, joining date
  `
ALTER TABLE staff ADD COLUMN IF NOT EXISTS photo_id int;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS designation text NOT NULL DEFAULT '';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT '';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS emergency_phone text NOT NULL DEFAULT '';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS joined_on date;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';
`,
  // 28 — pictures live on ImageKit: the database keeps only their address (no picture bytes);
  // a deleted picture is queued so it is removed from ImageKit as well
  `
ALTER TABLE media ADD COLUMN IF NOT EXISTS ik_url text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS ik_id text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wm_url text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wm_ik_id text;
ALTER TABLE media ALTER COLUMN data DROP NOT NULL;
CREATE TABLE IF NOT EXISTS ik_trash (file_id text PRIMARY KEY, added_at timestamptz DEFAULT now());
CREATE OR REPLACE FUNCTION media_ik_trash() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.ik_id IS NOT NULL THEN INSERT INTO ik_trash(file_id) VALUES (OLD.ik_id) ON CONFLICT DO NOTHING; END IF;
    IF OLD.wm_ik_id IS NOT NULL THEN INSERT INTO ik_trash(file_id) VALUES (OLD.wm_ik_id) ON CONFLICT DO NOTHING; END IF;
    RETURN OLD;
  END IF;
  IF OLD.wm_ik_id IS NOT NULL AND OLD.wm_ik_id IS DISTINCT FROM NEW.wm_ik_id THEN
    INSERT INTO ik_trash(file_id) VALUES (OLD.wm_ik_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS media_ik_trash_trg ON media;
CREATE TRIGGER media_ik_trash_trg AFTER DELETE OR UPDATE OF wm_ik_id ON media FOR EACH ROW EXECUTE FUNCTION media_ik_trash();
`,
  // 29 — the owner's own home page rows (title, which products, how many, order) + the shop's own backups
  `
CREATE TABLE IF NOT EXISTS home_rows (
  id serial PRIMARY KEY, title text NOT NULL, sub text NOT NULL DEFAULT '', source text NOT NULL DEFAULT 'category',
  ref text NOT NULL DEFAULT '', product_ids int[] NOT NULL DEFAULT '{}', min_price numeric, max_price numeric,
  sort text NOT NULL DEFAULT 'popular', lim int NOT NULL DEFAULT 16, badge text NOT NULL DEFAULT '', style text NOT NULL DEFAULT 'rail',
  in_stock_only boolean NOT NULL DEFAULT false, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
ALTER TABLE backups ADD COLUMN IF NOT EXISTS ik_id text;
ALTER TABLE backups ADD COLUMN IF NOT EXISTS ik_url text;
`,
  // 30 — 📞 অটো কল: each robot call to a customer and what they pressed
  `
CREATE TABLE IF NOT EXISTS autocalls (
  id serial PRIMARY KEY, order_id int REFERENCES orders(id) ON DELETE CASCADE, phone text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'calling', digit text NOT NULL DEFAULT '', ref text NOT NULL DEFAULT '', attempt int NOT NULL DEFAULT 1,
  detail text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS autocalls_order_idx ON autocalls(order_id, id DESC);
CREATE INDEX IF NOT EXISTS autocalls_ref_idx ON autocalls(ref);
CREATE INDEX IF NOT EXISTS autocalls_phone_idx ON autocalls(phone, created_at DESC);
`,
  // 31 — product warranty (৭ দিন … ৫ বছর, রিপ্লেসমেন্ট / সার্ভিস) shown on the product page and the invoice
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS warranty text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS warranty_type text NOT NULL DEFAULT '';
`,
  // 32 — every product gets its own barcode (SB000123), never reused; scanned when packing and handing to the courier
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode text NOT NULL DEFAULT '';
UPDATE products SET barcode = 'SB' || lpad(id::text, 6, '0') WHERE barcode = '';
CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_uq ON products(barcode) WHERE barcode <> '';
CREATE OR REPLACE FUNCTION products_barcode_fill() RETURNS trigger AS $$
BEGIN
  IF NEW.barcode IS NULL OR NEW.barcode = '' THEN NEW.barcode := 'SB' || lpad(NEW.id::text, 6, '0'); END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS products_barcode_trg ON products;
CREATE TRIGGER products_barcode_trg BEFORE INSERT OR UPDATE OF barcode ON products FOR EACH ROW EXECUTE FUNCTION products_barcode_fill();
ALTER TABLE orders ADD COLUMN IF NOT EXISTS handed_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS handed_by int;
`,
  // 33 — a full shop: variants, "tell me when in stock", questions & answers, customer accounts (OTP login),
  //      returns, gift cards, referrals, offer notifications, shop counter (POS), branches / stores,
  //      courier COD settlement, SMS campaigns, courier fraud check
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS parent_id int REFERENCES products(id) ON DELETE CASCADE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS variant_label text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS variant_count int NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS variant_title text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS variant_sort int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS products_parent_idx ON products(parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS stock_alerts (
  id serial PRIMARY KEY, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, phone text NOT NULL, name text NOT NULL DEFAULT '',
  ip text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now(), notified_at timestamptz, result text NOT NULL DEFAULT '', UNIQUE (product_id, phone)
);
CREATE INDEX IF NOT EXISTS stock_alerts_wait_idx ON stock_alerts(product_id) WHERE notified_at IS NULL;

CREATE TABLE IF NOT EXISTS product_questions (
  id serial PRIMARY KEY, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '',
  question text NOT NULL, answer text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'pending', ip text NOT NULL DEFAULT '',
  answered_by int, answered_at timestamptz, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_questions_idx ON product_questions(product_id, status);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS session_ver int NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_login timestamptz;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS ref_code text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS referred_by int;
CREATE UNIQUE INDEX IF NOT EXISTS customers_ref_code_uq ON customers(upper(ref_code)) WHERE ref_code IS NOT NULL;
CREATE TABLE IF NOT EXISTS customer_otps (
  id bigserial PRIMARY KEY, phone text NOT NULL, code_hash text NOT NULL, expires_at timestamptz NOT NULL, tries int NOT NULL DEFAULT 0,
  used boolean NOT NULL DEFAULT false, ip text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_otps_phone_idx ON customer_otps(phone, created_at DESC);
CREATE TABLE IF NOT EXISTS customer_addresses (
  id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id) ON DELETE CASCADE, label text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', district text NOT NULL DEFAULT '', thana text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '', is_default boolean NOT NULL DEFAULT false, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_addresses_idx ON customer_addresses(customer_id);

CREATE TABLE IF NOT EXISTS return_requests (
  id serial PRIMARY KEY, code text UNIQUE NOT NULL, order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE, customer_id int,
  phone text NOT NULL DEFAULT '', items jsonb NOT NULL DEFAULT '[]', reason text NOT NULL DEFAULT '', details text NOT NULL DEFAULT '',
  photos int[] NOT NULL DEFAULT '{}', want text NOT NULL DEFAULT 'refund', refund_method text NOT NULL DEFAULT '', refund_number text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'requested', admin_note text NOT NULL DEFAULT '', reply text NOT NULL DEFAULT '', restock jsonb,
  refund_amount numeric(14,2) NOT NULL DEFAULT 0, source text NOT NULL DEFAULT 'customer', handled_by int,
  received_at timestamptz, refunded_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS return_requests_status_idx ON return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS return_requests_order_idx ON return_requests(order_id);

CREATE TABLE IF NOT EXISTS gift_cards (
  id serial PRIMARY KEY, code text UNIQUE NOT NULL, initial numeric(14,2) NOT NULL, balance numeric(14,2) NOT NULL,
  status text NOT NULL DEFAULT 'active', source text NOT NULL DEFAULT 'admin', buyer_name text NOT NULL DEFAULT '', buyer_phone text NOT NULL DEFAULT '',
  recipient_name text NOT NULL DEFAULT '', recipient_phone text NOT NULL DEFAULT '', message text NOT NULL DEFAULT '', expires_on date,
  pay_method text NOT NULL DEFAULT '', trx_id text NOT NULL DEFAULT '', pay_number text NOT NULL DEFAULT '', price numeric(14,2) NOT NULL DEFAULT 0,
  customer_id int, order_id int, note text NOT NULL DEFAULT '', created_by int, ip text NOT NULL DEFAULT '',
  activated_at timestamptz, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gift_card_ledger (
  id bigserial PRIMARY KEY, card_id int NOT NULL REFERENCES gift_cards(id) ON DELETE CASCADE, order_id int, amount numeric(14,2) NOT NULL,
  balance numeric(14,2) NOT NULL DEFAULT 0, note text NOT NULL DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gift_card_ledger_idx ON gift_card_ledger(card_id, id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gift_code text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gift_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ref_code text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ref_by int;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ref_discount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ref_rewarded boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS shop_push_subs (
  id serial PRIMARY KEY, endpoint text UNIQUE NOT NULL, p256dh text NOT NULL, auth text NOT NULL, customer_id int,
  device text NOT NULL DEFAULT '', fails int NOT NULL DEFAULT 0, last_ok timestamptz, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS push_campaigns (
  id serial PRIMARY KEY, title text NOT NULL, body text NOT NULL DEFAULT '', url text NOT NULL DEFAULT '', image_id int,
  total int NOT NULL DEFAULT 0, sent int NOT NULL DEFAULT 0, failed int NOT NULL DEFAULT 0, staff_id int, created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS warehouses (
  id serial PRIMARY KEY, name text NOT NULL, address text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', is_shop boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true, sort int NOT NULL DEFAULT 0, note text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS warehouse_stock (
  warehouse_id int NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty int NOT NULL DEFAULT 0 CHECK (qty >= 0), PRIMARY KEY (warehouse_id, product_id)
);
CREATE TABLE IF NOT EXISTS warehouse_moves (
  id bigserial PRIMARY KEY, product_id int NOT NULL, from_wh int, to_wh int, qty int NOT NULL, reason text NOT NULL DEFAULT 'transfer',
  ref_id int, note text NOT NULL DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS warehouse_moves_idx ON warehouse_moves(created_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_id int;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pos_tendered numeric(14,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS cod_settlements (
  id serial PRIMARY KEY, courier text NOT NULL, ref text NOT NULL DEFAULT '', settled_on date NOT NULL DEFAULT CURRENT_DATE,
  collected numeric(14,2) NOT NULL DEFAULT 0, fee numeric(14,2) NOT NULL DEFAULT 0, received numeric(14,2) NOT NULL DEFAULT 0,
  account_id int, order_count int NOT NULL DEFAULT 0, note text NOT NULL DEFAULT '', staff_id int, created_at timestamptz DEFAULT now()
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_settlement_id int;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_fee numeric(14,2) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS orders_cod_open_idx ON orders(courier) WHERE cod_settlement_id IS NULL AND status='delivered';

CREATE TABLE IF NOT EXISTS sms_campaigns (
  id serial PRIMARY KEY, audience text NOT NULL DEFAULT '', body text NOT NULL, total int NOT NULL DEFAULT 0, sent int NOT NULL DEFAULT 0,
  failed int NOT NULL DEFAULT 0, staff_id int, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fraud_checks (phone text PRIMARY KEY, data jsonb NOT NULL, checked_at timestamptz NOT NULL DEFAULT now());
`,
  // 34 — 🔐 চেকআউট OTP: before an order goes in, the customer proves the mobile number with an SMS code
  //      (stops fake orders made with someone else's number). orders.phone_check says how the number was checked.
  `
CREATE TABLE IF NOT EXISTS checkout_otps (
  id bigserial PRIMARY KEY, phone text NOT NULL, code_hash text NOT NULL, expires_at timestamptz NOT NULL, tries int NOT NULL DEFAULT 0,
  sent_ok boolean NOT NULL DEFAULT true, verified_at timestamptz, used boolean NOT NULL DEFAULT false, ip text NOT NULL DEFAULT '',
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkout_otps_phone_idx ON checkout_otps(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS checkout_otps_time_idx ON checkout_otps(created_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS phone_check text NOT NULL DEFAULT '';
`,
  // 35 — 🔎 smart search report, 📸 photos on reviews, 📩 reminder SMS for unfinished checkouts, ⏳ pre-order,
  //      ✅ the customer's consent to use their details (Digital Commerce Guidelines 2021),
  //      📮 complaints (অভিযোগ) that must be solved within 72 hours
  `
CREATE TABLE IF NOT EXISTS search_log (id bigserial PRIMARY KEY, q text NOT NULL, found int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS search_log_time_idx ON search_log(created_at DESC);
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS photos int[] NOT NULL DEFAULT '{}';
ALTER TABLE checkout_drafts ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
ALTER TABLE checkout_drafts ADD COLUMN IF NOT EXISTS remind_result text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS preorder boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS preorder_days int NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS preorder_qty int NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS consent_at timestamptz;
CREATE TABLE IF NOT EXISTS complaints (
  id serial PRIMARY KEY, code text UNIQUE NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', email text NOT NULL DEFAULT '',
  order_code text NOT NULL DEFAULT '', topic text NOT NULL DEFAULT 'other', message text NOT NULL DEFAULT '', photos int[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'open', assigned_to int, source text NOT NULL DEFAULT 'web', ip text NOT NULL DEFAULT '',
  due_at timestamptz NOT NULL DEFAULT (now() + interval '72 hours'), first_reply_at timestamptz, resolved_at timestamptz, resolution text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaints_status_idx ON complaints(status, due_at);
CREATE INDEX IF NOT EXISTS complaints_phone_idx ON complaints(phone);
CREATE TABLE IF NOT EXISTS complaint_notes (
  id serial PRIMARY KEY, complaint_id int NOT NULL REFERENCES complaints(id) ON DELETE CASCADE, staff_id int, body text NOT NULL,
  to_customer boolean NOT NULL DEFAULT false, sms_ok boolean, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaint_notes_idx ON complaint_notes(complaint_id, id);
`,
  // (migration 36) the return & refund policy page gets a full, Bangladesh-standard text (data step below)
  `SELECT 1;`,
  // (migration 37) 🔔 "দাম কমলে জানাও", 📏 size chart per category, 🛡️ warranty claims (a complaint about one product),
  //                🧰 project kits (a list of parts the customer adds to the cart together, leaving out what they have)
  `
CREATE TABLE IF NOT EXISTS price_alerts (
  id serial PRIMARY KEY, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, phone text NOT NULL, price_at numeric(14,2) NOT NULL,
  ip text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), notified_at timestamptz, result text NOT NULL DEFAULT '', UNIQUE (product_id, phone)
);
CREATE INDEX IF NOT EXISTS price_alerts_wait_idx ON price_alerts(product_id) WHERE notified_at IS NULL;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS size_chart text NOT NULL DEFAULT '';
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS product_id int;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS item_name text NOT NULL DEFAULT '';
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS warranty_until date;
CREATE TABLE IF NOT EXISTS kits (
  id serial PRIMARY KEY, slug text UNIQUE NOT NULL, title text NOT NULL, description text NOT NULL DEFAULT '', image_id int, emoji text NOT NULL DEFAULT '🧰',
  active boolean NOT NULL DEFAULT true, sort int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kit_items (
  id serial PRIMARY KEY, kit_id int NOT NULL REFERENCES kits(id) ON DELETE CASCADE, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty int NOT NULL DEFAULT 1, optional boolean NOT NULL DEFAULT false, note text NOT NULL DEFAULT '', sort int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS kit_items_kit_idx ON kit_items(kit_id, sort);
CREATE INDEX IF NOT EXISTS kit_items_product_idx ON kit_items(product_id);
`,
  // ⬜ সাদা ব্যাকগ্রাউন্ড: every product picture is put on pure white automatically; the original is kept
  // (wb_orig_*) so the owner can put it back. A deleted picture's original also leaves ImageKit.
  `
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_state text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_method text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_note text NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_force text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_try int NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_at timestamptz;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_orig_url text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_orig_id text;
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_orig_mime text;
CREATE INDEX IF NOT EXISTS media_wb_idx ON media(owner_type, wb_state);
CREATE OR REPLACE FUNCTION media_ik_trash() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.ik_id IS NOT NULL THEN INSERT INTO ik_trash(file_id) VALUES (OLD.ik_id) ON CONFLICT DO NOTHING; END IF;
    IF OLD.wm_ik_id IS NOT NULL THEN INSERT INTO ik_trash(file_id) VALUES (OLD.wm_ik_id) ON CONFLICT DO NOTHING; END IF;
    IF OLD.wb_orig_id IS NOT NULL AND OLD.wb_orig_id IS DISTINCT FROM OLD.ik_id THEN INSERT INTO ik_trash(file_id) VALUES (OLD.wb_orig_id) ON CONFLICT DO NOTHING; END IF;
    RETURN OLD;
  END IF;
  IF OLD.wm_ik_id IS NOT NULL AND OLD.wm_ik_id IS DISTINCT FROM NEW.wm_ik_id THEN
    INSERT INTO ik_trash(file_id) VALUES (OLD.wm_ik_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $f$;
`,
  // ⬜ সাদা ব্যাকগ্রাউন্ড বাতিল (owner's decision, 2026-10-11): every picture that was made white gets its
  // original back; the white copy leaves ImageKit; the watermark is made again from the original.
  `
INSERT INTO ik_trash(file_id)
  SELECT ik_id FROM media WHERE wb_orig_url IS NOT NULL AND ik_id IS NOT NULL AND ik_id IS DISTINCT FROM wb_orig_id
  ON CONFLICT DO NOTHING;
UPDATE media SET ik_url=wb_orig_url, ik_id=wb_orig_id, mime=coalesce(wb_orig_mime, mime),
  wm=NULL, wm_url=NULL, wm_ik_id=NULL, wm_ver=NULL
  WHERE wb_orig_url IS NOT NULL;
UPDATE media SET wb_state=NULL, wb_method=NULL, wb_note='', wb_force=NULL, wb_try=0, wb_at=NULL,
  wb_orig_url=NULL, wb_orig_id=NULL, wb_orig_mime=NULL
  WHERE wb_state IS NOT NULL OR wb_orig_url IS NOT NULL;
DELETE FROM settings WHERE key LIKE 'wb\\_%';
`,
  // ⬜ সাদা ব্যাকগ্রাউন্ড — শেষবারের মতো পরিষ্কার (owner, 2026-10-11 evening): some product pages still showed the
  // whitened picture, because their watermarked copy had been drawn from the white version. Every watermarked
  // copy is thrown away (the trigger sends the old files to ik_trash) and made again from the original picture.
  // Any picture still pointing at a white copy goes back to the original if one is known.
  `
UPDATE media SET ik_url=wb_orig_url, ik_id=wb_orig_id, mime=coalesce(wb_orig_mime, mime)
  WHERE wb_orig_url IS NOT NULL;
UPDATE media SET wm=NULL, wm_url=NULL, wm_ik_id=NULL, wm_ver=NULL
  WHERE wm IS NOT NULL OR wm_url IS NOT NULL OR wm_ik_id IS NOT NULL OR wm_ver IS NOT NULL;
UPDATE media SET wb_state=NULL, wb_method=NULL, wb_note='', wb_force=NULL, wb_try=0, wb_at=NULL,
  wb_orig_url=NULL, wb_orig_id=NULL, wb_orig_mime=NULL
  WHERE wb_state IS NOT NULL OR wb_orig_url IS NOT NULL;
DELETE FROM settings WHERE key LIKE 'wb\\_%';
`,
  // 🤖 অটো মার্কেটিং (owner, 2026-10-12): the log of automatic Facebook / Instagram posts (one row per slot,
  // so a slot can never post twice) and a marker on the blog posts the shop writes by itself.
  `
CREATE TABLE IF NOT EXISTS social_posts (
  id serial PRIMARY KEY, slot text UNIQUE NOT NULL, channel text NOT NULL DEFAULT 'facebook', product_id int,
  ok boolean, post_id text DEFAULT '', message text DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS social_posts_product_idx ON social_posts(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS social_posts_created_idx ON social_posts(created_at DESC);
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS auto_key text;
CREATE UNIQUE INDEX IF NOT EXISTS blog_posts_auto_key_idx ON blog_posts(auto_key) WHERE auto_key IS NOT NULL;
`,
  // 🔍 market research: shops that are only searched when the owner searches by product name (never read round the clock)
  `
ALTER TABLE research_sources ADD COLUMN IF NOT EXISTS search_only boolean NOT NULL DEFAULT false;
`,
  // 🔍 ~35 more Bangladeshi electronics / component / tools shops for "প্রোডাক্ট খুঁজুন" (searched only when the owner searches)
  `
SELECT 1;
`,
  // 🔐 চেকআউট OTP: the owner chose the own-SIM SMS app over Firebase (Oct 2026) — codes go by the shop's SMS again
  `
INSERT INTO settings(key, value) VALUES('co_otp_via', 'sms') ON CONFLICT (key) DO UPDATE SET value = 'sms';
`,
  // 📱 own-SIM app: remember the phone app's message id, so the site can see whether the code really left the phone
  `
ALTER TABLE checkout_otps ADD COLUMN IF NOT EXISTS gw_id text NOT NULL DEFAULT '';
ALTER TABLE checkout_otps ADD COLUMN IF NOT EXISTS gw_state text NOT NULL DEFAULT '';
`,
  // 🔐 Firebase OTP removed for good (Oct 2026): its saved settings go too
  `
DELETE FROM settings WHERE key IN ('co_otp_via', 'fb_api_key', 'fb_auth_domain', 'fb_project_id', 'fb_app_id');
`,
  // 👤 অ্যাকাউন্ট: ইমেইল দিয়েও (owner, 2026-10-12). Two tabs — 📧 e-mail / 📱 mobile — each proved once with a code.
  // An e-mail account has no login number (phone NULL), a proved e-mail (unique), and a mobile number for delivery.
  // orders.account_id = the logged-in account that placed the order (so an e-mail account sees its own orders).
  `
ALTER TABLE customers ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS login_via text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_phone text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS customers_vemail_uq ON customers(lower(email)) WHERE email_verified;
UPDATE customers SET login_via='phone' WHERE login_via='' AND last_login IS NOT NULL;
CREATE TABLE IF NOT EXISTS customer_email_otps (
  id bigserial PRIMARY KEY, email text NOT NULL, code_hash text NOT NULL, expires_at timestamptz NOT NULL, tries int NOT NULL DEFAULT 0,
  used boolean NOT NULL DEFAULT false, ip text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_email_otps_idx ON customer_email_otps(email, created_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS account_id int;
CREATE INDEX IF NOT EXISTS orders_account_idx ON orders(account_id) WHERE account_id IS NOT NULL;
`,
  // 📧 ইমেইল অ্যাকাউন্টে পাসওয়ার্ড (owner, 2026-10-13): sign up = e-mail + password + one code; later e-mail + password, no code.
  // The chosen password waits (hashed) beside the code until the code proves the e-mail; "forgot password" works the same way.
  `
ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_hash text NOT NULL DEFAULT '';
ALTER TABLE customer_email_otps ADD COLUMN IF NOT EXISTS pw_hash text NOT NULL DEFAULT '';
ALTER TABLE customer_email_otps ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'signup';
`,
  // 🌍 দেশ ব্লক (owner, 2026-10-13): how many visits each shut-out country made, per day (services/geolock.js)
  `
CREATE TABLE IF NOT EXISTS geo_blocks (
  day date NOT NULL, country text NOT NULL, why text NOT NULL DEFAULT 'country', n int NOT NULL DEFAULT 0,
  PRIMARY KEY (day, country, why)
);
`,  // 💬 অটো পোস্টে এনগেজমেন্ট পোস্ট (owner, 2026-10-13): tip / quiz / answer / question, and which one (ref)
  `
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'product';
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS ref text NOT NULL DEFAULT '';
`,  // 📍 the place the customer's phone gave at checkout (only when they pressed "আমার লোকেশন দিয়ে ঠিকানা বসান" and
  // allowed it): latitude, longitude and how exact it is in metres (owner, 2026-11-13)
  `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS geo_lat numeric(9,6);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS geo_lng numeric(9,6);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS geo_acc int;
`,
  // 💰 রাউন্ড ফিগার দাম (owner, 2026-10-13): ৳10 or more never carries paisa — ৳10.04 / ৳10.50 → ৳11 (below ৳10 paisa stay)
  `
UPDATE products SET price = ceil(price) WHERE price >= 10 AND price <> ceil(price);
UPDATE products SET old_price = ceil(old_price) WHERE old_price >= 10 AND old_price <> ceil(old_price);
UPDATE price_tiers SET price = ceil(price) WHERE price >= 10 AND price <> ceil(price);
UPDATE flash_items SET price = ceil(price) WHERE price >= 10 AND price <> ceil(price);
`,
  // 📍 কোথায় রাখা (owner, 2026-10-13): which box / shelf each product sits in at home ("বক্স ৩"), so anyone packing
  // finds it fast. Only the admin sees it (never in the shop's queries).
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS location text NOT NULL DEFAULT '';
`,
  // 🏠 হোমপেজ থেকে ব্লগ সেকশন সরানো (owner, 2026-10-13): the home page is for products; the blog stays in the menu,
  // the footer and /blog. The owner can put the section back in Admin → স্টোর ডিজাইন any time.
  `
UPDATE settings SET value = (value::jsonb - 'blog')::text WHERE key = 'home_sections' AND ltrim(value) LIKE '[%' AND value::jsonb ? 'blog';
`,
  // 📒 কেনা দামের ইতিহাস (owner, 2026-10-14): every piece that comes in (opening stock, purchase) keeps the price it was
  // bought at, so a product shows "when, how many, at what price" — and the stock / cost are no longer typed over on the
  // product form. Old rows: a purchase gets its line's price; an opening stock of a product never purchased since gets
  // today's buying price (the only price it ever had).
  `
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost numeric(14,2);
UPDATE stock_movements m SET unit_cost = i.unit_cost FROM purchase_items i
  WHERE m.reason='purchase' AND m.ref_type='purchase' AND m.ref_id=i.purchase_id AND i.product_id=m.product_id AND m.unit_cost IS NULL;
UPDATE stock_movements m SET unit_cost = p.cost_price FROM products p
  WHERE m.reason='opening' AND m.unit_cost IS NULL AND p.id=m.product_id AND coalesce(p.cost_price,0) > 0
    AND NOT EXISTS (SELECT 1 FROM stock_movements x WHERE x.product_id=m.product_id AND x.reason='purchase');
`,
  // 🔐 মোছার কোড (owner, 2026-10-14): deleting for good (recycle bin, all products, test history) needs a fresh code
  // e-mailed to the shop's own Gmail. Only a salted hash of each code is kept; one code = one kind of delete, 10 minutes.
  `
CREATE TABLE IF NOT EXISTS delete_codes (
  id bigserial PRIMARY KEY, staff_id int, action text NOT NULL, code_hash text NOT NULL, ip text NOT NULL DEFAULT '',
  tries int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, used_at timestamptz
);
CREATE INDEX IF NOT EXISTS delete_codes_staff_idx ON delete_codes(staff_id, action, created_at DESC);
`,
  // 🙂 মুখ যাচাই বন্ধ (owner, 2026-10-14): the camera face check didn't work well, so only the fingerprint / passkey stays.
  // A lock that used the face moves to "passkey" when a passkey exists (else off, so the owner is never locked out);
  // the saved face photos are deleted.
  `
UPDATE settings SET value = CASE WHEN EXISTS (SELECT 1 FROM owner_passkeys) THEN 'passkey' ELSE 'off' END
  WHERE key='login_lock_mode' AND value IN ('both', 'split');
DELETE FROM owner_faces;
`,
  // 🧰 প্রজেক্ট গাইড (owner, 2026-10-14): a kit is also a "how to build it" page — steps, difficulty, time — which Google
  // reads as a HowTo. guide_key = which ready-made guide it was made from (lib/data/guides.js), so it isn't made twice.
  // 💬 কমেন্টে অটো উত্তর: every Facebook comment the shop has looked at (answered or not), so none is answered twice.
  `
ALTER TABLE kits ADD COLUMN IF NOT EXISTS steps text NOT NULL DEFAULT '';
ALTER TABLE kits ADD COLUMN IF NOT EXISTS level text NOT NULL DEFAULT '';
ALTER TABLE kits ADD COLUMN IF NOT EXISTS duration text NOT NULL DEFAULT '';
ALTER TABLE kits ADD COLUMN IF NOT EXISTS guide_key text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS fb_comments (
  id text PRIMARY KEY, post_id text NOT NULL DEFAULT '', message text NOT NULL DEFAULT '', product_id int,
  replied boolean NOT NULL DEFAULT false, reply_id text NOT NULL DEFAULT '', reply text NOT NULL DEFAULT '', error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fb_comments_created_idx ON fb_comments(created_at DESC);
`,
  // 🤖 অটো SEO ইঞ্জিন (owner, 2026-10-14): model numbers and specifications read from product names, filled only where
  // empty; every change logged with the old value (one-tap undo); the shop's SEO score written down once a day.
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_auto_at timestamptz;
CREATE TABLE IF NOT EXISTS seo_auto_log (
  id bigserial PRIMARY KEY, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, field text NOT NULL,
  old_value text NOT NULL DEFAULT '', new_value text NOT NULL DEFAULT '', undone boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seo_auto_log_product_idx ON seo_auto_log(product_id);
CREATE TABLE IF NOT EXISTS seo_score_history (day date PRIMARY KEY, avg int NOT NULL DEFAULT 0, perfect int NOT NULL DEFAULT 0, total int NOT NULL DEFAULT 0);
`,
  // 🚩 অন্য দোকানের ওয়াটারমার্ক (owner, 2026-10-14): products copied from another source whose pictures
  // carry that shop's mark — the owner flags them while looking through the pictures, then downloads the SKU list.
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS src_wm boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS src_wm_checked boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS products_import_host_idx ON products ((split_part(import_ref, '#', 1))) WHERE import_ref <> '';
`,
  // 📧 ইমেইল মার্কেটিং + 📱 অফার SMS (owner, 2026-10-16): the list of people who asked for offer e-mails (footer box,
  // checkout tick, sign-up), every offer / automatic e-mail sent (with opened / clicked), the campaigns, and a per-customer
  // "no offer SMS" switch (bulk SMS skip them; order SMS and codes still go).
  `
ALTER TABLE customers ADD COLUMN IF NOT EXISTS promo_sms boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS email_subs (
  id serial PRIMARY KEY, email text NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
  on_list boolean NOT NULL DEFAULT true, token text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), unsub_at timestamptz,
  last_open_at timestamptz, fails int NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS email_subs_email_uq ON email_subs(lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS email_subs_token_uq ON email_subs(token);
CREATE TABLE IF NOT EXISTS email_campaigns (
  id serial PRIMARY KEY, subject text NOT NULL, intro text NOT NULL DEFAULT '', product_ids int[] NOT NULL DEFAULT '{}',
  button_text text NOT NULL DEFAULT '', button_url text NOT NULL DEFAULT '', audience text NOT NULL DEFAULT 'all', kind text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'sending', total int NOT NULL DEFAULT 0, sent int NOT NULL DEFAULT 0, failed int NOT NULL DEFAULT 0,
  staff_id int, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE TABLE IF NOT EXISTS email_log (
  id bigserial PRIMARY KEY, sub_id int, email text NOT NULL, kind text NOT NULL DEFAULT '', campaign_id int, order_id int,
  ok boolean NOT NULL DEFAULT false, detail text NOT NULL DEFAULT '', opened_at timestamptz, clicked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_log_time_idx ON email_log(created_at DESC);
CREATE INDEX IF NOT EXISTS email_log_camp_idx ON email_log(campaign_id, sub_id);
CREATE INDEX IF NOT EXISTS email_log_sub_kind_idx ON email_log(sub_id, kind);
CREATE INDEX IF NOT EXISTS email_log_order_idx ON email_log(order_id) WHERE order_id IS NOT NULL;
`,
  // 36 — 🩺 the site's own error log: which page failed, how often (Admin → সংযোগের অবস্থা → সার্ভার ও ডাটাবেস)
  `
CREATE TABLE IF NOT EXISTS error_log (
  id bigserial PRIMARY KEY, day date NOT NULL, path text NOT NULL, message text NOT NULL, n int NOT NULL DEFAULT 1,
  method text NOT NULL DEFAULT '', first_at timestamptz NOT NULL DEFAULT now(), last_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS error_log_day_uq ON error_log(day, path, message);
CREATE INDEX IF NOT EXISTS error_log_last_idx ON error_log(last_at DESC);
`,
  // 📊 মার্কেট রিসার্চ, wider (owner, 2026-10-20): more Bangladeshi shops across the owner's product groups — marketplaces,
  // gadget and appliance shops, clothing brands. Added as 'auto': on its first visit each shop is recognised (WooCommerce,
  // Shopify or page by page); a shop that refuses robots or can't be reached just shows its reason on the shops tab.
  // The shops already on the list move to the owner's new groups (only when they still have the old default group).
  `
SELECT 1;
`,
  // 📊 মার্কেট রিসার্চ (owner, 2026-10-20): the electronics / circuit shops the owner watches are read round the clock, not
  // only when the owner searches (the shop list itself lives in the database: Admin → Market research → shops).
  `
SELECT 1;
`,
  // 📦 প্যাক / বান্ডেল (owner, 2026-10-20): a product sold only in packs the owner ticks (e.g. packaging boxes / poly in
  // 25, 50, 100 pieces). The price stays per piece; the customer picks a pack and pays pieces × price. Empty = normal product.
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS pack_sizes text NOT NULL DEFAULT '';
`,
  // 🏆 "সবচেয়ে বেশি বিক্রি" on the home page: off until real sales come (owner, 2026-10-20) — the owner switches it on at
  // Admin → লোগো, রং ও হোমপেজ. (The row now lists only products that have really sold.)
  `
UPDATE settings SET value = (value::jsonb - 'bestsellers')::text WHERE key = 'home_sections' AND ltrim(value) LIKE '[%' AND value::jsonb ? 'bestsellers';
`,  // 📐 a colour/size's own measure (owner, 2026-10-22: boxes — দৈর্ঘ্য × প্রস্থ × উচ্চতা), e.g. "30 × 20 × 10 সেমি"; empty = none
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS dims text NOT NULL DEFAULT '';
`,  // 🚚 a category whose products never count towards free delivery (owner, 2026-10-22: packaging materials — the
  // "৳… বা বেশি কিনলে ডেলিভারি ফ্রি" rule is for everything else). Switched on for the packaging category.
  `
ALTER TABLE categories ADD COLUMN IF NOT EXISTS no_free_delivery boolean NOT NULL DEFAULT false;
UPDATE categories SET no_free_delivery = true WHERE name ILIKE '%প্যাকেজিং%' OR lower(name) LIKE '%packag%' OR slug ILIKE '%packag%';
`,  // ✏️ every change the owner makes to a purchase or a supplier payment (owner, 2026-10-22: purchases are editable,
  // only by the owner, and every edit is kept — who, when, what it was and what it became)
  `
CREATE TABLE IF NOT EXISTS purchase_edits (
  id serial PRIMARY KEY, purchase_id int, tx_id int, kind text NOT NULL DEFAULT 'purchase',
  staff_id int, before jsonb, after jsonb, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS purchase_edits_purchase_idx ON purchase_edits(purchase_id, id DESC);
`,  // 📦 packing costs (owner, 2026-10-23): the things a parcel is packed with (box, tape, sticker, cello poly …) at their
  // cost per use, ready-made sets of them, the set each product / category needs, and what each order really used
  // (taken when it goes to the courier; a box that comes back whole can be marked "reused")
  `
CREATE TABLE IF NOT EXISTS packing_items (
  id serial PRIMARY KEY, name text NOT NULL, buy_price numeric(12,2) NOT NULL DEFAULT 0, uses int NOT NULL DEFAULT 1,
  product_id int REFERENCES products(id) ON DELETE SET NULL, note text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS packing_sets (
  id serial PRIMARY KEY, name text NOT NULL, per text NOT NULL DEFAULT 'piece', items jsonb NOT NULL DEFAULT '[]',
  active boolean NOT NULL DEFAULT true, created_at timestamptz DEFAULT now()
);
ALTER TABLE products ADD COLUMN IF NOT EXISTS packing_set_id int;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS packing_set_id int;
CREATE TABLE IF NOT EXISTS order_packing (
  id serial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE, item_id int, name text NOT NULL DEFAULT '',
  qty numeric(12,3) NOT NULL DEFAULT 0, unit_cost numeric(12,4) NOT NULL DEFAULT 0, cost numeric(12,2) NOT NULL DEFAULT 0,
  product_id int, stock_taken int NOT NULL DEFAULT 0, state text NOT NULL DEFAULT 'used', created_at timestamptz DEFAULT now(), reused_at timestamptz
);
CREATE INDEX IF NOT EXISTS order_packing_order_idx ON order_packing(order_id);
CREATE INDEX IF NOT EXISTS order_packing_day_idx ON order_packing(created_at);
`,  // ⬜ ব্যাকগ্রাউন্ড সাদা (owner, 2026-10-24 — only the pictures the owner picks and approves, never automatic): the
  // white copy is a NEW picture that takes the original's place in the product (new address, so no browser or CDN
  // keeps showing the old one); the original is set aside (owner_type 'wb_orig') and wb_from points to it, for undo.
  `
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_from int;
CREATE INDEX IF NOT EXISTS media_wb_from_idx ON media(wb_from);
`,  // 🧹 বিবরণ পরিষ্কার (owner, 2026-10-24): the description before each clean-up, for undo (lib/admin/descclean.tsx).
  // 🧠 ছবি চেনা: emb = the picture-recognition AI's "description" of a picture (384 numbers, made in the admin's
  // browser — client/admin/recognize.ts), so the same product photographed differently is found as a duplicate.
  `
CREATE TABLE IF NOT EXISTS desc_clean_log (
  id serial PRIMARY KEY, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE, before text NOT NULL, after text NOT NULL,
  removed int NOT NULL DEFAULT 0, by_user int, created_at timestamptz DEFAULT now(), undone boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS desc_clean_log_product_idx ON desc_clean_log(product_id);
ALTER TABLE media ADD COLUMN IF NOT EXISTS emb bytea;
`,  // 🇧🇩 বাংলা নাম (owner, 2026-10-24): each product's Bangla name (lib/services/bntitle.ts), shown under the English one;
  // name_bn_auto = made from the English name (made again when it changes) — false once the owner writes his own.
  // The data step below gives every existing product its Bangla name.
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS name_bn text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS name_bn_auto boolean NOT NULL DEFAULT true;
`,  // ☁️ ব্যাকগ্রাউন্ড সাদা — অনলাইনে (owner, 2026-10-24): pictures waiting for the cloud AI (lib/models/whitencloud.ts).
  `
CREATE TABLE IF NOT EXISTS whiten_jobs (
  id serial PRIMARY KEY, media_id int NOT NULL, token text NOT NULL, opts text NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued', error text NOT NULL DEFAULT '', by_user int,
  created_at timestamptz DEFAULT now(), done_at timestamptz
);
CREATE INDEX IF NOT EXISTS whiten_jobs_media_idx ON whiten_jobs(media_id);
CREATE INDEX IF NOT EXISTS whiten_jobs_status_idx ON whiten_jobs(status, created_at);
`,
  // 🤖 AI স্টাফ (owner, 2026-10-24): the daily reports (lib/services/aistaff.ts), kept 60 days.
  `
CREATE TABLE IF NOT EXISTS ai_staff_reports (
  id serial PRIMARY KEY, report jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_staff_reports_created_idx ON ai_staff_reports(created_at DESC);
CREATE TABLE IF NOT EXISTS ai_staff_edits (
  id serial PRIMARY KEY, product_id int NOT NULL, field text NOT NULL, old_value text NOT NULL DEFAULT '', new_value text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'applied', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_staff_edits_product_idx ON ai_staff_edits(product_id, id);
CREATE INDEX IF NOT EXISTS ai_staff_edits_created_idx ON ai_staff_edits(created_at DESC);
`,
  // ✍️ where the AI staff's text came from (🔎 Google Search / 🧠 its own knowledge) — a new step: the one above already ran
  `
ALTER TABLE ai_staff_edits ADD COLUMN IF NOT EXISTS via text NOT NULL DEFAULT '';
`,
  // 🔎 কাস্টমার কী খুঁজছে, with who (owner, 2026-11-13): every search (also the instant box) knows the browser that typed it, so
  // a name and number given at checkout shows next to it; "not found" searches can leave a number to be called back.
  `
ALTER TABLE search_log ADD COLUMN IF NOT EXISTS visitor_id text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS search_log_visitor_idx ON search_log(visitor_id, created_at DESC) WHERE visitor_id <> '';
CREATE TABLE IF NOT EXISTS search_requests (
  id serial PRIMARY KEY, q text NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL, visitor_id text NOT NULL DEFAULT '',
  ip text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'new', admin_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz
);
CREATE INDEX IF NOT EXISTS search_requests_status_idx ON search_requests(status, created_at DESC);
ALTER TABLE products ADD COLUMN IF NOT EXISTS auto_desc text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS auto_desc_src text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS auto_desc_at timestamptz;
`,
  // 🚀 ল্যান্ডিং পেজ (owner, 2026-11-15): one product, one page for ads (/lp/<slug>) — headline, benefits, offer with a
  // countdown, reviews, questions and the order form on the same page; visits and orders from visit_sessions.landing.
  `
CREATE TABLE IF NOT EXISTS landing_pages (
  id serial PRIMARY KEY, slug text UNIQUE NOT NULL, product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  headline text NOT NULL DEFAULT '', subhead text NOT NULL DEFAULT '', points text NOT NULL DEFAULT '', offer text NOT NULL DEFAULT '',
  ends_at timestamptz, faq text NOT NULL DEFAULT '', video_url text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visit_sessions_lp_idx ON visit_sessions(landing, started_at DESC) WHERE landing LIKE '/lp/%';
`,
  // 🛡️ অফারে চালাকি বন্ধ (owner, 2026-11-15): a flash sale can allow each customer (mobile number) only so many pieces
  // at the sale price, counted over all their orders of that sale (0 = no limit).
  `
ALTER TABLE flash_sales ADD COLUMN IF NOT EXISTS per_phone int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS order_items_flash_idx ON order_items(ref_id) WHERE kind = 'flash';
`,
  // 🏷️ আগের দাম নিজে (owner, 2026-11-15): the crossed-out price is filled from the selling price (৳100 পর্যন্ত +৳২০,
  // তার বেশি +২৫%); old_price_auto marks the ones the shop set (they follow the price; the owner's own stay as typed).
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS old_price_auto boolean NOT NULL DEFAULT false;
`,
  // (2026-11-16: a one-time tidy of import references — already done; kept as a step so the numbering stays the same)
  `
SELECT 1;
`,
  // ✅ ব্যাকগ্রাউন্ড সাদা — "আসলটাই ঠিক" (owner, 2026-11-17): the owner marked an original picture fine as it is,
  // so it leaves the white-background to-do list (lib/models/whiten.ts setOk)
  `
ALTER TABLE media ADD COLUMN IF NOT EXISTS wb_ok boolean NOT NULL DEFAULT false;
`,
  // 🛵 courier_checked_at (owner, 2026-11-17): when the shop last asked the courier about this parcel — the automatic
  // status check (services/courierjobs.ts) asks the longest-waiting parcels first
  `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_checked_at timestamptz;
`,
  // ✈️ owner news moved from WhatsApp to Telegram (owner, 2026-11-17): the old WhatsApp codes are no longer used
  `
DELETE FROM settings WHERE key IN ('callmebot_key', 'textmebot_key', 'greenapi_id', 'greenapi_token', 'wa_provider', 'wa_notify_phone');
`,
  // 📣 Group posts + 🏷️ Marketplace helper (owner, 2026-11-21): a week's ready-made posts for Facebook groups (no links —
  // groups block them), copied and pasted by the owner; and which products were listed on Marketplace, and when
  // (lib/services/groupposts.ts, lib/admin/groupposts.tsx)
  `
CREATE TABLE IF NOT EXISTS group_posts (
  id serial PRIMARY KEY, week text NOT NULL, place int NOT NULL, kind text NOT NULL, ref text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '', image_id int, groups text NOT NULL DEFAULT '', posted_at timestamptz,
  created_at timestamptz DEFAULT now(), UNIQUE (week, place)
);
CREATE TABLE IF NOT EXISTS marketplace_posts (
  product_id int PRIMARY KEY, posted_at timestamptz NOT NULL DEFAULT now(), times int NOT NULL DEFAULT 1
);
`,
  // 📊 গুগলে চাহিদা (2026-11-21, lib/services/gtrends.ts): the product words watched on Google Trends, their 12 months
  // week by week and numbers, and every "rising" search seen with them (when it was first seen)
  `
CREATE TABLE IF NOT EXISTS trend_terms (
  id serial PRIMARY KEY, term text NOT NULL UNIQUE, origin text NOT NULL DEFAULT 'auto', hidden boolean NOT NULL DEFAULT false,
  series jsonb, top jsonb, rising jsonb, now_v real, month_v real, prev_v real, year_v real, change real, vs_year real,
  peaks text NOT NULL DEFAULT '', low boolean NOT NULL DEFAULT false, fetched_at timestamptz, ok_at timestamptz,
  error text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS trend_rising (
  term_id int NOT NULL REFERENCES trend_terms(id) ON DELETE CASCADE, query text NOT NULL, value text NOT NULL DEFAULT '',
  first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (term_id, query)
);
`,
  // 🧩 ভ্যারিয়েন্টে একত্র (owner, 2026-11-22; lib/models/vmerge.ts): every merge of separate products into one product
  // with values, with what each product was before — so "Undo" can put it back exactly
  `
CREATE TABLE IF NOT EXISTS variant_merges (
  id serial PRIMARY KEY, parent_id int, key text NOT NULL, name text NOT NULL DEFAULT '', data jsonb NOT NULL,
  staff_id int, created_at timestamptz DEFAULT now(), undone_at timestamptz
);
`,
  // 🧩 (2026-11-22) an "old price" copied wrongly at the source (৳1305 for a ৳133 pack → ৳261 a piece next to ৳27,
  // "90% off") is dropped on the merged values, and each main product's crossed-out price taken again
  `
UPDATE products v SET old_price = NULL
  WHERE v.parent_id IN (SELECT parent_id FROM variant_merges WHERE undone_at IS NULL AND parent_id IS NOT NULL)
    AND v.old_price IS NOT NULL AND v.old_price > v.price * 2;
UPDATE products p SET old_price = x.old FROM (
  SELECT v.parent_id, (array_agg(v.old_price ORDER BY v.price, v.variant_sort) FILTER (WHERE v.active))[1] AS old, min(v.price) FILTER (WHERE v.active) AS lo
  FROM products v WHERE v.parent_id IN (SELECT parent_id FROM variant_merges WHERE undone_at IS NULL AND parent_id IS NOT NULL) GROUP BY v.parent_id
) x WHERE p.id = x.parent_id AND (x.old IS NULL OR x.old > x.lo OR p.old_price IS NOT NULL);
UPDATE products p SET old_price = NULL WHERE p.id IN (SELECT parent_id FROM variant_merges WHERE undone_at IS NULL AND parent_id IS NOT NULL)
  AND p.old_price IS NOT NULL AND p.old_price <= p.price;
`,
  // 1️⃣ এক পিসে (owner, 2026-11-22; lib/models/packsingle.ts): packs made single pieces, with each product as it was
  `
CREATE TABLE IF NOT EXISTS pack_singles (
  id serial PRIMARY KEY, n int NOT NULL DEFAULT 0, data jsonb NOT NULL, staff_id int, created_at timestamptz DEFAULT now(), undone_at timestamptz
);
`,  // 👟 এক জোড়ায় (owner, 2026-11-23): the same log also holds "2/3 pairs → one pair" changes
  `ALTER TABLE pack_singles ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'pcs';`,
  // 🎬 ভিডিও পোস্ট (owner, 2026-11-23): reels for the Facebook page and Instagram, now or at a set time (lib/services/videopost.ts)
  `
CREATE TABLE IF NOT EXISTS video_posts (
  id serial PRIMARY KEY, video_url text NOT NULL, caption text NOT NULL DEFAULT '', post_at timestamptz NOT NULL DEFAULT now(),
  to_fb boolean NOT NULL DEFAULT true, to_ig boolean NOT NULL DEFAULT true,
  fb_id text, fb_error text, ig_container text, ig_id text, ig_error text, done boolean NOT NULL DEFAULT false,
  staff_id int, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS video_posts_due ON video_posts(post_at) WHERE NOT done;
`,
  // 🎤 ভয়েস ও কল (owner, 2026-11-23; lib/models/voice.ts): customers' voice messages from the shop and the shop phone's
  // call recordings, heard in Admin → Voice & calls. The sound is kept here (small, private), never on ImageKit.
  `
CREATE TABLE IF NOT EXISTS voice_notes (
  id serial PRIMARY KEY, kind text NOT NULL DEFAULT 'message', direction text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '', name text NOT NULL DEFAULT '', order_code text NOT NULL DEFAULT '', page text NOT NULL DEFAULT '',
  mime text NOT NULL, audio bytea NOT NULL, bytes int NOT NULL DEFAULT 0, seconds int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'new', note text NOT NULL DEFAULT '', ip text NOT NULL DEFAULT '',
  staff_id int, handled_by int, handled_at timestamptz, call_at timestamptz, created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS voice_notes_new ON voice_notes(created_at DESC);
CREATE INDEX IF NOT EXISTS voice_notes_phone ON voice_notes(phone);
`,  // 👟 products made one pair: pictures the owner had kept as they were go back to "still to do" on the white-background
  // page, because they may still say "3 pairs" (owner, 2026-11-23)
  `UPDATE media SET wb_ok=false WHERE owner_type='product' AND wb_from IS NULL AND wb_ok AND owner_id IN (
    SELECT (e->>'id')::int FROM pack_singles b CROSS JOIN LATERAL jsonb_array_elements(b.data) e WHERE b.kind='pair' AND b.undone_at IS NULL);`,
  // 📅 an order from before the shop kept its orders, typed in by hand on 2026-11-23: its real dates (ordered 30 Oct,
  // delivered 1 Nov 2026) and its courier (Carrybee, booked on someone else's account), as the owner told them
  `UPDATE orders SET created_at='2026-10-30 12:00:00+06', delivered_at=CASE WHEN status='delivered' THEN '2026-11-01 12:00:00+06'::timestamptz ELSE delivered_at END,
     courier=CASE WHEN coalesce(courier,'')='' THEN 'carrybee' ELSE courier END,
     admin_note=CASE WHEN position('Carrybee' in coalesce(admin_note,''))>0 THEN admin_note
       ELSE trim(coalesce(admin_note,'') || ' Delivered by Carrybee (booked on another person''s account).') END
   WHERE code='SMRR3MWZ' AND source='admin';
INSERT INTO activity_log(staff_id, action, entity, entity_id, detail)
  SELECT NULL, 'order_dates', 'order', id, 'order date 30 Oct, delivery date 1 Nov, courier Carrybee' FROM orders WHERE code='SMRR3MWZ' AND source='admin';`,
  // 🛵 পার্সেলের যাত্রা (owner, 2026-11-23; lib/models/courier-track.ts): every courier step and tracking message with
  // its time, shown on the customer's order page. Earlier courier steps (kept in the activity log) are copied in.
  `
CREATE TABLE IF NOT EXISTS courier_track (
  id bigserial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE, courier text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'status', status text NOT NULL DEFAULT '', message text NOT NULL DEFAULT '',
  event_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS courier_track_order ON courier_track(order_id, event_at DESC);
INSERT INTO courier_track(order_id, courier, kind, status, event_at)
  SELECT o.id, coalesce(o.courier,''), 'status', 'booked', o.courier_sent_at FROM orders o
   WHERE o.courier_sent_at IS NOT NULL AND coalesce(o.consignment_id,'')<>'';
INSERT INTO courier_track(order_id, courier, kind, status, event_at)
  SELECT a.entity_id, coalesce(o.courier,''), 'status', lower(replace(trim(split_part(a.detail, '→', 2)), ' ', '_')), a.created_at
    FROM activity_log a JOIN orders o ON o.id=a.entity_id
   WHERE a.action='courier_step' AND a.entity='order' AND trim(split_part(a.detail, '→', 2))<>'';
`,  // 🛒 কার্ট রিমাইন্ডার (owner, 2026-11-24; lib/services/cartremind.ts): carts of notification / account customers,
  // and each reminder sent (1 h, 24 h, 72 h after the last cart change; at most 3).
  `
CREATE TABLE IF NOT EXISTS cart_reminders (
  id serial PRIMARY KEY, key text UNIQUE NOT NULL, endpoint text NOT NULL DEFAULT '', customer_id int, token text NOT NULL,
  items jsonb NOT NULL DEFAULT '[]', cart_at timestamptz NOT NULL DEFAULT now(), step smallint NOT NULL DEFAULT 0, last_sent_at timestamptz,
  status text NOT NULL DEFAULT 'open', order_code text NOT NULL DEFAULT '', order_total int NOT NULL DEFAULT 0, clicked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cart_reminders_due_idx ON cart_reminders(status, cart_at);
CREATE UNIQUE INDEX IF NOT EXISTS cart_reminders_token_uq ON cart_reminders(token);
CREATE TABLE IF NOT EXISTS cart_reminder_sends (
  id serial PRIMARY KEY, reminder_id int NOT NULL REFERENCES cart_reminders(id) ON DELETE CASCADE, step smallint NOT NULL,
  push_ok boolean NOT NULL DEFAULT false, mail_ok boolean NOT NULL DEFAULT false, clicked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cart_reminder_sends_idx ON cart_reminder_sends(reminder_id, created_at);
`,  // 📱 App users (owner, 2026-11-24; lib/services/appdevices.ts): every phone the customer app runs on, kept for good —
  // first/last open, phone model, app version, approximate area (IP), and the customer once an order is placed from it;
  // plus each personal notification for that phone (order shipped / delivered / review request / a message from the owner).
  `
CREATE TABLE IF NOT EXISTS app_devices (
  id text PRIMARY KEY, visitor_id text NOT NULL DEFAULT '', first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  opens int NOT NULL DEFAULT 0, last_poll timestamptz, app_version text NOT NULL DEFAULT '', brand text NOT NULL DEFAULT '', model text NOT NULL DEFAULT '',
  os text NOT NULL DEFAULT '', ip text NOT NULL DEFAULT '', country text NOT NULL DEFAULT '', region text NOT NULL DEFAULT '', city text NOT NULL DEFAULT '',
  customer_id int, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', address text NOT NULL DEFAULT '', area text NOT NULL DEFAULT '',
  orders int NOT NULL DEFAULT 0, last_order_code text NOT NULL DEFAULT '', can_notify boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS app_devices_last_idx ON app_devices(last_seen DESC);
CREATE INDEX IF NOT EXISTS app_devices_phone_idx ON app_devices(phone) WHERE phone <> '';
CREATE INDEX IF NOT EXISTS app_devices_visitor_idx ON app_devices(visitor_id) WHERE visitor_id <> '';
CREATE TABLE IF NOT EXISTS app_notices (
  id bigserial PRIMARY KEY, device_id text NOT NULL, kind text NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '', url text NOT NULL DEFAULT '',
  order_id int, staff_id int, created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS app_notices_device_idx ON app_notices(device_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS app_notices_once_uq ON app_notices(device_id, kind, order_id) WHERE order_id IS NOT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS app_device text NOT NULL DEFAULT '';
`,  // 🧹 owner, 2026-11-24: remove the owner's own test phone (Motorola, app 1.5 + 1.6) and its test notifications from App users
  `
DELETE FROM app_notices WHERE device_id IN ('i:c9da4c4b-16ae-4c88-8ae0-1b7193a14cc4', 'i:cf853349-5dbe-4fb3-b75d-c470828438fd');
DELETE FROM app_devices WHERE id IN ('i:c9da4c4b-16ae-4c88-8ae0-1b7193a14cc4', 'i:cf853349-5dbe-4fb3-b75d-c470828438fd');
DELETE FROM app_devices WHERE id LIKE 'v:%' AND orders = 0 AND first_seen > '2026-11-24' AND lower(model) LIKE '%g75%';
`,  // 👥 owner, 2026-11-27: an order can be given to one staff member, and carry one label of the
    // owner's own (e.g. "Call again", "Wholesale") — shown in the list and used as a filter; the status stays as it is
  `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_to int;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS label text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS orders_assigned_idx ON orders(assigned_to) WHERE assigned_to IS NOT NULL;
`,  // 🏷️ নাম ঠিক করা (AI), owner 2026-11-28: each product looked at once by Gemini with its photo (lib/services/titlefix.ts);
    // old = the name, Bangla name, category and SEO fields before (↩️ undo), proposal = what Gemini wrote
  `
CREATE TABLE IF NOT EXISTS title_fix (
  product_id int PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'review',
  old jsonb, proposal jsonb, why text NOT NULL DEFAULT '', model text NOT NULL DEFAULT '',
  created_at timestamptz DEFAULT now(), applied_at timestamptz
);
CREATE INDEX IF NOT EXISTS title_fix_status_idx ON title_fix(status);
`,
  // 📋 বিবরণ যাচাই (AI), owner 2026-11-28: each product with a part number checked once against its datasheet (lib/services/descfix.ts)
  `
CREATE TABLE IF NOT EXISTS desc_fix (
  product_id int PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'review',
  old text, proposal jsonb, why text NOT NULL DEFAULT '', model text NOT NULL DEFAULT '',
  created_at timestamptz DEFAULT now(), applied_at timestamptz
);
CREATE INDEX IF NOT EXISTS desc_fix_status_idx ON desc_fix(status);
`,
  // ✍️ Own words (owner, 2026-11-28): copied products' descriptions rewritten in the shop's own words, same facts
  // (lib/services/ownwords.ts); other shops' names taken out of product names and links (old link → 301)
  `
CREATE TABLE IF NOT EXISTS own_words (
  product_id int PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'review',
  old jsonb, proposal jsonb, why text NOT NULL DEFAULT '', model text NOT NULL DEFAULT '',
  created_at timestamptz DEFAULT now(), applied_at timestamptz
);
CREATE INDEX IF NOT EXISTS own_words_status_idx ON own_words(status);
CREATE TABLE IF NOT EXISTS shopname_fix (
  product_id int PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE, old_name text NOT NULL, old_slug text NOT NULL,
  new_name text NOT NULL, new_slug text NOT NULL, undone boolean NOT NULL DEFAULT false, created_at timestamptz DEFAULT now()
);
`,
  // ✍️ (2026-11-28: a one-time re-check of the shop-name tidy — already done; kept so the numbering stays the same)
  `
SELECT 1;
`,
  // ✍️ a name that only lost a space at its end was listed as "shop name removed": put back as it was, not listed
  `
UPDATE products p SET name = f.old_name FROM shopname_fix f WHERE f.product_id = p.id AND NOT f.undone AND f.old_slug = f.new_slug AND btrim(f.old_name) = f.new_name AND f.old_name <> f.new_name AND p.name = f.new_name;
UPDATE shopname_fix SET undone = true, new_name = old_name WHERE NOT undone AND old_slug = new_slug AND btrim(old_name) = new_name AND old_name <> new_name;
`,
  // ✍️ same for a name that only lost a comma / dash at its end
  `
UPDATE products p SET name = f.old_name FROM shopname_fix f WHERE f.product_id = p.id AND NOT f.undone AND f.old_slug = f.new_slug
  AND regexp_replace(f.old_name, '^[[:space:]|,–-]+|[[:space:]|,–-]+$', '', 'g') = f.new_name AND p.name = f.new_name;
UPDATE shopname_fix SET undone = true, new_name = old_name WHERE NOT undone AND old_slug = new_slug
  AND regexp_replace(old_name, '^[[:space:]|,–-]+|[[:space:]|,–-]+$', '', 'g') = new_name;
`,  // 📱 the shop's own SMS app (services/smsgw.ts, owner 2026-11-28): SMS waiting for / taken by the owner's phone,
  // and that phone. Then a fresh start for SMS (owner: "OTP starts today"): the old SMS Gate / test history, old codes
  // and the old SMS Gate login go; the old companies (SMS Gate, textbee) are gone from the code.
  `
CREATE TABLE IF NOT EXISTS sms_outbox (
  id text PRIMARY KEY, phone text NOT NULL, body text NOT NULL, status text NOT NULL DEFAULT 'pending', tries int NOT NULL DEFAULT 0,
  error text NOT NULL DEFAULT '', log_id bigint, created_at timestamptz NOT NULL DEFAULT now(), taken_at timestamptz, done_at timestamptz
);
CREATE INDEX IF NOT EXISTS sms_outbox_wait_idx ON sms_outbox(created_at) WHERE status IN ('pending','taken');
CREATE TABLE IF NOT EXISTS sms_phone (
  id int PRIMARY KEY, model text NOT NULL DEFAULT '', app text NOT NULL DEFAULT '', battery int, charging boolean,
  last_seen timestamptz, paired_at timestamptz
);
DELETE FROM sms_log;
DELETE FROM sms_outbox;
DELETE FROM checkout_otps;
DELETE FROM sms_campaigns;
DELETE FROM settings WHERE key IN ('sms_api_key', 'sms_sender_id', 'sms_custom_url');
UPDATE settings SET value = 'ownapp' WHERE key = 'sms_provider';
`,  // 📱 the owner tested the new SMS app and asked for a clean start again (2026-11-28): every SMS history and old code
  `
DELETE FROM sms_log;
DELETE FROM sms_outbox;
DELETE FROM checkout_otps;
DELETE FROM customer_otps;
DELETE FROM sms_campaigns;
`,  // 📱 main phone + backup (owner, 2026-11-28): several phones can be connected; the one already connected moves over
  // with its key (it keeps working without pairing again) and becomes the main phone
  `
CREATE TABLE IF NOT EXISTS sms_phones (
  id serial PRIMARY KEY, key_hash text NOT NULL UNIQUE, model text NOT NULL DEFAULT '', app text NOT NULL DEFAULT '',
  battery int, charging boolean, last_seen timestamptz, paired_at timestamptz DEFAULT now()
);
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS phone_id int;
ALTER TABLE sms_outbox ADD COLUMN IF NOT EXISTS avoid_phone int;
INSERT INTO sms_phones(key_hash, model, app, battery, charging, last_seen, paired_at)
  SELECT st.value, coalesce(p.model, ''), coalesce(p.app, ''), p.battery, p.charging, p.last_seen, coalesce(p.paired_at, now())
  FROM settings st LEFT JOIN sms_phone p ON p.id = 1
  WHERE st.key = 'smsgw_token_hash' AND st.value ~ '^[0-9a-f]{64}$'
  ON CONFLICT (key_hash) DO NOTHING;
INSERT INTO settings(key, value) SELECT 'smsgw_phones', count(*)::text FROM sms_phones
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
INSERT INTO settings(key, value) SELECT 'smsgw_main', coalesce(min(id)::text, '') FROM sms_phones
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
DELETE FROM settings WHERE key = 'smsgw_token_hash';
DROP TABLE IF EXISTS sms_phone;
`,  // 🗂️ new sub-categories (owner, 2026-11-28): the main categories stay as they are; products that had no fitting
  // place (transistors, diodes, Arduino boards, displays, screws, cables, wall switches …) get their own sub-category
  `
INSERT INTO categories(name, slug, icon, sort, active, parent_id)
  SELECT v.name, v.slug, v.icon, v.sort, true, p.id FROM (VALUES
  ('dev-boards', 'আরডুইনো, ডেভেলপমেন্ট বোর্ড ও প্রোগ্রামার', '🤖', 'circuits', 8),
  ('display', 'ডিসপ্লে মডিউল (LCD, OLED, সেভেন সেগমেন্ট)', '🖥️', 'circuits', 9),
  ('pcb-board', 'ভেরোবোর্ড, ব্রেডবোর্ড ও পিসিবি', '🟩', 'circuits', 10),
  ('ips-inverter', 'IPS, ইনভার্টার ও ওয়েল্ডিং বোর্ড', '🔋', 'circuits', 11),
  ('transistor', 'ট্রানজিস্টর, মসফেট ও IGBT', '🔺', 'components', 6),
  ('diode', 'ডায়োড, রেক্টিফায়ার ও ট্রায়াক', '➡️', 'components', 7),
  ('crystal-inductor', 'ক্রিস্টাল, ইন্ডাক্টর ও ট্রান্সফরমার', '🌀', 'components', 8),
  ('buzzer', 'বাজার ও সাইরেন', '📢', 'components', 9),
  ('hardware', 'হার্ডওয়্যার ও DIY সামগ্রী', '🔩', 'electronics', 7),
  ('diy-kits', 'DIY কিট, রোবট ও ড্রোন', '🚁', 'electronics', 8),
  ('mobile-computer', 'মোবাইল ও কম্পিউটার অ্যাক্সেসরিজ', '📱', 'electronics', 9),
  ('safety-esd', 'সেফটি ও ESD সামগ্রী', '🧤', 'soldering', 10),
  ('wire-cable', 'তার ও ক্যাবল', '🧶', 'electrical', 6),
  ('switch-socket', 'সুইচ, সকেট, মাল্টিপ্লাগ ও বক্স', '🔌', 'electrical', 7),
  ('breaker-protector', 'সার্কিট ব্রেকার ও ভোল্টেজ প্রটেক্টর', '🛡️', 'electrical', 8),
  ('appliance-parts', 'হোম অ্যাপ্লায়েন্স পার্টস', '🛠️', 'home-appliance', 2)
  ) AS v(slug, name, icon, parent, sort) JOIN categories p ON p.slug = v.parent
  ON CONFLICT (slug) DO NOTHING;
`,
  // 🏷️ Bikroy / BDStall listings (owner, 2026-11-29): which products went on which classifieds site, and when — the
  // Marketplace helper's tabs (lib/services/groupposts.ts). Facebook Marketplace keeps its own marketplace_posts.
  `
CREATE TABLE IF NOT EXISTS listing_posts (
  platform text NOT NULL, product_id int NOT NULL, posted_at timestamptz NOT NULL DEFAULT now(), times int NOT NULL DEFAULT 1,
  PRIMARY KEY (platform, product_id)
);
`,
  // 💰 (owner, 2026-12-04) sales saved with no buying price get the product's buying price where it has one now, so
  // their whole price no longer counts as profit (catalog.fillMissingSaleCost does the same from now on). Only lines
  // with no cost; cancelled / returned orders untouched.
  `
WITH filled AS (
  UPDATE order_items i SET cost = p.cost_price FROM products p, orders o
    WHERE p.id=i.product_id AND coalesce(p.cost_price,0) > 0 AND coalesce(i.cost,0) = 0
      AND o.id=i.order_id AND o.status NOT IN ('cancelled','returned')
    RETURNING i.order_id, round(p.cost_price * i.qty, 2) AS added)
UPDATE orders o SET cost_total = coalesce(o.cost_total,0) + f.added
  FROM (SELECT order_id, sum(added) AS added FROM filled GROUP BY order_id) f WHERE o.id=f.order_id;
`,
  // 🪪 (owner, 2026-12-04) a supplier's visiting card (front and back), kept privately in the database (media owner
  // 'supplier' is never served on /media — only the admin sees it at /admin/suppliers/<id>/card/<front|back>)
  `
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS card_front_id int;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS card_back_id int;
`,
  // ⚖️ (owner, 2026-12-04) the parcel's weight as the courier weighed it (lib/models/parcelweight.ts)
  `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_weight_g int;
`,
  // 📦 (owner, 2026-12-04) The shop keeps almost nothing at home: an order is bought from the supplier / market and sent.
  // So a product's stock is one of three: "supplier" (always buyable, no number), "supplier" + supplier_out (the market
  // has none — not buyable), or "count" (pieces really kept at home, counted as before). For a supplier product the
  // stock column holds a fixed internal number (SUPPLIER_STOCK, or 0 when out) that one trigger keeps there, whatever
  // writes to it — so every part of the shop that asks "is it in stock?" keeps working unchanged, and nothing is
  // ever counted down for it. Today's numbers (100, 1000 …) were placeholders: products with stock become "supplier",
  // the ones at 0 "supplier, out". Bundles keep counting their parts. (The column's default stays "count" for rows
  // written straight into the table; the product form, imports and new variants set the way themselves.)
  `
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_mode text NOT NULL DEFAULT 'count';
ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_out boolean NOT NULL DEFAULT false;
UPDATE products SET stock_mode='supplier', supplier_out = (stock <= 0) WHERE product_type <> 'bundle';
CREATE OR REPLACE FUNCTION products_supplier_stock() RETURNS trigger AS $f$
BEGIN
  IF NEW.stock_mode = 'supplier' AND coalesce(NEW.product_type, 'single') <> 'bundle' THEN
    NEW.stock := CASE WHEN NEW.supplier_out THEN 0 ELSE 100000 END;
  END IF;
  RETURN NEW;
END $f$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS products_supplier_stock_t ON products;
CREATE TRIGGER products_supplier_stock_t BEFORE INSERT OR UPDATE ON products FOR EACH ROW EXECUTE FUNCTION products_supplier_stock();
UPDATE products SET stock = stock WHERE stock_mode='supplier';
`,
  // 📦 (2026-12-04) a product with colours / sizes is buyable when any of its variants is: its own row only says so
  // (it was marked "out" above because its own stock number was 0, and saving its form would have closed every variant)
  `
UPDATE products p SET supplier_out = NOT EXISTS (SELECT 1 FROM products v WHERE v.parent_id=p.id AND NOT v.supplier_out AND v.stock_mode='supplier')
  WHERE p.variant_count > 0 AND p.stock_mode='supplier';
`,
  // 🛵 (owner, 2026-12-04) what the courier really charged for the parcel (its delivery charge + COD charge), sent by the
  // courier or typed on the order page — the customer's fixed delivery charge minus this is the delivery's profit / loss
  `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_charge numeric(14,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_charge_src text NOT NULL DEFAULT '';
`,
  // (a step taken out again on the owner's word, 2026-12-04 — kept as a no-op so the numbering stays)
  `SELECT 1;`,
  // (2026-12-04: a clean-up step that has run on the shop's database — kept as a no-op so the numbering stays)
  `SELECT 1;`,
  // 📝 (owner, 2026-12-05) অটো ব্লগ: a price-list article the shop itself switched to draft because its category has too
  // few products in stock (it comes back by itself) — an owner's draft has this false and is never touched
  `
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS auto_paused boolean NOT NULL DEFAULT false;
`,
  // 🏪 (owner, 2026-12-05) the "আমাদের সম্পর্কে" page still held the one-line starter text, and Google showed it — it gets a real
  //      text about the shop (address: only "মধ্য বাড্ডা, ঢাকা", owner's rule). A page the owner already edited stays as it is.
  `-- about page starter text → real text (code step below)
SELECT 1;`,
  // ☎️ (owner, 2026-12-05) "Contact buttons pressed" showed an unnamed row: the product page's WhatsApp button was counted
  //      twice (once unnamed by its own track(), once as "WhatsApp" by the link listener). The unnamed copies go.
  `
DELETE FROM visit_events WHERE event='contact' AND coalesce(label,'')='';
`,
  // 🔒 (owner, 2026-12-05) one-time tidy — already done on the live database; kept so the numbering stays the same
  `
SELECT 1; -- source tidy 2026-12-05
`,
  // 🔒 (owner, 2026-12-05) one-time tidy, part 2 — already done on the live database; kept so the numbering stays the same
  `
SELECT 1; -- source tidy part 2
`,
];

// Data steps that need code, keyed by migration number (run after its SQL).
const MIGRATION_STEPS: Record<number, () => Promise<void>> = {
  // (migration 36) "রিটার্ন ও রিফান্ড নীতি" still holding the one-line starter text → a full policy (owner-edited pages stay)
  36: async () => {
    const RETURNS = `পণ্য নিয়ে কোনো সমস্যা হলে আমরা দায়িত্ব নিয়ে সমাধান করি। নিচে সহজ ভাষায় আমাদের রিটার্ন আর টাকা ফেরতের নিয়ম লেখা আছে।

## ১. ডেলিভারির সময়েই দেখে নিন
- ডেলিভারিম্যানের সামনেই প্যাকেট খুলে পণ্য মিলিয়ে নিন — সঠিক পণ্য, সঠিক পরিমাণ, ভাঙা বা নষ্ট কিনা।
- কোনো সমস্যা থাকলে পণ্য না নিয়ে ডেলিভারিম্যানের কাছে ফেরত দিন, আর সাথে সাথে আমাদের জানান। এ ক্ষেত্রে আপনাকে কোনো টাকা দিতে হবে না।
- ডেলিভারির সময় পুরো প্যাকেট খোলার একটা ছোট ভিডিও করে রাখলে পরে যেকোনো দাবি দ্রুত মেটানো যায়।

## ২. কখন রিটার্ন / বদল / টাকা ফেরত পাবেন
পণ্য হাতে পাওয়ার **৭ দিনের মধ্যে** জানালে নিচের ক্ষেত্রে পণ্য বদলে দেওয়া হয় বা টাকা ফেরত দেওয়া হয়:
- ভুল পণ্য, ভুল মডেল বা ভুল সাইজ/রং পাঠানো হয়েছে
- পণ্য ভাঙা, ফাটা বা নষ্ট অবস্থায় এসেছে
- পণ্য কাজ করছে না (ফ্যাক্টরি ত্রুটি)
- অর্ডারের চেয়ে কম পণ্য এসেছে

**এই সব ক্ষেত্রে আসা-যাওয়ার ডেলিভারি চার্জ আমরা দেব।**

## ৩. মন বদলালে (পণ্যে কোনো সমস্যা নেই)
- পণ্য হাতে পাওয়ার ৩ দিনের মধ্যে জানালে নেওয়া যেতে পারে — শর্ত হলো পণ্য একদম অব্যবহৃত, প্যাকেট না খোলা, সব জিনিসপত্র ও বক্সসহ।
- এ ক্ষেত্রে আসা-যাওয়ার ডেলিভারি চার্জ কাস্টমারকে দিতে হবে, বাকি টাকা ফেরত দেওয়া হবে।

## ৪. যেসব পণ্য ফেরত নেওয়া যায় না
- সোল্ডার করা, কাটা, জোড়া লাগানো বা কোনোভাবে ব্যবহার করা ইলেকট্রনিক পার্টস (IC, মডিউল, বোর্ড, কম্পোনেন্ট)
- ভুল ভোল্টেজ/ভুল সংযোগে পুড়ে যাওয়া বা নষ্ট হওয়া পণ্য
- ব্যবহার করা ট্রিমার, শেভার ও ব্যক্তিগত ব্যবহারের পণ্য (স্বাস্থ্যগত কারণে)
- ডিজিটাল পণ্য (কোড, লাইসেন্স, ডাউনলোড) একবার দেওয়া হয়ে গেলে
- কাস্টমারের চাহিদামতো বিশেষভাবে আনা বা বানানো পণ্য
- অফারে পাওয়া ফ্রি উপহার আলাদাভাবে (মূল পণ্য ফেরত দিলে উপহারও ফেরত দিতে হবে)

## ৫. ওয়ারেন্টি
যে পণ্যের পেজে ওয়ারেন্টি লেখা আছে, সেই সময়ের মধ্যে ত্রুটি দেখা দিলে পণ্যের পেজে লেখা নিয়মে (রিপ্লেসমেন্ট বা সার্ভিস) সমাধান করা হবে। ভুল ব্যবহার, পানি লাগা, পড়ে ভাঙা বা নিজে খুলে মেরামত করলে ওয়ারেন্টি থাকে না।

## ৬. কীভাবে রিটার্ন / অভিযোগ করবেন
1. অর্ডারের পেজে "↩️ রিটার্ন / রিফান্ড আবেদন" বাটন চেপে কারণ ও ছবি দিয়ে আবেদন করুন, অথবা "📮 অভিযোগ জানান" পেজ থেকে জানান, অথবা আমাদের ফোন/WhatsApp করুন।
2. আমরা ২৪–৪৮ ঘণ্টার মধ্যে যাচাই করে জানাব কীভাবে পণ্য পাঠাবেন। সব অভিযোগ ৭২ ঘণ্টার মধ্যে সমাধান করা হয়।
3. পণ্যটি সব জিনিসপত্র, বক্স আর ইনভয়েস/চেকলিস্টসহ পাঠাবেন।

## ৭. টাকা কীভাবে, কত দিনে ফেরত পাবেন
- ফেরত আসা পণ্য আমাদের হাতে পৌঁছে যাচাই হওয়ার পর **৭ কর্মদিবসের মধ্যে** টাকা ফেরত দেওয়া হয়।
- আগে টাকা দিয়ে থাকলে আর আমরা পণ্য পাঠাতে না পারলে (স্টক নেই বা অর্ডার বাতিল), **১০ দিনের মধ্যে** পুরো টাকা ফেরত দেওয়া হয়।
- টাকা পাঠানো হয় বিকাশ, নগদ, রকেট বা ব্যাংকে — আপনি যেটা চান। যে পদ্ধতিতে টাকা দিয়েছিলেন, সম্ভব হলে সেভাবেই ফেরত দেওয়া হয়।
- ক্যাশ অন ডেলিভারিতে পণ্য না নিলে কোনো টাকা লাগে না। তবে বারবার কারণ ছাড়া পণ্য ফেরত দিলে পরের অর্ডারে ডেলিভারি চার্জ আগে নেওয়া হতে পারে।

## ৮. প্রি-অর্ডার
প্রি-অর্ডারের পণ্য আসার আগে যেকোনো সময় অর্ডার বাতিল করতে পারবেন। আগে টাকা দিয়ে থাকলে ১০ দিনের মধ্যে পুরো টাকা ফেরত দেওয়া হবে।

কোনো প্রশ্ন থাকলে আমাদের সাথে যোগাযোগ করুন — আমরা সাহায্য করতে প্রস্তুত।`;
    await q(`UPDATE pages SET content=$1 WHERE slug='return-policy' AND content = 'পণ্য হাতে পাওয়ার সময় দেখে নিন। কোনো সমস্যা থাকলে ডেলিভারিম্যানের সামনেই জানান।'`, [RETURNS]);
  },
  // (migration 35) the privacy policy / terms pages still holding the one-line starter text get a full text that says what is
  //      collected, why, where it is kept and who sees it (Digital Commerce Guidelines 2021). Pages the owner edited stay as they are.
  35: async () => {
    const PRIVACY = `আমরা আপনার তথ্যকে গুরুত্ব দিই। এই পেজে লেখা আছে আমরা কী তথ্য নিই, কেন নিই, কোথায় রাখি আর কে দেখতে পায়।

## কী তথ্য নিই
- অর্ডারের সময়: আপনার নাম, মোবাইল নম্বর, ডেলিভারির ঠিকানা (জেলা, থানা, পূর্ণ ঠিকানা) আর বিশেষ নির্দেশনা (দিলে)।
- পেমেন্টের তথ্য: অনলাইনে টাকা দিলে লেনদেনের নম্বর (TrxID)। কার্ড বা বিকাশের পিন/পাসওয়ার্ড আমরা কখনো দেখি না বা রাখি না।
- রিভিউ, প্রশ্ন, রিটার্ন বা অভিযোগ করলে: আপনার লেখা আর দেওয়া ছবি।
- ওয়েবসাইট ব্যবহারের সাধারণ তথ্য: কোন পেজ দেখেছেন, কোন ডিভাইস/ব্রাউজার — সাইট ভালো করা আর বিজ্ঞাপনের জন্য (Facebook, Google ইত্যাদির কুকি/পিক্সেল)।

## কেন নিই
- অর্ডার কনফার্ম করা, প্যাক করা আর আপনার ঠিকানায় পৌঁছে দেওয়া।
- অর্ডারের খবর, OTP কোড, অভিযোগের উত্তর SMS বা কলে জানানো।
- রিটার্ন, রিফান্ড আর অভিযোগের সমাধান করা।
- ভুয়া অর্ডার ও প্রতারণা ঠেকানো।
- আইন অনুযায়ী লেনদেনের হিসাব রাখা।

## কোথায় রাখি
আপনার তথ্য সুরক্ষিত (এনক্রিপ্টেড সংযোগ, পাসওয়ার্ড-সুরক্ষিত) সার্ভারে রাখা হয়। শুধু আমাদের অনুমতিপ্রাপ্ত স্টাফ কাজের প্রয়োজনে দেখতে পারেন। আইন অনুযায়ী লেনদেনের রেকর্ড অন্তত ৬ বছর রাখা হয়।

## কার সাথে শেয়ার করি
আমরা আপনার তথ্য বিক্রি করি না। শুধু অর্ডার পৌঁছাতে যতটুকু দরকার, ততটুকু দেওয়া হয়:
- কুরিয়ার কোম্পানি — নাম, মোবাইল, ঠিকানা (ডেলিভারির জন্য)
- SMS কোম্পানি — মোবাইল নম্বর (SMS পাঠানোর জন্য)
- পেমেন্ট কোম্পানি — অনলাইনে টাকা দিলে
- সরকারি কর্তৃপক্ষ — আইন অনুযায়ী চাইলে

## আপনার অধিকার
আপনার তথ্য দেখতে, ভুল ঠিক করতে বা মুছে ফেলতে চাইলে আমাদের সাথে যোগাযোগ করুন (আইন অনুযায়ী যে রেকর্ড রাখতে হয় সেটা ছাড়া)। কোনো অভিযোগ থাকলে "অভিযোগ জানান" পেজ থেকে জানান — ৭২ ঘণ্টার মধ্যে সমাধান করা হয়।

অর্ডার করার সময় টিক দিয়ে আপনি এই নীতিতে সম্মতি দেন।`;
    const TERMS = `অর্ডার করার মাধ্যমে আপনি নিচের শর্তগুলো মেনে নিচ্ছেন।

## অর্ডার ও দাম
- পণ্যের দাম, ডেলিভারি চার্জ আর মোট টাকা অর্ডার কনফার্মের আগে চেকআউটে দেখানো হয়।
- অর্ডারের পর আমরা কল বা SMS-এ কনফার্ম করি। ভুয়া বা যাচাই করা যায় না এমন অর্ডার বাতিল করার অধিকার আমাদের আছে।
- প্রি-অর্ডারের পণ্য স্টকে এলে পাঠানো হয়; আনুমানিক সময় পণ্যের পেজে লেখা থাকে।

## ডেলিভারি
- ঢাকা সিটির ভেতরে সাধারণত ১-২ দিনে, বাইরে ২-৪ দিনে ডেলিভারি হয় (প্রতিটা পণ্যের পেজে সময় দেখানো আছে)। আইন অনুযায়ী একই শহরে ৫ দিন আর অন্য শহরে ১০ দিনের মধ্যে ডেলিভারি দেওয়া হয়।
- পণ্য হাতে পেয়ে দেখে টাকা দিন। সমস্যা থাকলে ডেলিভারিম্যানের সামনেই জানান।

## রিটার্ন ও রিফান্ড
রিটার্ন নীতি পেজে বিস্তারিত দেখুন। রিফান্ড আপনার দেওয়া বিকাশ/নগদ/ব্যাংকে পাঠানো হয়।

## অভিযোগ
যেকোনো সমস্যা "অভিযোগ জানান" পেজ থেকে জানান — অভিযোগ নম্বর পাবেন, আর ৭২ ঘণ্টার মধ্যে সমাধান করা হবে।

## রিভিউ
শুধু যারা পণ্য হাতে পেয়েছেন তারাই রিভিউ দিতে পারেন। গালিগালাজ, স্প্যাম বা ভুয়া রিভিউ সরিয়ে দেওয়া হয়।`;
    await q(`UPDATE pages SET content=$1 WHERE slug='privacy-policy' AND content LIKE 'আমরা শুধু অর্ডার ডেলিভারির জন্য আপনার নাম, ফোন আর ঠিকানা রাখি।%' AND length(content) < 120`, [PRIVACY]);
    await q(`UPDATE pages SET content=$1 WHERE slug='terms' AND content = 'অর্ডার করার মাধ্যমে আপনি আমাদের শর্তাবলিতে সম্মত হচ্ছেন।'`, [TERMS]);
  },
  // the minimum moved from "each cheap product ৳10" to "the whole order ৳10"
  26: async () => {
    const mo = await one("SELECT value FROM settings WHERE key='min_order'");
    if (!mo || !Number(mo.value)) {
      const old = await one("SELECT value FROM settings WHERE key='small_min_value'");
      await setSetting('min_order', String(Math.round(Number(old && old.value) || 10)));
    }
  },
  // the flash-sale row goes at the top of the home page (owner can move it in Admin → ডিজাইন)
  25: async () => {
    const r = await one<{ value: string }>("SELECT value FROM settings WHERE key='home_sections'");
    let list = [];
    try { list = JSON.parse(r ? r.value : DEFAULT_SETTINGS.home_sections); } catch (_) { list = []; }
    if (Array.isArray(list) && !list.includes('flash')) {
      const at = Math.max(0, list.indexOf('categories') + 1);
      list.splice(at, 0, 'flash');
      await setSetting('home_sections', JSON.stringify(list));
    }
    // reviews got their own permission: whoever could manage marketing keeps managing reviews
    for (const st of await q<{ id: number; permissions: unknown }>(`SELECT id, permissions FROM staff WHERE role<>'owner'`)) {
      const have = Array.isArray(st.permissions) ? st.permissions : [];
      if (have.includes('marketing') && !have.includes('reviews')) await q('UPDATE staff SET permissions=$1 WHERE id=$2', [JSON.stringify([...have, 'reviews']), st.id]);
    }
  },
  // Every brand name already typed on products becomes a brand (one per name, any letter case) and is linked.
  21: async () => {
    const names = await q<{ name: string }>(`SELECT min(trim(brand)) AS name FROM products WHERE trim(coalesce(brand,'')) <> '' GROUP BY lower(trim(brand)) ORDER BY 1`);
    for (const { name } of names) {
      const slug = await uniqueSlug('brands', slugify(name) === 'item' ? 'brand' : slugify(name));
      await q(`INSERT INTO brands(name, slug) VALUES($1,$2) ON CONFLICT DO NOTHING`, [name.slice(0, 60), slug]);
    }
    await q(`UPDATE products p SET brand_id=b.id, brand=b.name FROM brands b WHERE lower(trim(p.brand))=lower(b.name) AND p.brand_id IS NULL`);
  },
  // Permissions became finer (see / add / edit / delete). Staff keep everything they could do before.
  20: async () => {
    const more: Record<string, string[]> = { products: ['products_view', 'products_add', 'products_delete'], inventory: ['inventory_view'], customers: ['customers_view'] };
    for (const s of await q(`SELECT id, permissions FROM staff WHERE role<>'owner'`)) {
      const have = Array.isArray(s.permissions) ? s.permissions : [];
      const next = [...new Set([...have, ...have.flatMap((p: string) => more[p] || [])])];
      if (next.length !== have.length) await q('UPDATE staff SET permissions=$1 WHERE id=$2', [JSON.stringify(next), s.id]);
    }
  },
  11: async () => {
    await setSetting('home_sections', JSON.stringify(['slider', 'trust', 'categories', 'new', 'offers', 'bestsellers', 'popular', 'promo', 'cat_rows', 'budget', 'featured', 'blog']));
  },
  // Sort every existing product into the new main / sub-category tree once (Admin can re-run it any time).
  9: async () => {
    // a brand-new database has no products yet (and no variant columns at this step) — nothing to sort
    if ((await one('SELECT count(*)::int AS n FROM products'))?.n === 0) return;
    // (an "onlyMatched" option was passed here once; apply() never had one — it always moves only matched products)
    try { await $services_autocat.apply(); } catch (e) { console.error('auto-category', e); }
  },
  // Products that have no SKU yet get the next numbers (1, 2, 3 …), oldest first.
  7: async () => {
    const rows = await q(`SELECT id FROM products WHERE coalesce(trim(sku),'')='' ORDER BY id`);
    const top = await one(`SELECT coalesce(max(sku::bigint),0)::bigint AS n FROM products WHERE sku ~ '^[0-9]{1,15}$'`);
    let n = Number(top ? top.n : 0);
    for (const r of rows) { n++; await q('UPDATE products SET sku=$1 WHERE id=$2', [String(n), r.id]); }
    await setSetting('sku_counter', String(n));
  },
  1: async () => {
    // Move old single product images (base64 text) into the media table.
    await pg.exec(`
      INSERT INTO media(mime, data, owner_type, owner_id, sort)
      SELECT substring(image from 6 for position(';' in image) - 6),
             decode(substring(image from position(',' in image) + 1), 'base64'), 'product', id, 0
      FROM products WHERE image LIKE 'data:image/%;base64,%' AND image_id IS NULL;
      UPDATE products p SET image_id = m.id FROM media m
        WHERE m.owner_type = 'product' AND m.owner_id = p.id AND p.image_id IS NULL;
      UPDATE products SET image = NULL WHERE image IS NOT NULL AND image_id IS NOT NULL;
      UPDATE orders SET payment_status = 'paid', paid_amount = total WHERE status = 'delivered' AND payment_status = 'unpaid';
    `);
    // Owner account from the old single admin password.
    const old = await one("SELECT value FROM settings WHERE key='admin_password'");
    const hasStaff = await one('SELECT id FROM staff LIMIT 1');
    if (old && old.value && !hasStaff) {
      await q(`INSERT INTO staff(name, username, password, role, permissions) VALUES('মালিক', 'admin', $1, 'owner', '[]')`, [old.value]);
    }
    // Customers from past orders.
    await pg.exec(`
      INSERT INTO customers(name, phone, address, created_at)
      SELECT DISTINCT ON (phone) customer_name, phone, address, created_at FROM orders ORDER BY phone, created_at DESC
      ON CONFLICT (phone) DO NOTHING;
      UPDATE orders o SET customer_id = c.id FROM customers c WHERE c.phone = o.phone AND o.customer_id IS NULL;
    `);
    // Default money accounts and the delivery charges the owner asked for.
    const acc = await one('SELECT id FROM accounts LIMIT 1');
    if (!acc) {
      await pg.exec(`INSERT INTO accounts(name, type, sort) VALUES ('ক্যাশ (হাতে)', 'cash', 0), ('ব্যাংক অ্যাকাউন্ট', 'bank', 1), ('বিকাশ', 'mobile', 2), ('নগদ', 'mobile', 3);`);
    }
    await setMany({ delivery_dhaka: '60', delivery_outside: '110' });
    await q(`INSERT INTO pages(title, slug, content, sort) VALUES
      ('আমাদের সম্পর্কে', 'about', 'এখানে আপনার দোকানের গল্প লিখুন। Admin → স্টোর ডিজাইন → পেজ থেকে এডিট করুন।', 0),
      ('রিটার্ন ও রিফান্ড নীতি', 'return-policy', 'পণ্য হাতে পাওয়ার সময় দেখে নিন। কোনো সমস্যা থাকলে ডেলিভারিম্যানের সামনেই জানান।', 1),
      ('প্রাইভেসি পলিসি', 'privacy-policy', 'আমরা শুধু অর্ডার ডেলিভারির জন্য আপনার নাম, ফোন আর ঠিকানা রাখি। কারো সাথে শেয়ার করি না।', 2),
      ('শর্তাবলি', 'terms', 'অর্ডার করার মাধ্যমে আপনি আমাদের শর্তাবলিতে সম্মত হচ্ছেন।', 3)
      ON CONFLICT (slug) DO NOTHING`);
  },
};
// (2026-12-05) the about page: replace only the untouched starter text
MIGRATION_STEPS[MIGRATIONS.findIndex((m) => m.includes('about page starter text → real text')) + 1] = async () => {
  const ABOUT = `**সবমিলবে (Shobmilbe)** একটি বাংলাদেশি অনলাইন দোকান। ইলেকট্রনিক্স পার্টস থেকে প্রতিদিনের দরকারি জিনিস — যা খুঁজছেন, এক জায়গায় যেন সব মেলে, সেই চিন্তা থেকেই নাম "সবমিলবে"।

## আমরা কী বিক্রি করি
- **ইলেকট্রনিক্স কম্পোনেন্ট:** রেজিস্টর, ক্যাপাসিটর, ডায়োড, ট্রানজিস্টর, আইসি, রিলে, এলইডি আর আরও অনেক কিছু
- **মডিউল ও বোর্ড:** সেন্সর, ডিসপ্লে, আরডুইনো ও ডেভেলপমেন্ট বোর্ড, পাওয়ার কনভার্টার, অ্যামপ্লিফায়ার, চার্জিং ও বিএমএস বোর্ড
- **সোল্ডারিং ও টুলস:** সোল্ডারিং আয়রন, টিপ, সোল্ডার তার, ফ্লাক্স, মাল্টিমিটার আর মেরামতের যন্ত্রপাতি
- **রিমোট:** বিভিন্ন কোম্পানির এসি, টিভি আর সেট-টপ বক্স রিমোট
- **ইলেকট্রিক্যাল, মোটর ও পাম্প, হোম অ্যাপ্লায়েন্সের পার্টস, প্যাকেজিং আর ফ্যাশন** সহ প্রতিদিনের দরকারি জিনিস

## কেন সবমিলবে
- **এক পিস থেকেই কেনা যায়:** দাম লেখা থাকে প্রতি পিসের, যতগুলো লাগে ততগুলোই নিন
- **সারা বাংলাদেশে হোম ডেলিভারি:** বিশ্বস্ত কুরিয়ারে পাঠানো হয়, পণ্য হাতে পেয়ে দেখে টাকা দেওয়া যায় (ক্যাশ অন ডেলিভারি)
- **পরিষ্কার তথ্য:** প্রতিটি পণ্যের পেজে দাম, ছবি, ডেলিভারির সময় আর ওয়ারেন্টি (থাকলে) লেখা থাকে
- **সমস্যার দায়িত্ব নিই:** ভুল বা ত্রুটিপূর্ণ পণ্য হলে রিটার্ন ও রিফান্ড নীতি অনুযায়ী বদলে দেওয়া হয় বা টাকা ফেরত দেওয়া হয়

## শেখার জায়গাও
যারা ইলেকট্রনিক্স শিখছেন — স্কুল-কলেজ-বিশ্ববিদ্যালয়ের শিক্ষার্থী বা শখের কারিগর — তাদের জন্য আছে **ইলেকট্রনিক্স পাঠশালা** (সহজ বাংলায় পাঠ) আর **ইলেকট্রনিক্স টুলস ও ক্যালকুলেটর** (রেজিস্টর কালার কোড, ক্যাপাসিটর ইত্যাদি)। ব্লগে পণ্য বাছাই আর ব্যবহারের গাইডও পাবেন।

## ঠিকানা ও যোগাযোগ
- **ঠিকানা:** মধ্য বাড্ডা, ঢাকা (শুধু অনলাইনে বিক্রি — সরাসরি দেখার দোকান নেই)
- ফোন, WhatsApp আর ইমেইল পেজের নিচে দেওয়া আছে। কোনো প্রশ্ন বা সমস্যায় "অভিযোগ / সমস্যা জানান" পেজ থেকেও জানাতে পারেন।

আপনার কেনাকাটা সহজ আর নির্ভরযোগ্য করাই আমাদের লক্ষ্য। সবমিলবে-র সাথে থাকার জন্য ধন্যবাদ।`;
  await q(`UPDATE pages SET content=$1 WHERE slug='about' AND content LIKE 'এখানে আপনার দোকানের গল্প লিখুন।%' AND length(content) < 120`, [ABOUT]);
};
// (the migration that adds products.name_bn) every product already in the shop gets its Bangla name
MIGRATION_STEPS[MIGRATIONS.findIndex((m) => m.includes('ADD COLUMN IF NOT EXISTS name_bn text')) + 1] = async () => {
  const rows = await q<{ id: number; name: string }>(`SELECT id, name FROM products WHERE name_bn=''`);
  for (let i = 0; i < rows.length; i += 200) {
    const part = rows.slice(i, i + 200).map((r) => ({ id: r.id, bn: bnTitle(r.name) }));
    await q(`UPDATE products p SET name_bn=x.bn FROM jsonb_to_recordset($1::jsonb) AS x(id int, bn text) WHERE p.id=x.id AND p.name_bn=''`, [JSON.stringify(part)]);
  }
};

const SEED_CATEGORIES = [
  ['ইলেকট্রনিক্স', 'electronics', '📟'], ['সার্কিট', 'circuits', '🧩'], ['কম্পোনেন্ট', 'components', '🔋'],
  ['সোল্ডারিং', 'soldering', '🔥'], ['ইলেকট্রিক্যাল', 'electrical', '🔌'], ['ফ্যাশন', 'fashion', '👕'],
];
const SEED_PRODUCTS = [
  ['CA6928 Bluetooth Audio Module', 'electronics', 250, 300, 170, '🔊', true, 'পুরনো স্পিকার বা অ্যামপ্লিফায়ারকে ব্লুটুথ স্পিকার বানাতে এই মডিউল লাগান। ৫ ভোল্টে চলে, পরিষ্কার স্টেরিও সাউন্ড।'],
  ['PAM8403 Mini Amplifier Board', 'circuits', 120, null, 70, '🎵', true, '৫ ভোল্টের ছোট স্টেরিও অ্যামপ্লিফায়ার বোর্ড, প্রতি চ্যানেলে ৩ ওয়াট। ছোট স্পিকার প্রজেক্টের জন্য উপযুক্ত।'],
  ['12V DC-DC Converter', 'electrical', 180, null, 110, '⚡', true, 'ভোল্টেজ কমিয়ে বা বাড়িয়ে স্থির ১২ ভোল্ট দেয়। ব্যাটারি আর সোলার প্রজেক্টে কাজে লাগে।'],
  ['1000µF Capacitor', 'components', 25, null, 12, '🔋', false, '১০০০ মাইক্রোফ্যারাড ইলেকট্রোলাইটিক ক্যাপাসিটর। পাওয়ার সাপ্লাই ফিল্টারিংয়ের জন্য।'],
  ['Soldering Iron 60W', 'soldering', 350, 420, 240, '🔥', true, '৬০ ওয়াট সোল্ডারিং আয়রন, তাপমাত্রা নিয়ন্ত্রণসহ। দ্রুত গরম হয়, হাতে আরামদায়ক।'],
  ['Bridge Rectifier', 'components', 30, null, 15, '🔌', false, 'এসি থেকে ডিসি করার জন্য ব্রিজ রেক্টিফায়ার। পাওয়ার সাপ্লাই বানাতে দরকার।'],
  ['Inverter Circuit Board', 'circuits', 650, 750, 450, '🔧', true, '১২ ভোল্ট ব্যাটারি থেকে এসি পাওয়ার তৈরির ইনভার্টার বোর্ড।'],
  ['DC Motor 3V–9V', 'electrical', 90, null, 50, '⚙️', false, '৩ থেকে ৯ ভোল্টে চলা ছোট ডিসি মোটর। খেলনা, রোবট আর সায়েন্স প্রজেক্টের জন্য।'],
];

async function seed(): Promise<void> {
  for (const [i, [name, slug, icon]] of SEED_CATEGORIES.entries()) {
    await q('INSERT INTO categories(name,slug,icon,sort) VALUES($1,$2,$3,$4) ON CONFLICT (slug) DO NOTHING', [name, slug, icon, i]);
  }
  for (const [i, [name, cat, price, oldPrice, cost, emoji, featured, desc]] of SEED_PRODUCTS.entries()) {
    await q(
      `INSERT INTO products(name,slug,category_id,price,old_price,cost_price,stock,description,short_description,emoji,featured,sku)
       VALUES($1,$2,(SELECT id FROM categories WHERE slug=$3),$4,$5,$6,25,$7,$7,$8,$9,$10) ON CONFLICT (slug) DO NOTHING`,
      [name, slugify(name), cat, price, oldPrice, cost, desc, emoji, featured, 'SM-' + String(1001 + i)]);
  }
}

let ready: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await pg.exec(BASE);
      const v = await one("SELECT value FROM settings WHERE key='schema_version'");
      if (!v || Number(v.value) < MIGRATIONS.length) {
        // Only one server instance migrates at a time. The lock lives inside one transaction, so it also
        // works through a connection pooler (the database host), and is released even if this copy is cut off.
        await tx(async () => {
          await q('SELECT pg_advisory_xact_lock(726201)');
          const fresh = (await one('SELECT count(*)::int AS n FROM categories'))?.n === 0;
          const cur = await one("SELECT value FROM settings WHERE key='schema_version'");
          let version = cur ? Number(cur.value) : 0;
          for (let i = version; i < MIGRATIONS.length; i++) {
            await pg.exec(MIGRATIONS[i]);
            if (MIGRATION_STEPS[i + 1]) await MIGRATION_STEPS[i + 1]();
            version = i + 1;
            await setSetting('schema_version', String(version));
          }
          if (fresh) await seed();
        });
      }
      const secret = await one("SELECT value FROM settings WHERE key='session_secret'");
      if (!secret) {
        await q("INSERT INTO settings(key,value) VALUES('session_secret',$1) ON CONFLICT DO NOTHING", [crypto.randomBytes(32).toString('hex')]);
      }
      // With ENCRYPTION_KEY set: lock any saved password / API key that is still plain text.
      if (security.hasKey()) {
        const rows = await q('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [[...ENCRYPTED_KEYS]]);
        for (const r of rows) {
          if (r.value && !security.isEncrypted(r.value)) await q('UPDATE settings SET value=$1 WHERE key=$2', [security.encrypt(r.value), r.key]);
        }
        // first time only; after a key change loadSettings() brings it up to date once nothing old is left
        const fp = await one("SELECT value FROM settings WHERE key='enc_key_fp'");
        if (!fp) await q("INSERT INTO settings(key,value) VALUES('enc_key_fp',$1) ON CONFLICT DO NOTHING", [security.keyFingerprint()]);
      }
      await lockPublicApi().catch((e: Error) => console.error('lockPublicApi', e.message));
    })().catch((e: Error) => { ready = null; throw e; });
  }
  return ready;
}

// 🔒 the database host opens every table in the "public" schema to its automatic web API (the "Data API": anyone holding the
// project's URL and public "anon" key can read / change rows) unless Row-Level Security is on. This shop never uses
// that API — the website talks to the database directly with its own password — so the API gets nothing at all:
//   • Row-Level Security is switched on for every table (no rules = the API sees no rows). The shop's own login owns
//     the tables, and an owner is not held back by Row-Level Security, so the shop works exactly as before.
//   • The API's built-in logins (anon, authenticated) lose every right on the tables, now and for tables made later.
// Runs at every start (cheap: it only acts when a table is still open), so new tables are closed automatically.
// On a database without these logins (plain Postgres) only the Row-Level Security part runs, harmlessly.
async function lockPublicApi(): Promise<void> {
  const open = await one(`SELECT
      (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity AND pg_get_userbyid(c.relowner)=current_user)::int AS tables,
      (SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema='public' AND grantee IN ('anon','authenticated'))::int AS grants`);
  if (!open || (!open.tables && !open.grants)) return;
  await pg.exec(`DO $lock$
DECLARE r record; who text;
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity AND pg_get_userbyid(c.relowner)=current_user
  LOOP
    BEGIN EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname); EXCEPTION WHEN others THEN NULL; END;
  END LOOP;
  FOREACH who IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = who) THEN
      BEGIN
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', who);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', who);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', who);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', who);
      EXCEPTION WHEN others THEN NULL; END;
    END IF;
  END LOOP;
END $lock$;`);
  console.log(`lockPublicApi: closed ${open.tables} table(s), removed ${open.grants} API right(s)`);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const DEFAULT_SETTINGS: Record<string, string> = {
  store_name: 'সবমিলবে',
  tagline: 'ইলেকট্রনিক্স কম্পোনেন্ট থেকে প্রতিদিনের দরকারি জিনিস, সবই এক জায়গায়।',
  hero_title: 'দরকারি সব পার্টস, এক দোকানে',
  notice: '🚚 সারা বাংলাদেশে হোম ডেলিভারি, পণ্য হাতে পেয়ে টাকা দিন',
  phone: '', whatsapp: '', email: '', address: '',
  show_phone: '1', pp_whatsapp: '1', // on/off: phone number on the site, WhatsApp button on product pages
  max_qty_per_item: '10', // most of one product a customer can order online
  // cheap parts (৳0.25-৳5) may be bought up to small_max_value worth; the minimum is on the whole order (min_order)
  small_qty_on: '1', small_max_price: '5', small_min_value: '10', small_max_value: '100',
  site_url: '',
  ai_staff_on: '1', ai_staff_hour: '9', ai_staff_email: '1', ai_write_on: '1', ai_write_auto: '1', ai_write_daily: '30', ai_work_from: '9', ai_work_to: '18',
  autopost_on: '0', autopost_fb: '1', autopost_ig: '0', autopost_hours: '11,20', autoblog_on: '0', autoblog_min: '5', autoblog_new_week: '2',
  delivery_dhaka: '60', delivery_outside: '110', free_delivery_min: '0',
  dhaka_city_areas: '', // JSON list; empty = default Dhaka Metropolitan thanas
  order_prefix: 'SM',
  min_order: '10',
  max_orders_per_phone_day: '5',
  block_message: 'দুঃখিত, এই নম্বর থেকে অনলাইনে অর্ডার নেওয়া যাচ্ছে না। অর্ডার করতে আমাদের কল করুন।',
  low_stock_default: '3',
  copy_protect: '1',
  copy_title: '0', // owner's switch: while on, product names can be copied even with copy protection
  shop_glass: '0', // owner's switch (Admin → লোগো, রং ও হোমপেজ): the shop in the admin's glass look
  photo_download: '0', // owner's switch: while on, the big photo viewer on product pages shows a JPG download button
  // look & feel
  color_primary: '#0866D6', color_accent: '#F5A524',
  logo_id: '', favicon_id: '', og_image_id: '',
  grid_cols: '4', show_buy_now_on_card: '1', show_cat_strip: '1',
  // visitor analytics
  visitor_tracking: '1', visitor_exclude_admin: '1', visitor_keep_days: '60', draft_capture_on: '1', guard_on: '1', customer_delete_on: '0',
  home_sections: '["slider","trust","categories","flash","new","offers","bestsellers","popular","promo","cat_rows","budget","featured"]',
  header_menu: '[{"label":"সব পণ্য","url":"/products"},{"label":"অফার","url":"/products?sort=offer"},{"label":"ব্লগ","url":"/blog"},{"label":"অর্ডার ট্র্যাক","url":"/track"}]',
  footer_about: '',
  footer_links: '[]',
  // marketing
  seo_title: '', seo_description: '', seo_keywords: '',
  fb_pixel_id: '', fb_capi_token: '', fb_domain_verification: '', fb_test_code: '',
  tiktok_pixel_id: '', tiktok_events_token: '', tiktok_domain_verification: '',
  gtm_id: '', ga4_id: '', google_site_verification: '', bing_site_verification: '',
  custom_head: '', custom_body: '',
  verification_files: '[]',
  social_facebook: '', social_instagram: '', social_threads: '', social_youtube: '', social_tiktok: '', social_linkedin: '',
  social_x: '', social_pinterest: '', social_telegram: '', social_whatsapp_channel: '',
  chat_whatsapp_button: '1', chat_messenger_page: '', chat_tawk_property: '', chat_tawk_widget: 'default', chat_script: '',
  // 🙋 help button (lib/models/helpbot.ts): on; help_items empty = the suggested answers made from the settings
  help_on: '1', help_track: '1', help_items: '',
  // 🎤 voice messages from customers (help button) and how long recordings are kept (lib/models/voice.ts)
  voice_on: '1', voice_keep_days: '90',
  // payments
  pay_cod: '1', pay_cod_note: 'পণ্য হাতে পেয়ে টাকা দিন',
  pay_bkash: '0', bkash_sandbox: '1', bkash_app_key: '', bkash_app_secret: '', bkash_username: '', bkash_password: '',
  bkash_account_id: '', ssl_account_id: '',
  pay_ssl: '0', ssl_sandbox: '1', ssl_store_id: '', ssl_store_password: '',
  pay_manual: '0', manual_bkash: '', manual_nagad: '', manual_rocket: '', manual_upay: '', manual_type: 'Personal',
  manual_note: 'নিচের নম্বরে Send Money করে Transaction ID লিখুন।',
  // courier
  courier_default: '', courier_auto_send: '0',
  steadfast_api_key: '', steadfast_secret_key: '', steadfast_base_url: 'https://portal.packzy.com/api/v1', steadfast_webhook_token: '',
  pathao_client_id: '', pathao_client_secret: '', pathao_username: '', pathao_password: '', pathao_store_id: '', pathao_sandbox: '0',
  pathao_token: '', pathao_token_expires: '', pathao_webhook_secret: '',
  redx_token: '', redx_sandbox: '0', redx_pickup_store_id: '',
  carrybee_client_id: '', carrybee_client_secret: '', carrybee_client_context: '', carrybee_store_id: '', carrybee_sandbox: '0',
  // accounting
  vat_mode: 'none', vat_rate: '15', vat_bin: '', tin: '', trade_license: '',
  // live sports scores
  live_cricket: '0', live_football: '0', live_nav_label: 'লাইভ স্কোর', live_refresh: '20', live_football_leagues: '', live_cricket_leagues: '', live_cricket_always_bd: '1', live_mini: '1', nav_live: '1', nav_cart: '1', foot_products: '1', foot_offer: '1', foot_track: '1', foot_blog: '1', foot_contact: '1',
  live_cricket_source: 'auto', live_cricket_embed: '', live_football_source: 'auto', live_football_embed: '',
  // product feeds for Google Merchant Center and Facebook catalog
  briefing_on: '1', briefing_time: '08:30', briefing_plan: '',
  feed_google_token: '', feed_facebook_token: '', feed_brand: '', feed_condition: 'new', feed_include_out: '1',
  feed_google_category: '', feed_shipping: '', feed_title_lang: 'name',
  // duplicate product guard
  dup_guard: '1', dup_level: 'normal',
  // domain
  custom_domain: '',
  // owner notifications (Admin → নোটিফিকেশন): e-mail via Gmail App Password, Telegram via the shop's bot
  notify_email: '', gmail_app_password: '', tg_owner_chat: '', tg_owner_code: '',
  // customer sign-up codes may go from their own Gmail (Admin → কাস্টমার অ্যাকাউন্ট); empty = use the one above
  acct_gmail: '', acct_gmail_password: '',
  // 🌍 দেশ ব্লক (Admin → ভিজিটর অ্যানালিটিক্স → 🌍 দেশ ব্লক): off until the owner ticks countries and switches it on
  geo_lock_on: '0', geo_allow: 'BD', geo_tz_check: '1', geo_vpn_home: '0',
  autopost_engage: '1', autopost_pick: 'demand', autopost_link_comment: '1',
  notify_order_email: '1', notify_order_wa: '1', notify_security: '1', notify_owner_login: '1',
  // English version (Admin → স্টোর ডিজাইন → ভাষা): switch near the cart, default language, machine translation
  i18n_on: '0', i18n_default: 'bn', i18n_auto: '1', i18n_google_key: '', i18n_rev: '1', admin_i18n_on: '1',
  // admin logins (Admin → নিরাপত্তা): unused login logs out after this many hours; staff must use the authenticator code
  session_idle_hours: '72', staff_2fa_required: '0',
  // "নতুন" badge: products added within this many days (0 = only the ones ticked by hand)
  new_badge_days: '14',
  notify_low_stock: '1', // message the owner when a product runs low (at most once a day per product)
  // reviews: only from delivered orders (order page); shown after the owner/staff approves (auto = show at once)
  reviews_on: '1', reviews_auto_approve: '0',
  // wishlist (♡) on product cards and pages
  wishlist_on: '1',
  // loyalty points: 1 point for every ৳earn_per spent (given when the order is delivered); 1 point = ৳point_value off
  loyalty_on: '0', loyalty_earn_per: '100', loyalty_point_value: '1', loyalty_min_redeem: '50', loyalty_max_pct: '20',
  // SMS to customers (bulksmsbd.net style API, or any "link" API with {to} and {message})
  // 🔐 চেকআউট OTP (Admin → অর্ডার ও কাস্টমার → চেকআউট OTP): the order goes in only after the SMS code is typed.
  //    One switch: off = no box, orders as before; on = no order without the code (strict, even if SMS has trouble).
  //    remember = days this browser needn't ask again for a checked number; cap = most codes per day (protects the SMS balance).
  co_otp_on: '0', acct_phone_otp: '1', co_otp_sms: '', co_otp_remember_days: '30', co_otp_daily_cap: '500', co_otp_webotp: '0',
  sms_log_clear_on: '0',
  // 🔎 filters on shop lists (price / brand / in stock)
  ui_filters: '1',
  // 📩 unfinished checkout: one reminder SMS after `after` minutes (never at night, once per number in 3 days)
  draft_sms_on: '0', draft_sms_after: '60',
  draft_sms_tpl: '{shop}: আপনার অর্ডারটি এখনো সম্পন্ন হয়নি। পণ্যগুলো রাখা আছে — এখানে চেপে শেষ করুন: {link}',
  // 🛒 কার্ট রিমাইন্ডার (lib/services/cartremind.ts) — on from the start (owner, 2026-11-24); its words: cartremind.DEFAULT_TEXT
  cart_remind_on: '1',
  // 🚚 delivery time shown on product pages and at checkout (law: same city ≤5 days, other city ≤10 days)
  del_days_dhaka: '1-2', del_days_outside: '2-4', del_cutoff_hour: '17',
  // ✅ checkout tick box: the customer agrees to the use of their details (Digital Commerce Guidelines 2021)
  consent_on: '1',
  // 🔔 "দাম কমলে জানাও" box on product pages; 🧰 project kits page; 🛡️ online warranty claims; 🔧 spec filters; ✨ "আপনার জন্য"
  // 🎓 free electronics classes at /learn and the AI teacher on them (owner, 2026-11-27)
  learn_on: '1', learn_tutor_on: '1',
  titlefix_on: '0', titlefix_auto: '1', titlefix_per_tick: '8',
  descfix_on: '1', descfix_auto: '1', descfix_per_tick: '3',
  // 🧮 electronics tools at /tools; tools_off = the keys of tools switched off (lib/data/tools.ts)
  tools_on: '1', tools_off: '',
  price_alert_on: '1', kits_on: '1', warranty_claims_on: '1', ui_spec_filters: '1', for_you_on: '1',
  // 🙋 customers may cancel / change name, number, address themselves until the parcel goes to the courier
  self_service_on: '1',
  // 📸 customers may add up to 3 photos to a review
  review_photos_on: '1',
  // ⏳ pre-order: extra words shown under every pre-order product (e.g. advance payment rules)
  preorder_note: '',
  // 📮 complaints: a form for customers; to be solved within complaint_hours (law: 72)
  complaints_on: '1', complaint_hours: '72', complaint_sms_on: '1',
  sms_on: '0', sms_provider: 'ownapp', sms_api_key: '', sms_sender_id: '', smsgw_phones: '0', smsgw_main: '', smsgw_pair: '',
  // 📣 offer SMS allowance (free own-SIM plans keep room for checkout codes); 0 = no limit
  sms_mkt_day: '15', sms_mkt_month: '100',
  // 📧 ইমেইল মার্কেটিং (services/mailer.js): off until the owner switches it on in Admin → মার্কেটিং → ইমেইল
  email_mkt_on: '0', email_mkt_provider: 'brevo', brevo_api_key: '', email_mkt_from: '', email_mkt_from_name: '', email_mkt_day: '280',
  email_sub_box: '1', email_co_box: '1', email_auto_welcome: '1', email_welcome_text: '', email_auto_weekly: '1', email_weekly_day: '5',
  email_weekly_hour: '10', email_auto_review: '1', email_auto_winback: '1', email_winback_days: '60', email_winback_text: '',
  sms_on_placed: '1', sms_on_confirmed: '1', sms_on_shipped: '1', sms_on_delivered: '0',
  sms_tpl_placed: '{shop}: আপনার অর্ডার {code} পেয়েছি। মোট {total}। শীঘ্রই কল করে কনফার্ম করা হবে।',
  sms_tpl_confirmed: '{shop}: অর্ডার {code} কনফার্ম হয়েছে। শীঘ্রই পাঠানো হবে। ধন্যবাদ!',
  sms_tpl_shipped: '{shop}: অর্ডার {code} কুরিয়ারে দেওয়া হয়েছে। {tracking}',
  sms_tpl_delivered: '{shop}: অর্ডার {code} ডেলিভারি হয়েছে। ধন্যবাদ!{points} রিভিউ দিন: {link}',
  // delivery: extra zones (JSON [{name, fee, half, perKg, districts: [...]}]) and, like the couriers price it, a price for
  // parcels up to 500 g (0 = same as the 1 kg price) and an extra charge for each started kilo above 1 kg (owner, 2026-11-23;
  // Steadfast/Pathao publish about ৳15-20 a kilo inside Dhaka and ৳20-25 outside — the owner sets their own rates)
  delivery_zones: '[]', delivery_dhaka_half: '0', delivery_dhaka_kg: '20', delivery_outside_half: '0', delivery_outside_kg: '25',
  // cash on delivery: delivery charge sent first by bKash/Nagad — off / new (first order only) / all
  cod_advance: 'off', cod_advance_note: 'ভুয়া অর্ডার ঠেকাতে শুধু ডেলিভারি চার্জটা আগে বিকাশ/নগদে Send Money করুন। বাকি টাকা পণ্য হাতে পেয়ে দেবেন।',
  // customer groups the owner can pick from (comma separated)
  customer_groups: 'Regular, Wholesale, VIP, Office/Institution', vip_spend: '5000',
};
// the shop's show/hide switches (Admin → স্টোর ডিজাইন → দোকানে কী দেখাবে): all on unless switched off
for (const [k, v] of Object.entries($services_uiswitch.DEFAULTS)) if (!(k in DEFAULT_SETTINGS)) DEFAULT_SETTINGS[k] = String(v);

const SECRET_KEYS = new Set(['session_secret', 'admin_password', 'fb_capi_token', 'tiktok_events_token', 'bkash_app_secret',
  'bkash_password', 'ssl_store_password', 'steadfast_secret_key', 'pathao_client_secret', 'pathao_password',
  'pathao_token', 'redx_token', 'carrybee_client_secret', 'carrybee_client_context', 'gmail_app_password', 'acct_gmail_password', 'callmebot_key', 'reset_mail_token', 'push_vapid_private', 'i18n_google_key', 'sms_api_key', 'cf_api_token', 'autocall_api_key', 'fraudbd_api_key', 'autopost_page_token', 'autopost_app_secret', 'telegram_bot_token', 'brevo_api_key', 'sentry_dsn', 'whiten_gh_token', 'ai_gemini_key',
  'social_threads_secret', 'social_threads_token', 'social_pinterest_secret', 'social_pinterest_token', 'social_pinterest_refresh',
  'social_youtube_secret', 'social_youtube_token', 'social_youtube_refresh', 'social_tiktok_secret', 'social_tiktok_token', 'social_tiktok_refresh']);

// Passwords and API keys are stored encrypted (AES-256-GCM) when ENCRYPTION_KEY is set on the server.
// session_secret is left out on purpose: if the key were ever removed, nobody could log in.
const ENCRYPTED_KEYS = new Set([...SECRET_KEYS, 'bkash_app_key', 'steadfast_api_key', 'steadfast_webhook_token', 'pathao_webhook_secret']
  .filter((k) => k !== 'session_secret'));
// Shop pages share one copy for up to 15 s (lib/cache.ts); admin pages and changes always read fresh.
function getSettings(): Promise<Settings> { return memo('settings', loadSettings); }
async function loadSettings(): Promise<Settings> {
  const rows = await q<{ key: string; value: string | null }>('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS } as Settings; // session_secret is always there (ensureReady makes it)
  let locked = 0;
  const lockedKeys: string[] = [];
  rows.forEach((r) => {
    if (r.value === null) return;
    if (security.isEncrypted(r.value)) {
      const v = security.decrypt(r.value);
      if (!v) { locked += 1; lockedKeys.push(r.key); }
      s[r.key] = v;
    } else {
      s[r.key] = r.value;
    }
  });
  // tells the admin dashboard to warn if the key went missing or was changed
  s.__secrets_locked = locked ? String(locked) : '';
  s.__secrets_locked_keys = lockedKeys.join(',');
  // 🔑 enc_key_fp is the fingerprint of the key the saved secrets are locked with. After ENCRYPTION_KEY was changed
  // the security page warns for as long as something locked with the old key is left. Once nothing is (the owner
  // typed each one again or pressed "মুছে দিন"), the new key is the shop's key: its fingerprint is saved here by
  // itself and the warning goes away. Never lets a settings read fail.
  if (!locked && security.hasKey() && s.enc_key_fp !== security.keyFingerprint()) {
    try {
      if (!(await staffCodesLocked()).length) {
        const fp = security.keyFingerprint();
        await q("INSERT INTO settings(key,value) VALUES('enc_key_fp',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [fp]);
        s.enc_key_fp = fp;
      }
    } catch (e) { console.error('enc_key_fp', (e as Error).message); }
  }
  return s;
}
/** Staff whose authenticator code (two-step login, switched on) was locked with another key and can't be read any
 * more — the only thing besides the settings above that ENCRYPTION_KEY locks. The owner's login uses the passkey. */
async function staffCodesLocked(): Promise<string[]> {
  const rows = await q<{ name: string; username: string; totp_secret: string }>(
    "SELECT name, username, totp_secret FROM staff WHERE totp_on AND role <> 'owner' AND totp_secret LIKE 'enc:v1:%' ORDER BY id");
  return rows.filter((r) => !security.decrypt(r.totp_secret)).map((r) => r.name || r.username);
}
async function setSetting(key: string, value: unknown): Promise<void> {
  const v = String(value ?? '');
  await q('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value',
    [key, ENCRYPTED_KEYS.has(key) ? security.encrypt(v) : v]);
}
async function setMany(obj: Record<string, unknown>): Promise<void> {
  for (const [k, v] of Object.entries(obj)) await setSetting(k, v);
}
/** a setting the admin saves as JSON (a list, a map …), or the fallback when it is missing or broken. The caller says
 * what shape that admin page saves (T); without one it is unknown. */
function jsonSetting<T = unknown>(settings: Settings, key: string, fallback: T | unknown[] = []): T {
  try { const v: unknown = JSON.parse(settings[key] || ''); return (v ?? fallback) as T; } catch (_) { return fallback as T; }
}

// ---------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------
async function logActivity(staffId: number | null | undefined, action: string, entity = '', entityId: number | string | null = null, detail: unknown = ''): Promise<void> {
  try {
    await q('INSERT INTO activity_log(staff_id, action, entity, entity_id, detail) VALUES($1,$2,$3,$4,$5)',
      [staffId || null, action, entity, entityId, String(detail || '').slice(0, 500)]);
  } catch (e) { console.error('activity log failed', (e as Error).message); }
}
async function logIntegration(service: string, action: string, ok: unknown, message: unknown = '', ref: unknown = ''): Promise<void> {
  try {
    await q('INSERT INTO integration_logs(service, action, ok, message, ref) VALUES($1,$2,$3,$4,$5)',
      [service, action, !!ok, String(message || '').slice(0, 1000), String(ref || '')]);
  } catch (e) { console.error('integration log failed', (e as Error).message); }
}

async function uniqueSlug(table: string, base: string, exceptId: number | null = null): Promise<string> {
  let slug = base;
  for (let i = 2; i < 200; i++) {
    const row = await one(`SELECT id FROM ${table} WHERE slug=$1`, [slug]);
    if (!row || row.id === exceptId) return slug;
    slug = `${base}-${i}`;
  }
  return `${base}-${randomCode(4).toLowerCase()}`;
}

export { pg, q, one, tx, txRetry, ensureReady, getSettings, staffCodesLocked, setSetting, setMany, jsonSetting, logActivity, logIntegration, uniqueSlug };
