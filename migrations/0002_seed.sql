-- GomGom Store: the 11 watches the page started with (same names, photos and price).
--
-- Safe to re-run: this seeds only an empty catalogue. If any product exists it
-- does nothing at all, so applying the migrations again can never delete or
-- overwrite what the owner has in the panel. The old version of this file
-- started with "DELETE FROM products;" — that is what could empty the shop when
-- somebody ran it by hand.
WITH seed(id, name_ar, name_en, desc_ar, desc_en, price, old_price, image, sort_order, visible) AS (
  VALUES
  ('p01', 'ساعة شبك — ميناء أسود', 'Mesh watch, black dial', 'سير شبك معدن', 'Steel mesh strap', 900, NULL, 'img/gg-01.jpg', 1, 1),
  ('p02', 'ساعة شبك — ميناء فضي', 'Mesh watch, silver dial', 'سير شبك معدن', 'Steel mesh strap', 900, NULL, 'img/gg-02.jpg', 2, 1),
  ('p03', 'SKMEI سبورت — كاموفلاج أخضر', 'SKMEI Sport, green camo', 'عقارب وشاشة ديجيتال', 'Analog and digital display', 900, NULL, 'img/gg-03.jpg', 3, 1),
  ('p04', 'SKMEI ديجيتال — فضي بشاشة بيضاء', 'SKMEI Digital, silver, white screen', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-04.jpg', 4, 1),
  ('p05', 'MINI FOCUS كرونو — ميناء أخضر', 'MINI FOCUS Chrono, green dial', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-05.jpg', 5, 1),
  ('p06', 'SKMEI سبورت — كاموفلاج أحمر', 'SKMEI Sport, red camo', 'عقارب وشاشة ديجيتال', 'Analog and digital display', 900, NULL, 'img/gg-06.jpg', 6, 1),
  ('p07', 'SKMEI ديجيتال — فضي بشاشة سوداء', 'SKMEI Digital, silver, black screen', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-07.jpg', 7, 1),
  ('p08', 'MINI FOCUS كرونو — أسود ودهبي', 'MINI FOCUS Chrono, black and gold', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-08.jpg', 8, 1),
  ('p09', 'SKMEI ديجيتال — دهبي', 'SKMEI Digital, gold', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-09.jpg', 9, 1),
  ('p10', 'MINI FOCUS كرونو — ميناء أسود', 'MINI FOCUS Chrono, black dial', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-10.jpg', 10, 1),
  ('p11', 'MINI FOCUS كرونو — ميناء أزرق', 'MINI FOCUS Chrono, blue dial', 'سير معدن', 'Steel strap', 900, NULL, 'img/gg-11.jpg', 11, 1)
)
INSERT INTO products (id, name_ar, name_en, desc_ar, desc_en, price, old_price, image, sort_order, visible)
SELECT id, name_ar, name_en, desc_ar, desc_en, price, old_price, image, sort_order, visible
FROM seed WHERE NOT EXISTS (SELECT 1 FROM products);
