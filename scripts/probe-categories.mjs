#!/usr/bin/env node
/**
 * 分类体检：探测每个接口实际提供了哪些分类栏目，并核对到固定分类 id 的归一结果。
 *
 *   node scripts/probe-categories.mjs                 # 全部接口
 *   node scripts/probe-categories.mjs site_01 site_05 # 只测指定接口
 *
 * 优点是不写库（纯 GET），可以在建表前后随时跑。
 * 输出：控制台表格 + out/categories-probe.json
 *
 * 判定顺序：
 *   1) `?ac=list`（MacCMS 标准分类接口）→ class[] 里每项的 type_name
 *   2) 该接口没有 ac=list 时，退回抓 `?ac=videolist&pg=1`，用返回记录里的 type_name 去重
 *   3) 两者都失败的接口记为 unreachable，不阻断其余接口
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveCategory, CATEGORIES } from './lib/category.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const cfg = JSON.parse(fs.readFileSync(
  fs.existsSync(path.join(root, 'config.json')) ? path.join(root, 'config.json') : path.join(root, 'config.example.json'),
  'utf8',
));

const want = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const sources = (cfg.sources || []).filter((s) => want.length === 0 || want.includes(s.key));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const TIMEOUT = 15000;

async function getText(url, cookie) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const headers = { 'User-Agent': UA };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(url, { headers, signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/** 部分站点先发一个 document.cookie 的 JS 挑战，带上它再请求一次就能过。 */
async function getJson(url) {
  try {
    return JSON.parse(await getText(url));
  } catch (err) {
    const html = err.text ?? null;
    return JSON.parse(await getText(url));
  }
}

async function getJsonWithCookieFallback(url) {
  const text = await getText(url);
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/document\.cookie\s*=\s*"([^=]+)=([^;"]+)/);
    if (!m) throw new Error('返回非 JSON（' + text.slice(0, 40).replace(/\n/g, ' ') + '）');
    const cookie = `${m[1]}=${m[2]}`;
    const retry = await getText(url, cookie);
    try {
      return JSON.parse(retry);
    } catch {
      throw new Error(`返回非 JSON（JS 挑战 ${m[1]} 未通过）`);
    }
  }
}

async function probeOne(src) {
  const base = String(src.baseUrl).replace(/\/+$/, '');
  const result = { key: src.key, name: src.name, baseUrl: base, via: '', classes: [], error: '' };

  let cls = null;
  try {
    const data = await getJsonWithCookieFallback(`${base}/?ac=list`);
    const arr = Array.isArray(data.class) ? data.class : (Array.isArray(data.list) ? data.list : null);
    if (arr && arr.length) {
      cls = arr.map((c) => ({ type_id: String(c.type_id ?? ''), type_name: String(c.type_name ?? '').trim() }));
      result.via = 'ac=list';
    }
  } catch (e) {
    result.error = `ac=list: ${e.message}`;
  }

  if (!cls) {
    try {
      const data = await getJsonWithCookieFallback(`${base}/?ac=videolist&pg=1`);
      const list = Array.isArray(data.list) ? data.list : [];
      const seen = new Map();
      for (const v of list) {
        const n = String(v.type_name ?? '').trim();
        if (n && !seen.has(n)) seen.set(n, { type_id: String(v.type_id ?? ''), type_name: n });
      }
      cls = [...seen.values()];
      result.via = 'videolist 首页去重';
      result.error = '';
    } catch (e) {
      result.error = `${result.error ? result.error + ' | ' : ''}videolist: ${e.message}`;
    }
  }

  if (!cls) {
    result.error = result.error || '不可达';
    return result;
  }

  const seen = new Map();
  for (const c of cls) {
    if (!c.type_name) continue;
    const cat = resolveCategory(c.type_name);
    const key = `${c.type_name}→${cat.id}`;
    if (!seen.has(key)) seen.set(key, { ...c, category_id: cat.id, category_name: cat.name, matched: cat.id < 99 });
  }
  result.classes = [...seen.values()];
  return result;
}

