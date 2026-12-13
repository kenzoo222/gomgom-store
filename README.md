# GomGom Store — site + admin dashboard

Live: https://gomgom-store.pages.dev/ · Admin: https://gomgom-store.pages.dev/admin/

Cloudflare Pages project `gomgom-store` (unchanged), D1 database `gomgom-db`.

## What the owner can edit

From her phone at `/admin`: product name (Arabic + English), short description (Arabic + English),
price, optional "before discount" price (shown struck through next to the price when it is higher
than the price), the photo (chosen from the 11 store photos already in the repo), visibility
(hide/show without deleting), display order (↑/↓), add a new product, delete a product.
Saved changes appear on the public page at the next load.

The editor also has a colours section: add a colour, name it in Arabic (English optional), give it its
own photo from the device, reorder it with ↑/↓, or remove it with ✕. A colour with no photo shows the
product's own photo. Colours are saved with the product when the owner presses حفظ.

Not included: editing the hero/footer copy, extra admin accounts, self-service password reset.

## Layout

- `site/` — the Pages output directory. `index.html` is the original page with one change: the
  product grid is rendered from `GET /api/products`, with the built-in 11-product list as fallback
  when the API fails. `site/admin/index.html` is the admin UI (Arabic, mobile-first).
  `site/_headers` pins the HTML content type; `site/_routes.json` limits Functions to `/api/*`.
- `functions/api/[[path]].js` — the whole API: public `GET /api/products` plus the admin routes
  (`session`, `setup`, `login`, `logout`, `products`, `reorder`, `orders`, `orders?format=csv`)
  and the public `POST /api/orders`.
- `migrations/0001_schema.sql`, `migrations/0002_seed.sql`, `migrations/0003_orders.sql` — schema,
  the 11 original products, and the orders tables.
- `wrangler.toml` — Pages config, output dir and the `DB` D1 binding.

## Auth model

One owner account (email + PBKDF2-SHA256 password, 100k iterations, per-account salt, hashed in the
Worker). The first visit asks for a one-time activation code; the code is stored only as a SHA-256
digest in `app_config` (`setup_digest`) with an expiry (`setup_expires`), is consumed when the
account is created, and cannot be replayed. Sessions are an HMAC-signed, httpOnly, Secure,
SameSite=Lax cookie (7 days); the HMAC key lives in `app_config` (`session_secret`). Admin routes
only answer on `gomgom-store.pages.dev` and localhost, and reject cross-origin writes. Failed
logins are rate limited per IP.

## Colours

Each product can carry several colours (`product_colors`: name_ar, name_en, optional image, sort_order),
one row per colour. On the public page every card shows the product's colours as chips; the visitor picks
one before adding to the cart, and a colour with its own photo swaps the card and the product view to that
photo. The cart line keeps the colour, so the same watch in two colours is two lines.

The chosen colour travels with the order: it is stored on each item in `orders.items_json`, appears in
`items_summary` (`... — أزرق ×1`), in the order detail in the panel, and in the CSV in its own `الألوان`
column. A product with no colours behaves exactly as before.

Photos are content-addressed and served from `/api/img/<sha256>.<ext>`. When a colour is removed, or its
photo is replaced, or its product is deleted, the image row is deleted as soon as no product and no colour
points at it; unreferenced uploads older than a day are swept on the next upload.

## Orders

The public order form saves the order before WhatsApp opens: `POST /api/orders` (no auth)
validates the customer fields, re-prices every line from `products` (a price sent by the browser is
ignored when the product still exists), stores a snapshot of the items, and returns the order
number the customer sees. The page fires that request with `keepalive` and a 3s abort, shows the
done screen immediately and keeps exactly the same prefilled WhatsApp message, so a failed save
never blocks the customer. Per-IP throttle: 8 orders / 10 minutes and 40 / day (`order_rate`).

`/admin` now has two tabs: المنتجات (as before) and الطلبات — newest first, search by customer
name, phone, order number or item text, filter by status and by Cairo date range, open one order to
see its items and change its status (جديد / مؤكد / تم التسليم / ملغي), and download a CSV of every
matching order (`GET /api/admin/orders?format=csv`, UTF-8 with BOM, one row per order, items in one
readable column) that Excel opens with the Arabic intact.

Tables `orders` and `order_rate` come from `migrations/0003_orders.sql`. `created_local` keeps the
Cairo wall-clock time so the date filters match what the owner sees.

## Maintenance

`npx wrangler d1 migrations apply gomgom-db --local` then `npx wrangler pages dev` for local work.
Deploy with `npx wrangler pages deploy` (the Pages config file supplies the output dir and binding).
To recover owner access, verify identity first and use an authorized database maintenance flow.
`0002_seed.sql` is safe to re-run: it only fills an empty catalogue and never deletes or overwrites a
product (it used to start with `DELETE FROM products;`, which could empty the shop when run by hand). To hand the panel to a new owner, delete the
`owner` row and `session_secret`, then set a fresh `setup_digest`/`setup_expires`.
