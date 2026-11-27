-- 影片库（DATA）结构：被采集的影片数据写入目标
-- 目标：Turso 影片库（TURSO_DB_URL）；前台/Worker 读的就是这里。

-- 固定分类字典：id 全库统一（1=动作片 … 34=其他，99=未分类）。
-- 由 scripts/init-db.mjs 按 scripts/lib/category.mjs 的常量 seed，不要手工改 id。
CREATE TABLE IF NOT EXISTS vod_categories (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  slug       TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- 归一影片主表：同一片名（规范化后）只保留一行
CREATE TABLE IF NOT EXISTS vod_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  name_norm    TEXT    NOT NULL,
  pic          TEXT,
  type_name    TEXT,
  category_id   INTEGER,
  category_name TEXT,
  year         TEXT,
  area         TEXT,
  remarks      TEXT,
  en           TEXT,
  actor        TEXT,
  director     TEXT,
  blurb        TEXT,
  source_count INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  synced_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (name_norm)
);

CREATE INDEX IF NOT EXISTS idx_vod_items_name ON vod_items (name);
CREATE INDEX IF NOT EXISTS idx_vod_items_norm ON vod_items (name_norm);
CREATE INDEX IF NOT EXISTS idx_vod_items_category ON vod_items (category_id);

-- 源映射表：同一部片在各采集站的 vod_id 与线路剧集
CREATE TABLE IF NOT EXISTS vod_item_sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id       INTEGER NOT NULL,
  source_key    TEXT    NOT NULL,
  source_name   TEXT,
  vod_id        TEXT    NOT NULL,
  type_id       TEXT,
  type_name     TEXT,
  play_from     TEXT,
  episodes_json TEXT,
  synced_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_key, vod_id),
  FOREIGN KEY (item_id) REFERENCES vod_items (id)
);

CREATE INDEX IF NOT EXISTS idx_sources_item ON vod_item_sources (item_id);
CREATE INDEX IF NOT EXISTS idx_sources_key ON vod_item_sources (source_key);
