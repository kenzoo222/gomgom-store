-- GomGom Store: colours per product.
-- One product can have several colours; each colour has an Arabic name (English
-- optional) and an optional photo of its own. When image is NULL the product's
-- own photo is used. Photos follow the same content-addressed scheme as products:
-- 'api/img/<sha256>.<ext>'.
CREATE TABLE IF NOT EXISTS product_colors (
  id         TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  name_ar    TEXT NOT NULL,
  name_en    TEXT,
  image      TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_product_colors ON product_colors(product_id, sort_order);

-- The colour each watch already is, taken from its own name (dial / strap / camo).
-- Only colours the product actually comes in: nothing invented, no price change.
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c01', 'p01', 'أسود', 'Black', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p01');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c02', 'p02', 'فضي', 'Silver', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p02');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c03', 'p03', 'كاموفلاج أخضر', 'Green camo', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p03');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c04', 'p04', 'فضي', 'Silver', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p04');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c05', 'p05', 'أخضر', 'Green', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p05');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c06', 'p06', 'كاموفلاج أحمر', 'Red camo', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p06');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c07', 'p07', 'فضي', 'Silver', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p07');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c08', 'p08', 'أسود ودهبي', 'Black and gold', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p08');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c09', 'p09', 'دهبي', 'Gold', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p09');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c10', 'p10', 'أسود', 'Black', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p10');
INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order)
  SELECT 'c11', 'p11', 'أزرق', 'Blue', NULL, 1 WHERE EXISTS (SELECT 1 FROM products WHERE id = 'p11');
