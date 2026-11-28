#!/usr/bin/env node
/**
 * 同步「源站分类字典」：把 config.json 里每个接口提供的全部分类栏目抓下来，
 * 写进数据库的 source_categories 表，并记录归一到哪个固定分类。
 *
 *   node scripts/sync-source-categories.mjs                 # 全部接口
 *   node scripts/sync-source-categories.mjs site_01 site_02  # 指定接口
 *   node scripts/sync-source-categories.mjs --dry            # 只打印，不写库
 *
 * 为什么需要这张表：
 *   1) 有些站（api_mac10 系）的 videolist 不带 type_name，只有 type_id，
 *      采集时靠这张表把 type_id 反查成分类名，影片才不会掉进「未分类(99)」。
 *   2) 前端以后想按「源站自己的栏目」筛选（例如某站的「AI漫剧」），直接查这张表。
 *
 * 数据来源优先级：ac=list 里的 class[]（最全）→ ac=list 里 list[] 的 type_name →
 * videolist 首页去重。三者都拿不到的接口记为 unreachable，不影响其它接口。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TursoClient } from './lib/turso.mjs';
import { resolveCategory } from './lib/category.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 本地便利：读仓库根 .env（不覆盖已注入的环境变量）
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const cfgFile = fs.existsSync(path.join(root, 'config.json'))
  ? path.join(root, 'config.json')
  : path.join(root, 'config.example.json');
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));

const dry = process.argv.includes('--dry');
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const sources = (cfg.sources || []).filter((s) => wanted.length === 0 || wanted.includes(s.key));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const TIMEOUT = 15000;

function apiUrl(src, query) {
  const base = String(src.baseUrl).replace(/\/+$/, '');
  const sep = /(\.php|\.html?|\.json)$/i.test(base) ? '?' : '/?';
  return `${base}${sep}${query}`;
}

async function getJsonOnce(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      const m = text.match(/document\.cookie\s*=\s*"([^=]+)=([^;"]+)/);
      if (!m) throw new Error('返回非 JSON');
      const retry = await fetch(url, { headers: { 'User-Agent': UA, Cookie: `${m[1]}=${m[2]}` }, signal: ctrl.signal });
      json = JSON.parse(await retry.text());
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

// 源站 503 多为瞬时故障，退避重试 3 次能捞回大半
async function getJson(url, attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await getJsonOnce(url);
    } catch (err) {
      lastErr = err;
      if (i < attempts) await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
  throw lastErr;
}

/** 拿一个接口的全部分类：{ type_id, type_name, via } 列表。 */
async function collectClasses(src) {
  const map = new Map(); // type_id -> { type_name, via }
  const put = (id, name, via) => {
    const key = String(id ?? '').trim();
    const nm = String(name ?? '').replace(/\s+/g, ' ').trim();
    if (!key || !nm) return;
    const cur = map.get(key);
    // class[] 权威，先来的优先（但允许 list 补上 class 里没有的）
    if (!cur) map.set(key, { type_id: key, type_name: nm, via });
  };

  let listData = null;
  try {
    const data = await getJson(apiUrl(src, 'ac=list'));
    listData = data;
    if (Array.isArray(data.class)) {
      for (const c of data.class) put(c.type_id ?? c.type_id_1, c.type_name, 'class');
    }
    if (Array.isArray(data.list)) {
      for (const v of data.list) put(v.type_id, v.type_name, 'list');
    }
  } catch (err) {
    // 继续尝试 videolist 首页
  }

  if (map.size === 0) {
    try {
      const data = listData || await getJson(apiUrl(src, 'ac=videolist&pg=1'));
      if (Array.isArray(data.class)) for (const c of data.class) put(c.type_id, c.type_name, 'class');
      if (Array.isArray(data.list)) for (const v of data.list) put(v.type_id, v.type_name, 'videolist');
    } catch {
      /* 交给上层判 unreachable */
    }
  }

  return [...map.values()];
}

function pool(list, size, fn) {
  const out = new Array(list.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(size, list.length) }, async () => {
    while (i < list.length) {
      const idx = i++;
      out[idx] = await fn(list[idx]);
    }
  });
  return Promise.all(workers).then(() => out);
}

const results = await pool(sources, 3, async (src) => {
  const classes = await collectClasses(src);
  const rows = classes.map((c, i) => {
    const cat = resolveCategory(c.type_name);
    return {
      source_key: src.key,
      source_name: src.name,
      type_id: c.type_id,
      type_name: c.type_name,
      big_id: cat ? cat.big_id : null,
      big_name: cat ? cat.big_name : null,
      sub_id: cat ? cat.sub_id : null,
      sub_name: cat ? cat.sub_name : null,
      category_id: cat ? (cat.sub_id || cat.big_id) : null,
      category_name: cat ? (cat.sub_name || cat.big_name) : null,
      excluded: cat ? 0 : 1,
      sort_order: i + 1,
    };
  });
  console.log(`${rows.length ? '[ok]  ' : '[fail]'} ${src.key} ${src.name} 分类 ${rows.length} 项${rows.length ? `（来源 ${[...new Set(classes.map((c) => c.via))].join('/')}）` : '（接口不可达）'}`);
  return rows;
});

