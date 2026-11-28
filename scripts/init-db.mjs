/**
 * 免 CLI 初始化两个库的表结构。
 *
 * 用法：
 *   node scripts/init-db.mjs             # 两个库都建（默认）
 *   node scripts/init-db.mjs --data      # 只建影片库（vod_items / vod_item_sources）
 *   node scripts/init-db.mjs --log       # 只建日志库（sync_runs / sync_results / full_progress）
 *   node scripts/init-db.mjs --target data2        # 只建 config.targets 里的 data2 库（新开的库要先跑这个）
 *   node scripts/init-db.mjs --all-targets         # 把 config.targets 里所有配置了凭证的库都建一遍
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
import { categoryRows, BIG_CATEGORIES, SUB_CATEGORIES } from './lib/category.mjs';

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
  const { url, token, schemas, label } = target;
  if (!url || !token) {
    console.error(`[init] ${label} 缺少凭证，跳过`);
    return false;
  }
  const base = norm(url);
  const allStmts = [];
  const allNeed = [];
  for (const sc of schemas) {
    const stmts = splitSql(fs.readFileSync(path.join(root, 'db', sc.file), 'utf8'));
    allStmts.push(...stmts);
    allNeed.push(...sc.needTables);
    console.log(`[init] ${label}: ${base} → ${sc.file} 执行 ${stmts.length} 条建表/索引语句`);
  }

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

  await post(allStmts);

  // 影片库额外 seed 固定分类字典（幂等，id 与 category.mjs 保持一致）
  if (allNeed.includes('vod_items')) {
    const seed = categoryRows().map(([id, parentId, name, slug, order]) => ({
      sql: 'INSERT INTO vod_categories (id, parent_id, name, slug, sort_order) VALUES (?, ?, ?, ?, ?) ' +
           'ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, slug=excluded.slug, sort_order=excluded.sort_order',
      args: [id, parentId, name, slug, order],
    }));
    await postSeeded(seed);
    console.log(`[init] ${label} 分类字典已写入 ${seed.length} 条（${BIG_CATEGORIES.length} 个大分类 + ${SUB_CATEGORIES.length} 个小分类）`);
  }

  const [verify] = await post(["SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"]);
  const rows = verify?.response?.result?.rows ?? [];
  const tables = rows.map((r) => (typeof r[0] === 'object' && r[0] ? r[0].value : r[0]));
  const missing = allNeed.filter((t) => !tables.includes(t));
  if (missing.length) throw new Error(`缺少表: ${missing.join(', ')}`);
  console.log(`[init] ${label} 校验通过：${allNeed.join(' / ')}`);
  return true;
}

const argv = process.argv.slice(2);
const onlyData = argv.includes('--data');
const onlyLog = argv.includes('--log');
const allTargets = argv.includes('--all-targets');
const targetName = (() => {
  const i = argv.indexOf('--target');
  return i >= 0 ? String(argv[i + 1] || '').trim() : '';
})();

const DATA_URL = process.env.TURSO_DB_URL || '';
const DATA_TOKEN = process.env.TURSO_DB_AUTH_TOKEN || '';
const LOG_URL = process.env.LOG_TURSO_DB_URL || DATA_URL;
const LOG_TOKEN = process.env.LOG_TURSO_DB_AUTH_TOKEN || DATA_TOKEN;

// 读 config.targets：一个库 = config 里一个名字，凭证从它指定的两个环境变量取。
const cfgFile = fs.existsSync(path.join(root, 'config.json')) ? 'config.json' : 'config.example.json';
let TARGETS = {};
try {
  TARGETS = JSON.parse(fs.readFileSync(path.join(root, cfgFile), 'utf8')).targets || {};
} catch { TARGETS = {}; }

function targetCreds(name) {
  const d = TARGETS[name];
  if (!d) throw new Error(`config.targets 里没有 "${name}"（当前有：${Object.keys(TARGETS).join(', ') || '无'}）`);
  const url = String(d.url || (d.envUrl ? process.env[d.envUrl] : '') || '').trim();
  const token = String(d.token || (d.envToken ? process.env[d.envToken] : '') || '').trim();
  return { url, token };
}

// 影片库 = 影片表 + 日志表（采集日志与数据同库存一份）；kind:log 的库只建日志表
const DATA_SCHEMAS = [{ file: 'schema-data.sql', needTables: ['vod_items', 'vod_item_sources', 'vod_categories', 'source_categories'] }];
const LOG_SCHEMAS = [{ file: 'schema-log.sql', needTables: ['sync_runs', 'sync_results', 'full_progress'] }];
const schemasForKind = (kind) => (String(kind || 'data') === 'log' ? LOG_SCHEMAS : [...DATA_SCHEMAS, ...LOG_SCHEMAS]);
const kindOf = (name) => String((TARGETS[name] || {}).kind || 'data');

(async () => {
  if (allTargets) {
    const names = Object.keys(TARGETS);
    if (!names.length) throw new Error('config.targets 为空');
    const doneUrls = new Set();
    for (const name of names) {
      const { url, token } = targetCreds(name);
      if (!url || !token) { console.log(`[init] 跳过 ${name}（凭证未配置）`); continue; }
      const u = norm(url);
      if (doneUrls.has(u)) { console.log(`[init] 跳过 ${name}（与已建的库是同一个地址）`); continue; }
      doneUrls.add(u);
      const kind = kindOf(name);
      await run({
        url, token, schemas: schemasForKind(kind),
        label: kind === 'log' ? `日志库[${name}]` : `影片库[${name}]（含日志表）`,
      });
    }
    console.log('[init] 完成');
    return;
  }

  if (targetName) {
    const { url, token } = targetCreds(targetName);
    if (!url || !token) { console.error(`[init] ${targetName} 凭证未配置（检查 .env 或环境变量）`); process.exit(2); }
    const kind = kindOf(targetName);
    await run({
      url, token, schemas: schemasForKind(kind),
      label: kind === 'log' ? `日志库[${targetName}]` : `影片库[${targetName}]（含日志表）`,
    });
    console.log('[init] 完成');
    return;
  }

  if (!onlyLog) {
    await run({
      url: DATA_URL, token: DATA_TOKEN, schemas: onlyData ? DATA_SCHEMAS : [...DATA_SCHEMAS, ...LOG_SCHEMAS],
      label: '影片库（含日志表）',
    });
  }
  const logIsSeparate = norm(LOG_URL) !== norm(DATA_URL) && !!LOG_URL;
  if (!onlyData && (onlyLog || logIsSeparate)) {
    await run({ url: LOG_URL, token: LOG_TOKEN, schemas: LOG_SCHEMAS, label: '日志库（独立）' });
  } else if (!onlyData && !onlyLog && !logIsSeparate) {
    console.log('[init] 日志库与影片库同库，已在影片库中一并建好日志表');
  }
  console.log('[init] 完成');
})().catch((err) => {
  console.error('[init] 失败:', err instanceof Error ? err.message : err);
  process.exit(2);
});