async function pool(list, size, fn) {
  const out = new Array(list.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(size, list.length) }, async () => {
    while (i < list.length) {
      const idx = i++;
      out[idx] = await fn(list[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

const results = await pool(sources, 3, async (s) => {
  const r = await probeOne(s);
  console.log(`${r.error && r.classes.length === 0 ? '[fail]' : '[ok]  '} ${r.key} ${r.name} 分类 ${r.classes.length} 项（${r.via || '-'}）${r.error ? ' · ' + r.error : ''}`);
  return r;
});

// 汇总
const rawToFixed = new Map();   // "源分类" -> {id,name,hits:[]}
const perSourceStats = [];
for (const r of results) {
  const okCount = r.classes.filter((c) => c.matched).length;
  perSourceStats.push({
    key: r.key, name: r.name, total: r.classes.length, matched: okCount,
    other: r.classes.filter((c) => c.category_id === 34).length,
    unknown: r.classes.filter((c) => c.category_id === 99).length,
    via: r.via, error: r.error || null,
  });
  for (const c of r.classes) {
    const k = c.type_name;
    if (!rawToFixed.has(k)) rawToFixed.set(k, { category_id: c.category_id, category_name: c.category_name, sources: [] });
    rawToFixed.get(k).sources.push(r.key);
  }
}

const usedIds = new Map(CATEGORIES.map((c) => [c.id, { name: c.name, count: 0, sources: new Set() }]));
for (const [raw, v] of rawToFixed) {
  const slot = usedIds.get(v.category_id);
  if (slot) { slot.count += 1; v.sources.forEach((s) => slot.sources.add(s)); }
}

const report = {
  generatedAt: new Date().toISOString(),
  totalSources: sources.length,
  reachable: results.filter((r) => r.classes.length > 0).length,
  unreachable: results.filter((r) => r.classes.length === 0).map((r) => ({ key: r.key, name: r.name, error: r.error })),
  perSource: perSourceStats,
  rawMapping: [...rawToFixed.entries()].map(([raw, v]) => ({ raw, ...v, sources: v.sources })),
  categoryCoverage: [...usedIds.entries()]
    .filter(([, v]) => v.count > 0)
    .map(([id, v]) => ({ id, name: v.name, rawCount: v.count, sources: v.sources.size })),
  emptyCategories: [...usedIds.entries()].filter(([, v]) => v.count === 0).map(([id, v]) => ({ id, name: v.name })),
};

fs.mkdirSync(path.join(root, 'out'), { recursive: true });
fs.writeFileSync(path.join(root, 'out/categories-probe.json'), JSON.stringify(report, null, 2), 'utf8');
fs.writeFileSync(path.join(root, 'out/categories-probe.md'), renderMarkdown(report), 'utf8');

console.log('\n—— 汇总 ——');
console.log(`接口 ${report.reachable}/${report.totalSources} 可读分类，原始分类名 ${rawToFixed.size} 个`);

const unknownRaw = report.rawMapping.filter((m) => m.category_id === 99);
console.log(`落到「未分类(99)」的原始叫法 ${unknownRaw.length} 个`);
const otherRaw = report.rawMapping.filter((m) => m.category_id === 34);
console.log(`落到「其他(34)」的原始叫法 ${otherRaw.length} 个`);
console.log('每个固定分类命中了多少种源站叫法:', report.categoryCoverage.map((c) => `${c.id}=${c.rawCount}`).join(' '));
if (report.unreachable.length) console.log('不可达接口:', report.unreachable.map((r) => `${r.key}(${r.name})`).join('、'));
console.log('报告: out/categories-probe.json / out/categories-probe.md');

function renderMarkdown(rep) {
  const lines = [];
  lines.push('# 接口分类体检', '');
  lines.push(`生成时间：${rep.generatedAt}`, `可读接口：${rep.reachable}/${rep.totalSources}`, '');
  lines.push('## 各接口', '', '| 接口 | 分类数 | 命中固定分类 | 落其他(34) | 落未分类(99) | 来源 |', '|---|---|---|---|---|---|');
  for (const s of rep.perSource) {
    lines.push(`| ${s.name}(${s.key}) | ${s.total} | ${s.matched} | ${s.other} | ${s.unknown} | ${s.error ? '不可达' : s.via} |`);
  }
  lines.push('', '## 原始分类名 → 固定分类', '', '| 源站写得 | → | 分类 id | 分类名 | 出现接口数 |', '|---|---|---|---|---|');
  for (const m of rep.rawMapping.sort((a, b) => a.category_id - b.category_id)) {
    lines.push(`| ${m.raw} | → | ${m.category_id} | ${m.category_name} | ${m.sources.length} |`);
  }
  lines.push('', '## 固定分类覆盖', '', '| id | 分类 | 覆盖到的源站分类名数量 |', '|---|---|---|');
  for (const c of rep.categoryCoverage) lines.push(`| ${c.id} | ${c.name} | ${c.rawCount} |`);
  if (rep.emptyCategories.length) {
    lines.push('', `空分类（当前所有接口都没提供）：${rep.emptyCategories.map((c) => c.name).join('、')}`);
  }
  return lines.join('\n') + '\n';
}