const all = results.flat();
const bySource = new Map();
for (const r of all) bySource.set(r.source_key, (bySource.get(r.source_key) || 0) + 1);
const bigCount = new Map();
const subCount = new Map();
const excludedCount = all.filter((r) => r.excluded).length;
for (const r of all) {
  if (r.excluded) continue;
  bigCount.set(r.big_name, (bigCount.get(r.big_name) || 0) + 1);
  if (r.sub_name) subCount.set(`${r.big_name}>${r.sub_name}`, (subCount.get(`${r.big_name}>${r.sub_name}`) || 0) + 1);
}

console.log('\n—— 汇总 ——');
console.log(`接口 ${sources.length} 个，抓到分类 ${all.length} 条（涉及 ${bySource.size} 个接口）`);
console.log('大分类覆盖:' + [...bigCount.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' '));
console.log('小分类覆盖:' + [...subCount.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' '));
console.log(`不归任何分类（已排除）的源站栏目 ${excludedCount} 条`);
const unreachable = sources.filter((s) => !bySource.has(s.key));
if (unreachable.length) console.log('没抓到分类的接口:', unreachable.map((s) => `${s.key}(${s.name})`).join('、'));

if (dry) {
  console.log('\n[dry] 未写库。前 8 条示例:', JSON.stringify(all.slice(0, 8), null, 1));
  process.exit(0);
}

const url = process.env.TURSO_DB_URL;
const token = process.env.TURSO_DB_AUTH_TOKEN;
if (!url || !token) {
  console.error('[db] 缺 TURSO_DB_URL / TURSO_DB_AUTH_TOKEN，无法写库');
  process.exit(2);
}

const client = new TursoClient({ url, authToken: token });
const sql =
  'INSERT INTO source_categories (source_key, source_name, type_id, type_name, big_id, big_name, sub_id, sub_name, category_id, category_name, excluded, sort_order, updated_at) ' +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')) " +
  'ON CONFLICT(source_key, type_id) DO UPDATE SET ' +
  'type_name=excluded.type_name, big_id=excluded.big_id, big_name=excluded.big_name, ' +
  'sub_id=excluded.sub_id, sub_name=excluded.sub_name, ' +
  'category_id=excluded.category_id, category_name=excluded.category_name, excluded=excluded.excluded, ' +
  'sort_order=excluded.sort_order, updated_at=datetime(\'now\')';
const argsOf = (r) => [r.source_key, r.source_name, r.type_id, r.type_name, r.big_id, r.big_name, r.sub_id, r.sub_name, r.category_id, r.category_name, r.excluded, r.sort_order];

const BATCH = 200;
let written = 0;
for (let i = 0; i < all.length; i += BATCH) {
  const batch = all.slice(i, i + BATCH);
  const res = await client.pipeline(batch.map((r) => ({
    sql,
    args: argsOf(r),
  })));
  const bad = res.filter((x) => x && x.error);
  if (bad.length) console.error(`[db] 第 ${i / BATCH + 1} 批有 ${bad.length} 条失败: ${bad[0].error.message}`);
  written += batch.length - bad.length;
}

// 回填：已采集数据里出现过的 (source_key, type_id, type_name) 也要进字典，
// 这样某个接口 ac=list 临时挂掉时，它已经抓到的分类不会缺席。
let backfilled = 0;
try {
  const seen = await client.query(
    "SELECT DISTINCT source_key, source_name, type_id, type_name FROM vod_item_sources " +
    "WHERE type_name IS NOT NULL AND type_name != '' AND type_id IS NOT NULL"
  );
  if (seen.length) {
  const rows = seen.map((r, i) => {
    const cat = resolveCategory(r.type_name);
    return {
      source_key: r.source_key, source_name: r.source_name, type_id: String(r.type_id), type_name: r.type_name,
      big_id: cat ? cat.big_id : null, big_name: cat ? cat.big_name : null,
      sub_id: cat ? cat.sub_id : null, sub_name: cat ? cat.sub_name : null,
      category_id: cat ? (cat.sub_id || cat.big_id) : null, category_name: cat ? (cat.sub_name || cat.big_name) : null,
      excluded: cat ? 0 : 1, sort_order: i + 1,
    };
  });
  const res = await client.pipeline(rows.map((r) => ({
    sql,
    args: argsOf(r),
  })));
  backfilled = rows.length - res.filter((x) => x && x.error).length;
  console.log(`[db] 从已采集数据回填 ${backfilled} 条（${new Set(rows.map((r) => r.source_key)).size} 个接口）`);
  }
} catch (err) {
  console.warn('[db] 回填跳过:', err.message);
}

const [check] = await client.query('SELECT count(*) n, count(DISTINCT source_key) s FROM source_categories');
console.log(`[db] 写入完成：本批 ${written} 条；表内现有 ${check.n} 条，覆盖 ${check.s} 个接口`);
