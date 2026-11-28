-- 影片库（DATA）结构：被采集的影片数据写入目标
-- 目标：Turso 影片库（TURSO_DB_URL）；前台/Worker 读的就是这里。

-- 两层分类字典：大分类（parent_id=0）→ 小分类（parent_id=大分类 id）。
-- 大分类 1 电影 / 2 电视剧 / 3 短剧 / 4 动漫 / 5 综艺 / 6 纪录片 / 7 体育 / 8 伦理 / 9 写真 / 10 音乐。
-- 小分类 id = 大分类 id × 100 + 序号（101 动作片 … 406 AI漫剧 …）。
-- 由 scripts/init-db.mjs 按 scripts/lib/category.mjs seed，不要手工改 id。已去掉「其他/未分类」。
CREATE TABLE IF NOT EXISTS vod_categories (
  id         INTEGER PRIMARY KEY,
  parent_id  INTEGER NOT NULL DEFAULT 0,
  name       TEXT    NOT NULL,
  slug       TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vod_categories_parent ON vod_categories (parent_id);

-- 源站分类字典：把所有接口提供的每个分类栏目原样登记，并记下归一到哪个固定分类。
-- 一行 = 某接口的某个 type_id。采集时按 type_id → type_name 兜底补齐，前端也可据此
-- 按「源站分类」筛选（例如某站自己的「AI漫剧」栏目）。
CREATE TABLE IF NOT EXISTS source_categories (
  source_key    TEXT    NOT NULL,
  source_name   TEXT,
  type_id       TEXT    NOT NULL,
  type_name     TEXT,
  big_id        INTEGER,                    -- 归到的大分类 id（NULL = 不归任何分类）
  big_name      TEXT,
  sub_id        INTEGER,                    -- 归到的小分类 id（0 = 只到大分类）
  sub_name      TEXT,
  category_id   INTEGER,                    -- 叶子分类 id（sub_id 有值就用它，否则用 big_id）
  category_name TEXT,
  excluded      INTEGER NOT NULL DEFAULT 0, -- 1 = 明确不归分类（预告/资讯/其他），只留名字供反查
  sort_order    INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (source_key, type_id)
);
CREATE INDEX IF NOT EXISTS idx_source_categories_cat ON source_categories (category_id);
CREATE INDEX IF NOT EXISTS idx_source_categories_big ON source_categories (big_id);
CREATE INDEX IF NOT EXISTS idx_source_categories_name ON source_categories (source_name);

-- 归一影片主表：同一片名（规范化后）只保留一行
CREATE TABLE IF NOT EXISTS vod_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  name_norm    TEXT    NOT NULL,
  pic          TEXT,
  type_name    TEXT,
  big_id        INTEGER,                    -- 大分类 id
  big_name      TEXT,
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
CREATE INDEX IF NOT EXISTS idx_vod_items_big ON vod_items (big_id);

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
