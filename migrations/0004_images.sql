-- Uploaded product images. The id is the SHA-256 of the bytes plus the real
-- extension, so the same photo saved twice reuses one row and can be cached
-- forever. Products keep pointing at them with image = 'api/img/<id>'.
CREATE TABLE IF NOT EXISTS images (
  id         TEXT PRIMARY KEY,
  mime       TEXT NOT NULL,
  bytes      BLOB NOT NULL,
  size       INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_images_created ON images(created_at);
