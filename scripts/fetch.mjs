/**
 * 采集主脚本（方案 B：主表 vod_items + 源映射 vod_item_sources，按规范化片名归并）：
 * - full       ：分页遍历全部页（断点续爬 + 跨页去重，upsert 冲突即更新）
 * - incremental：自动探测接口正序/倒序，从最新端扫到上次已采条目即停，双表 upsert 写入并刷新剧集进度
 * - 上传通道：none 只出产物 / worker 推送 Worker 导入接口 / d1-rest 直连 D1 REST / turso 直连 Turso
 *
 * 运行：
 *   node scripts/fetch.mjs
 *   MODE=incremental LATEST_PAGES=5 node scripts/fetch.mjs
 *   PAGE_LIMIT=2 node scripts/fetch.mjs   # 调试：只抓前 2 页
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapVod, isAdult, sqlValue } from './lib/parse.mjs';
import { compareOrder, evalStop } from './lib/order.mjs';
import { D1RestClient, syncRecords as syncD1Records } from './lib/d1-rest.mjs';
import { TursoClient, syncRecords as syncTursoRecords } from './lib/turso.mjs';
import { recordRun, recordResults } from './lib/runlog.mjs';
import { resolveTargets } from './lib/targets.mjs';
import { resolveCategory } from './lib/category.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 本地便利：加载仓库根 .env（不覆盖已存在的环境变量；CI 由 Secrets 注入）
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const cfgFile = fs.existsSync(path.join(root, 'config.json')) ? 'config.json' : 'config.example.json';
const cfg = JSON.parse(fs.readFileSync(path.join(root, cfgFile), 'utf8'));

// 采集来源：优先 cfg.sources 数组；兼容旧的单 cfg.source。
// 环境变量 SOURCE_KEY / SOURCE_NAME / SOURCE_BASE_URL 覆盖第一个源（兼容既有用法）。
// 单接口过滤：CLI 位置参数（node scripts/fetch.mjs site_01 site_02）或 SITE_KEYS 环境变量（逗号分隔）。
// 占位地址 AAAAAA.COM 视为「尚未配置」：跳过且不算失败，方便 30 个单接口 workflow 先铺骨架。
const PLACEHOLDER_RE = /AAAAAA\.COM/i;
function resolveSources() {
  const rawArr = Array.isArray(cfg.sources) && cfg.sources.length
    ? cfg.sources
    : (cfg.source ? [cfg.source] : []);
  let list = rawArr
    .map((s, i) => ({
      key: (i === 0 ? process.env.SOURCE_KEY : undefined) || s.key || `src${i + 1}`,
      name: (i === 0 ? process.env.SOURCE_NAME : undefined) || s.name || s.key || `来源${i + 1}`,
      baseUrl: ((i === 0 ? process.env.SOURCE_BASE_URL : undefined) || s.baseUrl || '').replace(/\/+$/, ''),
      // 该接口的数据写进哪个库（config.targets 里的名字）；留空跟随 UPLOAD_TARGET
      target: String(s.target || '').trim(),
    }))
    .filter((s) => s.baseUrl);

  // 支持段写法：SITE_KEYS=site_01-site_25（含两端），逗号可混用
  const expandKeys = (raw) => {
    const out = [];
    for (const tok of String(raw || '').split(',').map((x) => x.trim()).filter(Boolean)) {
      const m = tok.match(/^site_(\d+)-site_(\d+)$/i);
      if (m) {
        const a = +m[1];
        const b = +m[2];
        for (let i = Math.min(a, b); i <= Math.max(a, b); i += 1) out.push(`site_${String(i).padStart(2, '0')}`);
      } else out.push(tok);
    }
    return out;
  };
  const argvKeys = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const envKeys = expandKeys(process.env.SITE_KEYS);
  const only = [...new Set([...argvKeys, ...envKeys])];
  if (only.length) {
    const known = new Set(list.map((s) => s.key));
    const missing = only.filter((k) => !known.has(k));
    if (missing.length) {
      console.error(`[abort] config 里找不到这些接口 key: ${missing.join(', ')}（可用 key：${[...known].join(', ')}）`);
      process.exit(2);
    }
    const before = list.length;
    list = list.filter((s) => only.includes(s.key));
    console.log(`[filter] 只跑指定接口 ${only.join(', ')}（${list.length}/${before}）`);
  }

  const placeholders = list.filter((s) => PLACEHOLDER_RE.test(s.baseUrl));
  if (placeholders.length) {
    for (const s of placeholders) {
      console.warn(`[skip] ${s.key} ${s.name} 仍是占位地址 ${s.baseUrl}，请先在 ${cfgFile} 把该接口 baseUrl 换成真实地址`);
    }
    list = list.filter((s) => !PLACEHOLDER_RE.test(s.baseUrl));
  }
  return { list, placeholderCount: placeholders.length };
}
const { list: sources, placeholderCount } = resolveSources();
if (sources.length === 0) {
  if (placeholderCount > 0) {
    console.log(`[done] 目标接口都是占位地址（AAAAAA.COM），本次不采集。替换 ${cfgFile} 中对应 baseUrl 后再手动运行该 workflow。`);
    process.exit(0);
  }
  console.error('[abort] 未配置任何采集来源（config.sources 或 config.source）');
  process.exit(1);
}

const fetchCfg = cfg.fetch;
const mode = (process.env.MODE || fetchCfg.mode || 'full').toLowerCase();
const latestPages = Number(process.env.LATEST_PAGES || fetchCfg.incremental?.latestPages || 5);
const outDir = path.join(root, cfg.output.dir);
fs.mkdirSync(outDir, { recursive: true });

// 分类过滤：白名单为空表示不限；命中黑名单一律剔除
const includeCats = fetchCfg.includeCategories || [];
const excludeCats = fetchCfg.excludeCategories || [];
function matchCategory(typeName) {
  const t = String(typeName || '');
  if (includeCats.length && !includeCats.includes(t)) return false;
  if (excludeCats.includes(t)) return false;
  return true;
}

// 上次运行状态（用于本次对比，避免重复统计）
const statePath = path.join(outDir, cfg.output.state || 'state.json');
const runLogPath = path.join(outDir, cfg.output.runLog || 'run.log');
let lastState = null;
if (fs.existsSync(statePath)) {
  try { lastState = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { lastState = null; }
}

const uploadCfg = {
  // none=只出产物；worker=推送 Worker 导入接口；d1-rest=直连 D1 REST；turso=直连 Turso HTTP
  mode: (process.env.UPLOAD_MODE || cfg.upload?.mode || 'none').toLowerCase(),
  endpoint: process.env.IMPORT_ENDPOINT || cfg.upload?.endpoint || '',
  token: process.env.IMPORT_TOKEN || cfg.upload?.token || '',
  batchSize: Number(process.env.IMPORT_BATCH_SIZE || cfg.upload?.batchSize || 500),
  accountId: process.env.D1_ACCOUNT_ID || cfg.d1?.accountId || '',
  databaseId: process.env.D1_DATABASE_ID || cfg.d1?.databaseId || '',
  apiToken: process.env.D1_API_TOKEN || cfg.d1?.apiToken || '',
  tursoUrl: process.env.TURSO_DB_URL || cfg.turso?.url || '',
  tursoToken: process.env.TURSO_DB_AUTH_TOKEN || cfg.turso?.authToken || '',
};

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listUrl(src, page) {
  // 静态接口地址（以 .php/.html/.htm 结尾）直接接查询串，不能再补斜杠，
  // 例如 https://x.com/cjapi/mc10/vod/json.html?ac=videolist&pg=1
  const base = String(src.baseUrl).replace(/\/+$/, '');
  const sep = /(\.php|\.html?|\.json)$/i.test(base) ? '?' : '/?';
  return `${base}${sep}ac=videolist&pg=${page}`;
}

// 探测接口排序方向：拉末页后交给 order.compareOrder 比较首页/末页首条。
async function detectOrder(src, first, pagecount) {
  let last;
  try {
    last = await fetchJson(listUrl(src, pagecount));
  } catch {
    return compareOrder(first, null, pagecount);
  }
  return compareOrder(first, last, pagecount);
}

async function fetchJson(url) {
  let lastErr;
  for (let attempt = 1; attempt <= fetchCfg.retries; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), fetchCfg.timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        // 429 与 5xx 视为可重试；其余 4xx（鉴权/参数错误）不重试
        const retryable = res.status === 429 || res.status >= 500;
        const err = new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
        err.retryable = retryable;
        throw err;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      // 网络/超时错误默认可重试；明确不可重试的 4xx 直接抛出
      if (err.retryable === false || attempt === fetchCfg.retries) throw err;
      // 指数退避：base, 2×base, 4×base ...
      await sleep(fetchCfg.retryDelayMs * 2 ** (attempt - 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

// —— checkpoint：donePages 供 full 断点续爬；seen 为跨运行累积的历史条目（source_key:vod_id），增量据此判断边界 ——
const cpPath = path.join(outDir, cfg.output.checkpoint);
const fullRebuild = String(process.env.FULL_REBUILD || 'false').toLowerCase() === 'true';
let checkpoint = { donePages: [], seen: [] };
if (!fullRebuild && fs.existsSync(cpPath)) {
  try { checkpoint = JSON.parse(fs.readFileSync(cpPath, 'utf8')); } catch { checkpoint = { donePages: [], seen: [] }; }
}
const seen = new Set(checkpoint.seen || []);
const donePages = new Set(checkpoint.donePages || []);

function persistCheckpoint() {
  fs.writeFileSync(
    cpPath,
    JSON.stringify({ donePages: [...donePages], seen: [...seen] }, null, 0)
  );
}

// 增量边界判定阈值（config.fetch.incremental 可覆盖）
const incCfg = fetchCfg.incremental || {};
const minPages = Number(incCfg.minPages || 1);
const maxPages = Number(incCfg.maxPages || 0) || Number(process.env.LATEST_PAGES || latestPages || 0);
const stopThreshold = Number(incCfg.stopThreshold ?? 0.6);
const stopConsecutive = Number(incCfg.stopConsecutive ?? 2);

const allRecords = [];
const failures = [];

function writeFailures(pages, uploadFailures) {
  fs.writeFileSync(
    path.join(outDir, cfg.output.failures),
    JSON.stringify({ pages, upload: uploadFailures || [] }, null, 2)
  );
}

// 读取源站分类字典（ac=list 里的 class 数组）：type_id → type_name。
// 有些站（如 api_mac10 系）的 videolist 记录不带 type_name，只剩 type_id，
// 靠这份字典才能把影片归到固定分类。任何失败都返回空 Map，不影响采集。
// 库里的源站分类字典（source_categories）先读一次，作为离线兜底：
// 某个接口 ac=list 临时 503 时，照样能把 type_id 反查成分类名。
let __catDict = null;
async function readCategoryDict() {
  if (__catDict) return __catDict;
  __catDict = new Map();
  const url = process.env.TURSO_DB_URL;
  const token = process.env.TURSO_DB_AUTH_TOKEN;
  if (!url || !token) return __catDict;
  try {
    const c = new TursoClient({ url, authToken: token, timeoutMs: 15000, retries: 2 });
    const rows = await c.query('SELECT source_key, type_id, type_name FROM source_categories');
    for (const r of rows) {
      if (r.type_name) __catDict.set(`${r.source_key}|${r.type_id}`, r.type_name);
    }
    if (__catDict.size) console.log(`[class] 库内分类字典 ${__catDict.size} 条`);
  } catch (err) {
    console.warn(`[class] 读库内分类字典失败（忽略）: ${err.message}`);
  }
  return __catDict;
}

async function loadClassMap(src) {
  const map = new Map();
  // ① 先铺库里的（离线兜底）
  const dict = await readCategoryDict();
  for (const [k, name] of dict) {
    const [key, typeId] = k.split('|');
    if (key === src.key && typeId) map.set(typeId, name);
  }
  // ② 再用源站实时 ac=list 覆盖/补充
  try {
    const base = String(src.baseUrl).replace(/\/+$/, '');
    const sep = /(\.php|\.html?|\.json)$/i.test(base) ? '?' : '/?';
    const data = await fetchJson(`${base}${sep}ac=list`);
    const arr = Array.isArray(data.class) ? data.class : (Array.isArray(data.list) ? data.list : []);
    for (const c of arr) {
      const id = String(c.type_id ?? c.type_id_1 ?? '');
      const name = String(c.type_name ?? '').trim();
      if (id && name && !map.has(id)) map.set(id, name);
    }
  } catch {
    return map;
  }
  if (map.size) console.log(`[class][${src.key}] 分类字典 ${map.size} 项（库 ${dict.size ? '有兜底' : '无兜底'}）`);
  return map;
}

// 抓取单个来源：探测排序方向 → 从最新端翻页；增量按历史边界自动停止，全量并发断点续爬。单源失败不影响其他源。
async function fetchSource(src) {
  const records = [];
  const srcFailures = [];
  const categoryCounts = {};
  let okPages = 0;
  let hitSeen = 0;
  let firstPage = null;
  let lastPage = null;
  const notePage = (p) => {
    if (firstPage === null || p < firstPage) firstPage = p;
    if (lastPage === null || p > lastPage) lastPage = p;
  };
  let orderInfo = { order: 'desc', latestPage: 1, oldestPage: 0, basis: 'fallback' };
  let stopReason = '';
  console.log(`[source] ${src.name} (${src.key}) ${src.baseUrl}`);
  const classMap = await loadClassMap(src);

  const empty = () => ({ records, failures: srcFailures, pagecount: 0, okPages, categoryCounts, hitSeen, order: orderInfo, stopReason });

  let first;
  try {
    first = await fetchJson(listUrl(src, 1));
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    srcFailures.push({ source: src.key, page: 1, error: message });
    console.error(`[fail][${src.key}] 首页拉取失败: ${message}`);
    return empty();
  }
  const pagecount = Number(first.pagecount) || 0;
  const total = Number(first.total) || 0;
  console.log(`[meta][${src.key}] 总数 ${total}，总页数 ${pagecount}`);
  if (pagecount <= 0) {
    console.error(`[warn][${src.key}] 源站未返回 pagecount，跳过`);
    return empty();
  }

  const pageLimit = Number(process.env.PAGE_LIMIT || 0);

  if (mode === 'incremental') {
    // 探测排序方向，从最新端往最老端翻页
    orderInfo = await detectOrder(src, first, pagecount);
    console.log(`[order][${src.key}] 排序=${orderInfo.order}（${orderInfo.order === 'asc' ? '旧在前，最新端=末页' : '新在前，最新端=首页'}）依据=${orderInfo.basis}`);

    let seq = [];
    if (orderInfo.order === 'asc') {
      for (let n = pagecount; n >= 1; n -= 1) seq.push(n);
    } else {
      for (let n = 1; n <= pagecount; n += 1) seq.push(n);
    }
    const cap = pageLimit > 0 ? pageLimit : maxPages;
    if (cap > 0) seq = seq.slice(0, cap);

    let consecHit = 0;
    for (const page of seq) {
      let data;
      try {
        data = await fetchJson(listUrl(src, page));
      } catch (err) {
        const message = String(err && err.message ? err.message : err);
        srcFailures.push({ source: src.key, page, error: message });
        console.error(`[fail][${src.key}] 第 ${page} 页: ${message}`);
        continue;
      }
      const list = Array.isArray(data.list) ? data.list : [];
      const pageSeen = new Set();
      let hit = 0;
      let totalItem = 0;
      for (const item of list) {
        const rec = mapVod(item, src.key, src.name);
        if (!rec.type_name && classMap.size) rec.type_name = classMap.get(String(rec.type_id)) || '';
        const cat = resolveCategory(rec.type_name);
        rec.big_id = cat ? cat.big_id : null;
        rec.big_name = cat ? cat.big_name : null;
        rec.category_id = cat ? (cat.sub_id || cat.big_id) : null;
        rec.category_name = cat ? (cat.sub_name || cat.big_name) : null;
        if (fetchCfg.filterAdult && isAdult(rec.type_name)) continue;
        if (!matchCategory(rec.type_name)) continue;
        if (!rec.vod_id) continue;
        const dedupKey = `${src.key}:${rec.vod_id}`;
        if (seen.has(dedupKey)) hit += 1;
        if (pageSeen.has(rec.vod_id)) continue;
        pageSeen.add(rec.vod_id);
        seen.add(dedupKey);
        records.push(rec);
        categoryCounts[rec.type_name] = (categoryCounts[rec.type_name] || 0) + 1;
        totalItem += 1;
      }
      okPages += 1;
      hitSeen += hit;
      notePage(page);

      // 边界判定：进入历史区域（整页已采，或连续多页已采占比达标）即停止
      const verdict = evalStop({ hit, total: totalItem, okPages, consecHit, minPages, threshold: stopThreshold, consecutive: stopConsecutive });
      consecHit = verdict.consecHit;
      if (verdict.stop) {
        stopReason = verdict.reason;
        console.log(`[stop][${src.key}] 第 ${page} 页命中已采 ${hit}/${totalItem}（${stopReason}），停止翻页`);
        break;
      }
      const incDelay = Number(fetchCfg.pageDelayMs ?? 800);
      if (incDelay > 0) await sleep(incDelay);
    }
    if (!stopReason) stopReason = '到达页数上限或末页';
    persistCheckpoint();
  } else {
    // 全量模式：按窗口推进（默认每 10 页一批），每批抓完立刻入库，并把 next_page 写进 full_progress。
    // 好处：中途被拦截 / 手动取消，已抓改成入库，下次从库里的断点续跑，不重抓、不留空洞。
    const pageDelay = Number(fetchCfg.pageDelayMs ?? 800);
    const winSize = FLUSH_PAGES;
    const prog = await loadFullProgress(src.key);
    let next = 1;
    if (prog && prog.nextPage > 1 && prog.nextPage <= pagecount) {
      next = prog.nextPage;
      console.log(`[resume][${src.key}] 库内断点 ${next}，从第 ${next} 页续跑（共 ${pagecount} 页）`);
    }
    console.log(`[plan][${src.key}] 共 ${pagecount} 页，每 ${winSize} 页入库一次`);

    async function takePage(page, sink) {
      const data = await fetchJson(listUrl(src, page));
      const list = Array.isArray(data.list) ? data.list : [];
      const pageSeen = new Set();
      for (const item of list) {
        const rec = mapVod(item, src.key, src.name);
        if (!rec.type_name && classMap.size) rec.type_name = classMap.get(String(rec.type_id)) || '';
        const cat = resolveCategory(rec.type_name);
        rec.big_id = cat ? cat.big_id : null;
        rec.big_name = cat ? cat.big_name : null;
        rec.category_id = cat ? (cat.sub_id || cat.big_id) : null;
        rec.category_name = cat ? (cat.sub_name || cat.big_name) : null;
        if (fetchCfg.filterAdult && isAdult(rec.type_name)) continue;
        if (!matchCategory(rec.type_name)) continue;
        if (!rec.vod_id) continue;
        const dedupKey = `${src.key}:${rec.vod_id}`;
        if (seen.has(dedupKey)) continue;
        if (pageSeen.has(rec.vod_id)) continue;
        pageSeen.add(rec.vod_id);
        seen.add(dedupKey);
        sink.push(rec);
        categoryCounts[rec.type_name] = (categoryCounts[rec.type_name] || 0) + 1;
      }
      donePages.add(`${src.key}:${page}`);
      okPages += 1;
      notePage(page);
    }

    let doneInRun = 0;
    while (next <= pagecount) {
      if (pageLimit > 0 && doneInRun >= pageLimit) {
        console.log(`[limit][${src.key}] 已达到 PAGE_LIMIT=${pageLimit} 页，本次停止（下次从第 ${next} 页继续）`);
        break;
      }
      const winSizeNow = pageLimit > 0 ? Math.min(winSize, pageLimit - doneInRun) : winSize;
      const winEnd = Math.min(next + winSizeNow - 1, pagecount);
      const winPages = [];
      for (let p = next; p <= winEnd; p += 1) {
        if (!donePages.has(`${src.key}:${p}`)) winPages.push(p);
      }
      const batchRecords = [];
      const failedPages = [];
      let cur = 0;
      async function worker() {
        while (cur < winPages.length) {
          const page = winPages[cur];
          cur += 1;
          try {
            await takePage(page, batchRecords);
          } catch (err) {
            const message = String(err && err.message ? err.message : err);
            failedPages.push({ page, error: message });
            console.error(`[fail][${src.key}] 第 ${page} 页: ${message}`);
          }
          if (pageDelay > 0) await sleep(pageDelay);
        }
      }
      await Promise.all(Array.from({ length: Math.max(1, fetchCfg.concurrency) }, worker));

      // 窗口内失败的页，补抓一次（不加延迟叠加，避免整体拖慢）
      for (let i = 0; i < failedPages.length; i += 1) {
        const item = failedPages[i];
        try {
          await takePage(item.page, batchRecords);
          item.fixed = true;
          console.log(`[retry][${src.key}] 第 ${item.page} 页补抓成功`);
        } catch (err) {
          const message = String(err && err.message ? err.message : err);
          console.error(`[fail][${src.key}] 第 ${item.page} 页补抓仍失败: ${message}`);
        }
        if (pageDelay > 0) await sleep(pageDelay);
      }
      for (const item of failedPages) {
        if (!item.fixed) srcFailures.push({ source: src.key, page: item.page, error: item.error });
      }

      for (const rec of batchRecords) records.push(rec);
      const label = `${next}-${winEnd}`;
      let ok = true;
      if (batchRecords.length) {
        ok = await flushRecords(src.key, batchRecords, label);
        if (!ok) {
          // 入库失败：进度停在本窗口起点，下次运行重做这一批，绝不留下空洞
          console.error(`[flush][${src.key}] ${label} 入库失败，进度保持在 ${next}，下次运行重做本窗口`);
        }
      } else {
        console.log(`[window][${src.key}] ${label} 页无可用条目`);
      }
      persistCheckpoint();
      if (!ok) {
        await saveFullProgress(src.key, next, pagecount);
        break;
      }
      await saveFullProgress(src.key, winEnd + 1, pagecount);
      console.log(`[window][${src.key}] ${label} 完成，本批 ${batchRecords.length} 条，进度 → ${winEnd + 1}/${pagecount}`);
      doneInRun += (winEnd - next + 1);
      next = winEnd + 1;
    }
  }

  return {
    records, failures: srcFailures, pagecount, okPages, categoryCounts, hitSeen, order: orderInfo, stopReason,
    firstPage, lastPage,
    firstName: records.length ? records[0].name : null,
    lastName: records.length ? records[records.length - 1].name : null,
  };
}

// —— 目标库解析（抓取阶段就要用：分批入库 + 进度落库）——
// 优先级：环境变量 UPLOAD_TARGET（workflow 里写死的那行）> 单接口 source.target > config.upload.target > data
const onlySrcTarget = sources.length === 1 ? (sources[0].target || '') : '';
const effectiveTarget = String(process.env.UPLOAD_TARGET || '').trim()
  || onlySrcTarget
  || String(cfg.upload?.target || '').trim()
  || 'data';
let uploadTargets = uploadCfg.mode === 'turso'
  ? resolveTargets(cfg, { ...process.env, UPLOAD_TARGET: effectiveTarget })
  : [];
if (!process.env.UPLOAD_TARGET && uploadCfg.mode === 'turso') {
  console.log(`[upload] UPLOAD_TARGET 未设置，使用 ${effectiveTarget}${onlySrcTarget ? '（来自该接口的 target 配置）' : ''}`);
}
// 每 N 页入库一次（默认 100，可用 PAGE_FLUSH 或 config.fetch.pageFlush 覆盖）
const FLUSH_PAGES = Math.max(1, Number(process.env.PAGE_FLUSH || fetchCfg.pageFlush || 100) || 100);
// 写库专用：跨洋写 Turso 用更长超时 + 更小批量（读接口 15s 太紧，容易 This operation was aborted）
const UPLOAD_TIMEOUT_MS = Math.max(15000, Number(process.env.UPLOAD_TIMEOUT_MS || 45000));
const UPLOAD_BATCH_SIZE = Math.max(50, Number(process.env.UPLOAD_BATCH_SIZE || 300) || 300);
// 分批入库统计（供最终汇总复用）
const flushStats = { perTarget: {}, total: 0, failures: [] };

function progressClient() {
  const t = uploadTargets[0];
  if (!t || !t.url || !t.token) return null;
  return new TursoClient({
    url: t.url, authToken: t.token,
    batchSize: 100, timeoutMs: Math.max(15000, Number(process.env.UPLOAD_TIMEOUT_MS || 45000)),
    retries: fetchCfg.retries, retryDelayMs: fetchCfg.retryDelayMs,
  });
}

// 从库读断点：next_page（没建表 / 首个全量则返回 null）
async function loadFullProgress(srcKey) {
  const client = progressClient();
  if (!client) return null;
  try {
    const rows = await client.query(
      'SELECT next_page, total_pages FROM full_progress WHERE source_key = ?', [srcKey]
    );
    if (!rows.length) return null;
    return { nextPage: Number(rows[0].next_page) || 1, totalPages: Number(rows[0].total_pages) || 0 };
  } catch (err) {
    console.warn(`[progress] 读进度失败（将从第 1 页开始）: ${String(err.message || err)}`);
    return null;
  }
}

async function saveFullProgress(srcKey, nextPage, totalPages) {
  const client = progressClient();
  if (!client) return;
  try {
    await client.batch([
      {
        sql: `INSERT INTO full_progress (source_key, next_page, total_pages, window_pages, updated_at, last_run_at)
              VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
              ON CONFLICT(source_key) DO UPDATE SET
                next_page = excluded.next_page,
                total_pages = excluded.total_pages,
                window_pages = excluded.window_pages,
                updated_at = datetime('now'),
                last_run_at = datetime('now')`,
        args: [srcKey, nextPage, totalPages, FLUSH_PAGES],
      },
      {
        sql: `UPDATE full_progress SET last_completed_at = datetime('now'), cycle_no = cycle_no + 1
              WHERE source_key = ? AND next_page > total_pages`,
        args: [srcKey],
      },
    ]);
  } catch (err) {
    console.warn(`[progress] 写进度失败（不影响已入库数据）: ${String(err.message || err)}`);
  }
}

// 一个窗口抓完立即入库（写所有目标库）；返回是否全部成功
async function flushRecords(srcKey, batchRecords, label) {
  if (!batchRecords.length) return true;
  if (!uploadTargets.length) return false;
  let allOk = true;
  for (const t of uploadTargets) {
    try {
      const r = await uploadTurso(batchRecords, t);
      const bad = (r.failures || []).length;
      if (bad) {
        allOk = false;
        flushStats.failures.push({ target: t.name, error: (r.failures[0] || {}).error || '部分批次失败' });
        console.error(`[flush][${srcKey}] ${label} → ${t.name} 有 ${bad} 个批次失败`);
      } else {
        console.log(`[flush][${srcKey}] ${label} 第 ${label} 页已入库 ${batchRecords.length} 条 → ${t.name}`);
      }
      const cur = flushStats.perTarget[t.name] || 0;
      flushStats.perTarget[t.name] = cur + (r.pushed || 0);
      flushStats.total += (r.pushed || 0);
    } catch (err) {
      allOk = false;
      const message = String(err.message || err);
      flushStats.failures.push({ target: t.name, error: message });
      console.error(`[flush][${srcKey}] ${label} → ${t.name} 入库失败: ${message}`);
    }
  }
  return allOk;
}

const startedAt = new Date().toISOString();
const startedMs = Date.now();
console.log(`[mode] ${mode}${mode === 'incremental' ? '（自动探测方向，命中历史即停）' : ''}`);
let totalPages = 0;
const sourceReports = [];
for (const src of sources) {
  let r;
  try {
    r = await fetchSource(src);
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    failures.push({ source: src.key, page: 0, error: message });
    console.error(`[fail][${src.key}] 整源失败，继续下一源: ${message}`);
    r = { records: [], failures: [{ source: src.key, page: 0, error: message }], pagecount: 0, okPages: 0, categoryCounts: {}, hitSeen: 0, order: null, stopReason: '整源失败' };
  }
  // 逐条 push：展开运算符会把整个数组当成实参，几万条以上直接爆调用栈
  for (const rec of r.records) allRecords.push(rec);
  for (const f of r.failures) failures.push(f);
  totalPages += r.pagecount;
  sourceReports.push({
    key: src.key,
    name: src.name,
    status: r.records.length === 0 ? 'failed' : (r.failures.length === 0 ? 'ok' : 'partial'),
    pagecount: r.pagecount,
    okPages: r.okPages,
    records: r.records.length,
    failures: r.failures.length,
    hitSeen: r.hitSeen || 0,
    order: r.order || null,
    stopReason: r.stopReason || '',
    categoryCounts: r.categoryCounts,
    firstPage: r.firstPage ?? null,
    lastPage: r.lastPage ?? null,
    firstName: r.firstName ?? null,
    lastName: r.lastName ?? null,
  });
}

// —— 写 JSONL ——
const jsonlPath = path.join(outDir, cfg.output.jsonl);
fs.writeFileSync(jsonlPath, ''); // 每次以本批记录覆盖，避免跨运行重复
const jsonl = fs.createWriteStream(jsonlPath, { flags: 'a' });
for (const rec of allRecords) {
  jsonl.write(`${JSON.stringify(rec)}\n`);
}
await new Promise((resolve) => jsonl.end(resolve));

// —— 写 SQL（方案 B 双表：主表 vod_items + 源映射 vod_item_sources） ——
const sqlPath = path.join(outDir, cfg.output.sql);
const ITEM_COLS = [
  'name', 'name_norm', 'pic', 'type_name', 'year', 'area', 'remarks', 'en', 'actor', 'director', 'blurb',
];

function itemSql(rec) {
  const vals = ITEM_COLS.map((c) => sqlValue(rec[c])).join(', ');
  return (
    `INSERT INTO vod_items (${ITEM_COLS.join(', ')}, synced_at) VALUES (${vals}, datetime('now')) ` +
    `ON CONFLICT(name_norm) DO UPDATE SET ` +
    `pic=excluded.pic, type_name=excluded.type_name, year=excluded.year, area=excluded.area, ` +
    `remarks=excluded.remarks, en=excluded.en, actor=excluded.actor, director=excluded.director, ` +
    `blurb=excluded.blurb, synced_at=datetime('now');`
  );
}

function sourceSql(rec) {
  const literals = [
    sqlValue(rec.source_key), sqlValue(rec.source_name), sqlValue(rec.vod_id),
    sqlValue(rec.play_from), sqlValue(rec.episodes_json),
  ].join(', ');
  return (
    `INSERT INTO vod_item_sources (item_id, source_key, source_name, vod_id, play_from, episodes_json) ` +
    `SELECT i.id, ${literals} FROM vod_items i WHERE i.name_norm = ${sqlValue(rec.name_norm)} ` +
    `ON CONFLICT(source_key, vod_id) DO UPDATE SET ` +
    `source_name=excluded.source_name, play_from=excluded.play_from, episodes_json=excluded.episodes_json;`
  );
}

const lines = [
  '-- oetv 影片元数据（由 scripts/fetch.mjs 生成，方案 B 双表）',
  `-- sources: ${sources.map((s) => `${s.name} (${s.key})`).join(', ')}`,
  `-- mode: ${mode}`,
  'BEGIN TRANSACTION;',
];
for (const rec of allRecords) {
  lines.push(itemSql(rec));
  lines.push(sourceSql(rec));
}
lines.push('COMMIT;');
fs.writeFileSync(sqlPath, lines.join('\n'));

// —— 可选：分批推送到 Worker 导入接口 ——
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function uploadToWorker(records) {
  if (!uploadCfg.endpoint || !uploadCfg.token) {
    console.warn('[upload:worker] 未配置 endpoint/token，跳过推送');
    return { pushed: 0, batches: 0, failures: [] };
  }
  const failures = [];
  const batches = chunk(records, uploadCfg.batchSize);
  let pushed = 0;
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i];
    let ok = false;
    let lastErr;
    for (let attempt = 1; attempt <= fetchCfg.retries; attempt += 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), fetchCfg.timeoutMs);
      try {
        const res = await fetch(uploadCfg.endpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${uploadCfg.token}`,
            'Content-Type': 'application/json',
            'User-Agent': UA,
          },
          body: JSON.stringify({ items: batch }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
        }
        ok = true;
        break;
      } catch (err) {
        lastErr = err;
        await sleep(fetchCfg.retryDelayMs * 2 ** (attempt - 1));
      } finally {
        clearTimeout(timer);
      }
    }
    if (ok) {
      pushed += batch.length;
      console.log(`[upload] 批次 ${i + 1}/${batches.length} 写入 ${batch.length} 条`);
    } else {
      failures.push({ batch: i + 1, error: String(lastErr && lastErr.message ? lastErr.message : lastErr) });
      console.error(`[upload] 批次 ${i + 1} 失败: ${lastErr && lastErr.message ? lastErr.message : lastErr}`);
    }
  }
  return { pushed, batches: batches.length, failures };
}

async function uploadD1Rest(records) {
  if (!uploadCfg.accountId || !uploadCfg.databaseId || !uploadCfg.apiToken) {
    console.warn('[upload:d1-rest] 未配置 accountId/databaseId/apiToken，跳过推送');
    return { pushed: 0, batches: 0, failures: [] };
  }
  try {
    const client = new D1RestClient({
      accountId: uploadCfg.accountId,
      databaseId: uploadCfg.databaseId,
      apiToken: uploadCfg.apiToken,
      batchSize: uploadCfg.batchSize,
      timeoutMs: fetchCfg.timeoutMs,
      retries: fetchCfg.retries,
      retryDelayMs: fetchCfg.retryDelayMs,
      baseUrl: process.env.D1_BASE_URL || undefined,
    });
    const r = await syncD1Records(client, records);
    console.log(`[upload:d1-rest] 主表记录 ${r.items}（新增+更新），源映射 ${r.sources}，批次 ${r.batches}`);
    return { pushed: r.sources, batches: r.batches, failures: [] };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    console.error(`[upload:d1-rest] 失败: ${message}`);
    return { pushed: 0, batches: 0, failures: [{ error: message }] };
  }
}

async function uploadTurso(records, target) {
  const t = target || { name: 'data', url: uploadCfg.tursoUrl, token: uploadCfg.tursoToken };
  if (!t.url || !t.token) {
    console.warn(`[upload:turso][${t.name}] 未配置凭证，跳过推送`);
    return { pushed: 0, batches: 0, failures: [] };
  }
  try {
    const client = new TursoClient({
      url: t.url,
      authToken: t.token,
      batchSize: Math.min(uploadCfg.batchSize, UPLOAD_BATCH_SIZE),
      timeoutMs: UPLOAD_TIMEOUT_MS,
      retries: fetchCfg.retries,
      retryDelayMs: fetchCfg.retryDelayMs,
    });
    const r = await syncTursoRecords(client, records);
    console.log(`[upload:turso][${t.name}] 主表记录 ${r.items}（新增+更新），源映射 ${r.sources}，批次 ${r.batches}`);
    return { pushed: r.sources, batches: r.batches, failures: [] };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    console.error(`[upload:turso][${t.name}] 失败: ${message}`);
    return { pushed: 0, batches: 0, failures: [{ target: t.name, error: message }] };
  }
}

let uploadResult = { pushed: 0, batches: 0, failures: [], targets: [] };
// 本次实际写入的影片库（runlog 要往每个库各写一份日志）：已在抓取阶段解析好，见上方 uploadTargets
if (uploadCfg.mode === 'worker') {
  uploadResult = await uploadToWorker(allRecords);
} else if (uploadCfg.mode === 'd1-rest') {
  uploadResult = await uploadD1Rest(allRecords);
} else if (uploadCfg.mode === 'turso') {
  // 全量模式已在抓取阶段每 N 页入库，这里不再整批重传（避免双倍写额度）
  const targets = uploadTargets;
  if (targets.length === 0) {
    console.log('[upload] 没有可用目标，跳过写入');
  }
  let agg;
  if (mode === 'full') {
    // 全量：抓取阶段已按窗口入库，这里只汇总，不再整批重传
    agg = {
      pushed: flushStats.total,
      batches: 0,
      failures: [...flushStats.failures],
      targets: targets.map((t) => ({ name: t.name, pushed: flushStats.perTarget[t.name] || 0, batches: 0, failures: 0 })),
    };
  } else {
    // 增量：没有分批 flush，仍走整批上传
    agg = { pushed: 0, batches: 0, failures: [], targets: [] };
    for (const t of targets) {
      const r = await uploadTurso(allRecords, t);
      agg.batches += r.batches;
      for (const f of r.failures) agg.failures.push(f);
      if (agg.pushed === 0) agg.pushed = r.pushed;
      agg.targets.push({ name: t.name, pushed: r.pushed, batches: r.batches, failures: r.failures.length });
    }
  }
  uploadResult = agg;
  if (targets.length) {
    console.log(`[upload] 分批入库完成 ${targets.length} 个目标：${agg.targets.map((x) => `${x.name}(${x.pushed})`).join(', ')}`);
    if (agg.failures.length) console.error(`[upload] 分批入库失败 ${agg.failures.length} 处，见上方 [flush] 日志`);
  }
} else {
  console.log('[upload] 未启用上传（mode=none），仅产出本地文件');
}

// —— 失败清单 ——
writeFailures(failures, uploadResult.failures);

// —— 运行汇总：状态文件（本次摘要 + 上次对比）+ 追加运行日志 ——
const finishedAt = new Date().toISOString();
const durationMs = Date.now() - startedMs;
const categoryTotals = {};
for (const rep of sourceReports) {
  for (const [cat, n] of Object.entries(rep.categoryCounts || {})) {
    categoryTotals[cat] = (categoryTotals[cat] || 0) + n;
  }
}
// 成功页数按各源实际抓取页汇总（增量模式没有 checkpoint 页集合，用 donePages.size 会恒为 0）
const okPagesTotal = sourceReports.reduce((a, r) => a + (r.okPages || 0), 0);
const state = {
  startedAt,
  finishedAt,
  durationMs,
  mode,
  totalRecords: allRecords.length,
  totalPages,
  okPages: okPagesTotal,
  failures: failures.length,
  upload: { mode: uploadCfg.mode, pushed: uploadResult.pushed, batches: uploadResult.batches, failures: uploadResult.failures.length },
  sources: sourceReports,
  categoryCounts: categoryTotals,
  previous: lastState ? { startedAt: lastState.startedAt, totalRecords: lastState.totalRecords } : null,
};
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

const logLine = `[${finishedAt}] mode=${mode} 耗时=${(durationMs / 1000).toFixed(1)}s 记录=${allRecords.length} 成功页=${okPagesTotal}/${totalPages} 失败=${failures.length} 推送=${uploadResult.pushed} 源=[${sourceReports.map((s) => `${s.key}:${s.status}(${s.records})`).join(', ')}]\n`;
fs.appendFileSync(runLogPath, logLine);

console.log('—— 完成 ——');
for (const rep of sourceReports) {
  const dir = rep.order ? ` 排序=${rep.order.order}(${rep.order.basis})` : '';
  const hit = rep.hitSeen ? ` 已采命中=${rep.hitSeen}` : '';
  const stop = rep.stopReason ? ` 停止=${rep.stopReason}` : '';
  console.log(`[源] ${rep.name} (${rep.key}) 状态=${rep.status} 页=${rep.okPages}/${rep.pagecount} 记录=${rep.records} 失败=${rep.failures}${dir}${hit}${stop}`);
}
console.log(`页数: 成功 ${okPagesTotal}/${totalPages}，失败 ${failures.length}`);
console.log(`记录: ${allRecords.length} 条（去重后）`);
if (uploadCfg.mode !== 'none') {
  console.log(`推送(${uploadCfg.mode}): ${uploadResult.pushed}/${allRecords.length} 条，失败批次 ${uploadResult.failures.length}`);
}
console.log(`JSONL: ${path.relative(root, jsonlPath)}`);
console.log(`SQL:   ${path.relative(root, sqlPath)}`);
console.log(`状态: ${path.relative(root, statePath)}`);

// 退出口径：上传批次失败，或全部源都未采到任何记录，才算失败退出；
// 单源/单页偶发 403/503 只记入 failures 与日志，不拖垮整次任务。
const uploadFailed = uploadResult.failures.length > 0;
const collectedNothing = allRecords.length === 0;
const exitCode = uploadFailed || collectedNothing ? 2 : 0;
const status = collectedNothing ? 'failed' : (failures.length > 0 || uploadFailed ? 'partial' : 'ok');

// —— 运行日志落库：sync_runs（整体）+ sync_results（每源明细），写进日志库 skdlog ——
async function writeRunLog() {
  if (String(process.env.LOG_TO_DB || 'true').toLowerCase() === 'false') {
    console.log('[runlog] LOG_TO_DB=false，跳过日志落库');
    return;
  }
  // 日志写两份来源：① 本次写入的每个影片库各一份；② 独立日志库（config.targets 里 kind:log）一份。
  const normU = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/^libsql:/, 'https:');
  const dests = [];
  for (const t of uploadTargets) dests.push({ label: `影片库[${t.name}]`, url: t.url, token: t.token });
  const logDef = (cfg.targets || {}).log;
  if (logDef) {
    const u = String(logDef.url || (logDef.envUrl ? process.env[logDef.envUrl] : '') || '').trim();
    const tk = String(logDef.token || (logDef.envToken ? process.env[logDef.envToken] : '') || '').trim();
    if (u && tk) dests.push({ label: '日志库[log]', url: u, token: tk });
    else console.warn('[runlog] 独立日志库 log 凭证未配置，跳过这一份');
  } else {
    const u = (process.env.LOG_TURSO_DB_URL || '').trim();
    const tk = (process.env.LOG_TURSO_DB_AUTH_TOKEN || '').trim();
    if (u && tk) dests.push({ label: '日志库[LOG_TURSO_DB_URL]', url: u, token: tk });
  }
  // 同一物理库只写一次
  const uniq = [];
  const seen = new Set();
  for (const d of dests) {
    const k = normU(d.url);
    if (!k || seen.has(k)) continue;
    seen.add(k); uniq.push(d);
  }
  if (uniq.length === 0) {
    console.warn('[runlog] 没有可写的日志目标（无影片库且无独立日志库），跳过日志落库');
    return;
  }
  const runId = process.env.RUN_ID || null;
  const job = process.env.JOB_NAME || 'multi-update';
  let okCount = 0;
  for (const dest of uniq) {
  try {
    const client = new TursoClient({
      url: dest.url,
      authToken: dest.token,
      timeoutMs: fetchCfg.timeoutMs,
      retries: fetchCfg.retries,
      retryDelayMs: fetchCfg.retryDelayMs,
    });
    await recordRun(client, {
      run_id: runId,
      job,
      mode,
      trigger: process.env.RUN_TRIGGER || 'local',
      repo: process.env.RUN_REPO || null,
      actor: process.env.RUN_ACTOR || null,
      started_at: state.startedAt,
      finished_at: state.finishedAt,
      duration_ms: state.durationMs,
      records: state.totalRecords,
      pages_ok: state.okPages,
      pages_total: state.totalPages,
      failures: state.failures,
      upload_mode: state.upload.mode,
      pushed: state.upload.pushed,
      upload_failures: state.upload.failures,
      status,
      exit_code: exitCode,
      sources_json: state.sources,
      message: failures.slice(0, 5)
        .map((f) => `${f.source || '-'}#${f.page || 0}: ${String(f.error || '').slice(0, 80)}`)
        .join(' | ') || null,
    });
    const n = await recordResults(client, { runId, job, mode }, sourceReports);
    okCount += 1;
    console.log(`[runlog] ${dest.label} 已写入：sync_runs 1 行（status=${status} exit=${exitCode}），sync_results ${n} 行`);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.warn(`[runlog] ${dest.label} 日志落库失败（不影响主任务）: ${msg}`);
    if (/no such table/i.test(msg)) {
      console.warn('[runlog] 提示：先执行 node scripts/init-db.mjs 建表（影片库会自动带日志表）');
    }
  }
  }
  console.log(`[runlog] 日志落库完成：${okCount}/${uniq.length} 个目标成功`);
}

await writeRunLog();

if (exitCode) process.exit(exitCode);
