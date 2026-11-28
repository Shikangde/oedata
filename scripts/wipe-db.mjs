/**
 * 清库：清空某个库里所有业务数据（表结构保留）。
 *
 * 用法：
 *   node scripts/wipe-db.mjs --target data --confirm data --dry-run   # 只统计，不删（先看这个）
 *   node scripts/wipe-db.mjs --target data --confirm data             # 真删
 *   node scripts/wipe-db.mjs --target data --confirm data --all       # 连分类字典 vod_categories 一起清
 *   node scripts/wipe-db.mjs --target data --confirm data --drop      # 直接 DROP 全部表（需再跑 init-db 重建）
 *
 * 安全设计：
 *   1) --confirm 的值必须与 --target 完全一致，否则拒绝执行（防手滑敲错库）；
 *   2) 默认保留 vod_categories（85 条固定分类字典），清完不影响采集分类映射；
 *   3) --dry-run 只列表和行数，不执行任何删除。
 *
 * 凭证来自 config.targets 的 envUrl / envToken（与 init-db 一致）。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const argv = process.argv.slice(2);
const get = (flag) => {
  const i = argv.indexOf(`--${flag}`);
  return i >= 0 ? String(argv[i + 1] || '').trim() : '';
};
const target = get('target');
const confirm = get('confirm');
const dryRun = argv.includes('--dry-run');
const wipeCategories = argv.includes('--all');
const dropMode = argv.includes('--drop');

if (!target) {
  console.error('用法: node scripts/wipe-db.mjs --target <库名> --confirm <库名> [--dry-run] [--all] [--drop]');
  process.exit(2);
}
if (confirm !== target) {
  console.error(`[wipe] 拒绝执行：--confirm 必须是 "${target}"（当前是 "${confirm || '空'}"）`);
  process.exit(2);
}

const cfgFile = fs.existsSync(path.join(root, 'config.json')) ? 'config.json' : 'config.example.json';
const targets = JSON.parse(fs.readFileSync(path.join(root, cfgFile), 'utf8')).targets || {};
const def = targets[target];
if (!def) {
  console.error(`[wipe] config.targets 里没有 "${target}"（现有：${Object.keys(targets).join(', ')}）`);
  process.exit(2);
}
const url = String(def.url || (def.envUrl ? process.env[def.envUrl] : '') || '').trim();
const token = String(def.token || (def.envToken ? process.env[def.envToken] : '') || '').trim();
if (!url || !token) {
  console.error(`[wipe] ${target} 凭证未配置（检查 .env 的 ${def.envUrl} / ${def.envToken}）`);
  process.exit(2);
}
const base = url.replace(/\/+$/, '').replace(/^libsql:/, 'https:');

async function sql(statements) {
  const res = await fetch(`${base}/v2/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: statements.map((s) => ({ type: 'execute', stmt: { sql: s } })),
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  const json = JSON.parse(text);
  const errs = (json.results || []).filter((r) => r.type === 'error');
  if (errs.length) throw new Error(`SQL 错误: ${JSON.stringify(errs[0]).slice(0, 200)}`);
  return json.results || [];
}

const rowsOf = (r) => (r?.response?.result?.rows || []).map((x) => (typeof x[0] === 'object' && x[0] ? x[0].value : x[0]));
const isDataTable = (t) => (wipeCategories ? true : t !== 'vod_categories');

(async () => {
  const [tableRes] = await sql([
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ]);
  const tables = rowsOf(tableRes);
  if (!tables.length) {
    console.log(`[wipe] ${target} 没有任何表，无需清理`);
    return;
  }
  const targets = tables.filter(isDataTable);
  const kept = tables.filter((t) => !isDataTable(t));

  // 行数统计
  const counts = {};
  for (const t of targets) {
    const [r] = await sql([`SELECT COUNT(*) AS n FROM "${t}"`]);
    counts[t] = Number(rowsOf(r)[0] ?? 0);
  }
  console.log(`[wipe] 库: ${target} (${base})`);
  console.log(`[wipe] 将清理 ${targets.length} 张表:`);
  for (const t of targets) console.log(`   - ${t.padEnd(20)} ${counts[t]} 行`);
  if (kept.length) console.log(`[wipe] 保留（分类字典）: ${kept.join(', ')}`);

  if (dryRun) {
    console.log('[wipe] --dry-run：以上仅为统计，未执行任何删除');
    return;
  }

  if (dropMode) {
    await sql(targets.map((t) => `DROP TABLE IF EXISTS "${t}"`));
    console.log(`[wipe] 已 DROP ${targets.length} 张表；请再执行 node scripts/init-db.mjs --target ${target} 重建`);
    return;
  }

  // 默认：DELETE 所有行，再重置自增序列
  await sql(targets.map((t) => `DELETE FROM "${t}"`));
  const hasSeq = tables.includes('sqlite_sequence');
  if (hasSeq) {
    await sql([
      `DELETE FROM sqlite_sequence WHERE name IN (${targets.map((t) => `'${t.replace(/'/g, '')}'`).join(', ')})`,
    ]);
  }
  const sum = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(`[wipe] 已清空 ${targets.length} 张表，共删除 ${sum} 行${hasSeq ? '，并重置自增序列' : ''}`);
})().catch((err) => {
  console.error('[wipe] 失败:', err instanceof Error ? err.message : err);
  process.exit(2);
});
