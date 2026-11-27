/**
 * 免 CLI 初始化两个库的表结构。
 *
 * 用法：
 *   node scripts/init-db.mjs             # 两个库都建（默认）
 *   node scripts/init-db.mjs --data      # 只建影片库（vod_items / vod_item_sources）
 *   node scripts/init-db.mjs --log       # 只建日志库（sync_runs / sync_results / full_progress）
 *
 * 凭证：环境变量 > 仓库根 .env
 *   影片库：TURSO_DB_URL / TURSO_DB_AUTH_TOKEN
 *   日志库：LOG_TURSO_DB_URL / LOG_TURSO_DB_AUTH_TOKEN（不填则回落到影片库）
 *
 * 只建表 / 索引，不采集、不写数据；全部 CREATE IF NOT EXISTS，可重复执行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES } from './lib/category.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const norm = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/^libsql:/, 'https:');

function splitSql(sql) {
  return sql
    .split('\n')
    .map((l) => l.replace(/--.*$/, '').trim())
    .filter(Boolean)
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function run(target) {
  const { url, token, schemaFile, needTables, label } = target;
  if (!url || !token) {
    console.error(`[init] ${label} 缺少凭证，跳过`);
    return false;
  }
  const base = norm(url);
  const stmts = splitSql(fs.readFileSync(path.join(root, 'db', schemaFile), 'utf8'));
  console.log(`[init] ${label}: ${base} → 执行 ${stmts.length} 条建表/索引语句`);

  const postAny = async (requests) => {
    const res = await fetch(`${base}/v2/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: requests.map((r) => {
          const stmt = typeof r === 'string' ? { sql: r } : { sql: r.sql, args: (r.args || []).map((v) => ({ type: typeof v === 'number' ? 'integer' : 'text', value: String(v) })) };
          return { type: 'execute', stmt };
        }),
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text).results ?? [];
  };
  const post = (requests) => postAny(requests);
  const postSeeded = (requests) => postAny(requests);

  await post(stmts);

  // 影片库额外 seed 固定分类字典（幂等，id 与 category.mjs 保持一致）
  if (needTables.includes('vod_items')) {
    const seed = CATEGORIES.map((c) => ({
      sql: 'INSERT INTO vod_categories (id, name, slug, sort_order) VALUES (?, ?, ?, ?) ' +
           'ON CONFLICT(id) DO UPDATE SET name=excluded.name, slug=excluded.slug, sort_order=excluded.sort_order',
      args: [c.id, c.name, c.slug, c.id],
    }));
    await postSeeded(seed);
    console.log(`[init] ${label} 分类字典已写入 ${seed.length} 条`);
  }

  const [verify] = await post(["SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"]);
  const rows = verify?.response?.result?.rows ?? [];
  const tables = rows.map((r) => (typeof r[0] === 'object' && r[0] ? r[0].value : r[0]));
  const missing = needTables.filter((t) => !tables.includes(t));
  if (missing.length) throw new Error(`缺少表: ${missing.join(', ')}`);
  console.log(`[init] ${label} 校验通过：${needTables.join(' / ')}`);
  return true;
}

const argv = process.argv.slice(2);
const onlyData = argv.includes('--data');
const onlyLog = argv.includes('--log');

const DATA_URL = process.env.TURSO_DB_URL || '';
const DATA_TOKEN = process.env.TURSO_DB_AUTH_TOKEN || '';
const LOG_URL = process.env.LOG_TURSO_DB_URL || DATA_URL;
const LOG_TOKEN = process.env.LOG_TURSO_DB_AUTH_TOKEN || DATA_TOKEN;

(async () => {
  if (!onlyLog) {
    await run({
      url: DATA_URL, token: DATA_TOKEN, schemaFile: 'schema-data.sql',
      needTables: ['vod_items', 'vod_item_sources', 'vod_categories'], label: '影片库',
    });
  }
  if (!onlyData) {
    await run({
      url: LOG_URL, token: LOG_TOKEN, schemaFile: 'schema-log.sql',
      needTables: ['sync_runs', 'sync_results', 'full_progress'], label: '日志库',
    });
  }
  console.log('[init] 完成');
})().catch((err) => {
  console.error('[init] 失败:', err instanceof Error ? err.message : err);
  process.exit(2);
});
