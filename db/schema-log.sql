-- 日志/结果库（LOG，skdlog）结构：专门放运行日志、每次运行的结果明细、单接口全量进度。
-- 多个采集仓库都可以往这里写，互不影响；影片数据不在这里。

-- 运行日志：每次运行 1 行，记录整体结果
CREATE TABLE IF NOT EXISTS sync_runs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id          TEXT,                          -- GitHub run_id（本地运行留空）
  job             TEXT    NOT NULL,              -- multi-update / single-full
  mode            TEXT,                          -- incremental / full
  trigger         TEXT,                          -- schedule / workflow_dispatch / local
  repo            TEXT,
  actor           TEXT,
  started_at      TEXT,
  finished_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  duration_ms     INTEGER,
  records         INTEGER NOT NULL DEFAULT 0,
  pages_ok        INTEGER NOT NULL DEFAULT 0,
  pages_total     INTEGER NOT NULL DEFAULT 0,
  failures        INTEGER NOT NULL DEFAULT 0,
  upload_mode     TEXT,
  pushed          INTEGER NOT NULL DEFAULT 0,
  upload_failures INTEGER NOT NULL DEFAULT 0,
  status          TEXT    NOT NULL DEFAULT 'ok', -- ok / partial / failed
  exit_code       INTEGER NOT NULL DEFAULT 0,
  sources_json    TEXT,
  message         TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_finished ON sync_runs (finished_at);
CREATE INDEX IF NOT EXISTS idx_sync_runs_job ON sync_runs (job, finished_at);

-- 运行结果明细：每次运行、每个源一行，用于核对抓到了什么
CREATE TABLE IF NOT EXISTS sync_results (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      TEXT,
  job         TEXT    NOT NULL,
  mode        TEXT,
  source_key  TEXT    NOT NULL,
  source_name TEXT,
  status      TEXT,                              -- ok / partial / failed
  records     INTEGER NOT NULL DEFAULT 0,
  pages_ok    INTEGER NOT NULL DEFAULT 0,
  pages_total INTEGER NOT NULL DEFAULT 0,
  failures    INTEGER NOT NULL DEFAULT 0,
  first_page  INTEGER,
  last_page   INTEGER,
  first_name  TEXT,                              -- 本次抓到的第一条片名（人工抽查用）
  last_name   TEXT,                              -- 本次抓到的最后一条片名
  category_json TEXT,
  detail_json TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sync_results_run ON sync_results (run_id);
CREATE INDEX IF NOT EXISTS idx_sync_results_source ON sync_results (source_key, created_at);

-- 单接口全量进度：GitHub runner 每次都是干净环境，进度必须落库才能分段续跑
CREATE TABLE IF NOT EXISTS full_progress (
  source_key      TEXT PRIMARY KEY,
  next_page       INTEGER NOT NULL DEFAULT 1,     -- 下一轮从这里开始
  total_pages     INTEGER,                        -- 源站当前总页数
  window_pages    INTEGER,                        -- 每轮推进多少页
  cycle_no        INTEGER NOT NULL DEFAULT 1,     -- 第几轮全量
  cycle_started_at TEXT,                          -- 本轮开始时间
  last_completed_at TEXT,                         -- 上一轮走完的时间
  last_run_at     TEXT,
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
