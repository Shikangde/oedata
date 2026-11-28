#!/usr/bin/env node
/**
 * 导出两层分类字典：
 *   out/source_categories.csv  —— 全量明细（一个源站栏目一行，含大/小分类与是否排除）
 *   out/分类对照表.md          —— 大分类 → 小分类 → 各源站原始栏目，全部列出
 *
 *   node scripts/export-categories.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TursoClient } from './lib/turso.mjs';
import { categoryTree, BIG_CATEGORIES } from './lib/category.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'out');

const client = new TursoClient({
  url: process.env.TURSO_DB_URL,
  authToken: process.env.TURSO_DB_AUTH_TOKEN,
});

const esc = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const rows = await client.query(
  'SELECT source_key, source_name, type_id, type_name, big_id, big_name, sub_id, sub_name, excluded ' +
  'FROM source_categories ORDER BY big_id, sub_id, source_key, type_id'
);

fs.mkdirSync(OUT, { recursive: true });

const isEx = (v) => v === 1 || v === '1' || v === true;
for (const r of rows) r.isEx = isEx(r.excluded);
const excluded = rows.filter((r) => r.isEx);

// ── CSV ──
const csv = ['源站编号,源站名称,源站栏目ID,源站栏目名,大分类ID,大分类,小分类ID,小分类,是否排除'];
for (const r of rows) {
  csv.push([r.source_key, r.source_name, r.type_id, r.type_name, r.big_id ?? '', r.big_name ?? '',
    r.sub_id ?? '', r.sub_name ?? '', isEx(r.excluded) ? '是' : ''].map(esc).join(','));
}
fs.writeFileSync(path.join(OUT, 'source_categories.csv'), '\uFEFF' + csv.join('\n') + '\n', 'utf8');

// ── MD ──
const md = [
  '# 两层分类对照表（大分类 → 小分类）',
  '',
  `` + `数据表 \`source_categories\` 共 ${rows.length} 条，覆盖 ${new Set(rows.map((r) => r.source_key)).size} 个接口；`
  + `其中归入分类 ${rows.length - excluded.length} 条，不归分类（预告/资讯等）${excluded.length} 条。`,
  '',
  '## 分类总览',
  '',
  '| 大分类 | 小分类数 | 小分类 |',
  '| --- | --- | --- |',
];
for (const b of categoryTree()) {
  md.push(`| ${b.id} ${b.name} | ${b.children.length} | ${b.children.map((c) => `${c.id} ${c.name}`).join('、')} |`);
}

md.push('', '## 逐条明细', '');
for (const big of BIG_CATEGORIES) {
  const bigRows = rows.filter((r) => Number(r.big_id) === big.id);
  if (!bigRows.length) continue;
  md.push(`### 大分类 ${big.id} ${big.name}（${bigRows.filter((r) => !r.isEx).length} 个源站栏目）`, '');
  // 小分类
  const subIds = [...new Set(bigRows.map((r) => Number(r.sub_id)))].sort((a, b) => a - b);
  for (const sid of subIds) {
    const list = bigRows.filter((r) => Number(r.sub_id) === sid);
    const title = sid === 0 ? '（只到大分类，源站没给细分）' : `小分类 ${sid} ${list[0].sub_name}`;
    md.push(`#### ${title} —— ${list.length} 个栏目`, '');
    md.push('| 源站 | 源站栏目ID | 源站栏目名 |', '| --- | --- | --- |');
    for (const r of list) md.push(`| ${r.source_name}（${r.source_key}） | ${r.type_id} | ${r.type_name} |`);
    md.push('');
  }
}

if (excluded.length) {
  md.push(`### 不归任何分类的栏目（${excluded.length} 条，不入库分类）`, '');
  md.push('| 源站 | 源站栏目ID | 源站栏目名 |', '| --- | --- | --- |');
  for (const r of excluded) md.push(`| ${r.source_name}（${r.source_key}） | ${r.type_id} | ${r.type_name} |`);
  md.push('');
}

md.push('## 各接口栏目数', '', '| 接口 | 名称 | 栏目数 | 归入分类 |', '| --- | --- | --- | --- |');
const per = [...new Set(rows.map((r) => r.source_key))].sort();
for (const k of per) {
  const list = rows.filter((r) => r.source_key === k);
  md.push(`| ${k} | ${list[0].source_name} | ${list.length} | ${list.filter((r) => !r.isEx).length} |`);
}

fs.writeFileSync(path.join(OUT, '分类对照表.md'), md.join('\n') + '\n', 'utf8');
console.log(`导出完成：out/source_categories.csv（${rows.length} 行）、out/分类对照表.md`);
