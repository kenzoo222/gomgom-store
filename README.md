# GomGom Store — site + admin dashboard

Live: https://gomgom-store.pages.dev/ · Admin: https://gomgom-store.pages.dev/admin/

Cloudflare Pages project `gomgom-store` (unchanged), D1 database `gomgom-db`.

## What the owner can edit

From her phone at `/admin`: product name (Arabic + English), short description (Arabic + English),
price, optional "before discount" price (shown struck through next to the price when it is higher
than the price), the photo (chosen from the 11 store photos already in the repo), visibility
(hide/show without deleting), display order (↑/↓), add a new product, delete a product.
Saved changes appear on the public page at the next load.

Not included: uploading new photos, editing the hero/footer copy, extra admin accounts,
self-service password reset.

## Layout

- `site/` — the Pages output directory. `index.html` is the original page with one change: the
  product grid is rendered from `GET /api/products`, with the built-in 11-product list as fallback
  when the API fails. `site/admin/index.html` is the admin UI (Arabic, mobile-first).
  `site/_headers` pins the HTML content type; `site/_routes.json` limits Functions to `/api/*`.
- `functions/api/[[path]].js` — the whole API: public `GET /api/products` plus the admin routes
  (`session`, `setup`, `login`, `logout`, `products`, `reorder`).
- `migrations/0001_schema.sql`, `migrations/0002_seed.sql` — schema and the 11 original products.
- `wrangler.toml` — Pages config, output dir and the `DB` D1 binding.

## Auth model

One owner account (email + PBKDF2-SHA256 password, 100k iterations, per-account salt, hashed in the
Worker). The first visit asks for a one-time activation code; the code is stored only as a SHA-256
digest in `app_config` (`setup_digest`) with an expiry (`setup_expires`), is consumed when the
account is created, and cannot be replayed. Sessions are an HMAC-signed, httpOnly, Secure,
SameSite=Lax cookie (7 days); the HMAC key lives in `app_config` (`session_secret`). Admin routes
only answer on `gomgom-store.pages.dev` and localhost, and reject cross-origin writes. Failed
logins are rate limited per IP.

## Maintenance

`npx wrangler d1 migrations apply gomgom-db --local` then `npx wrangler pages dev` for local work.
Deploy with `npx wrangler pages deploy` (the Pages config file supplies the output dir and binding).
To recover owner access, verify identity first and use an authorized database maintenance flow;
never re-run `0002_seed.sql` against production. To hand the panel to a new owner, delete the
`owner` row and `session_secret`, then set a fresh `setup_digest`/`setup_expires`.
