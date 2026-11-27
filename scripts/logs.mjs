/**
 * 查看采集运行日志（日志库 skdlog 的 sync_runs / sync_results）。
 * 多个采集仓库都写进同一张表，一条命令看完所有历史。
 *
 * 用法：
 *   node scripts/logs.mjs                     # 最近 20 条运行
 *   node scripts/logs.mjs --limit 50
 *   node scripts/logs.mjs --job multi-update  # 只看多接口更新
 *   node scripts/logs.mjs --job single-full   # 只看单接口全量
 *   node scripts/logs.mjs --run 46006944317   # 看某次运行的每源明细
 *
 * 凭证：LOG_TURSO_DB_URL / LOG_TURSO_DB_AUTH_TOKEN 优先，否则回落 TURSO_DB_URL / TURSO_DB_AUTH_TOKEN。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TursoClient } from './lib/turso.mjs';
import { readRuns, readResults } from './lib/runlog.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const argv = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  return argv[i + 1] ?? fallback;
}

const limit = Number(arg('limit', 20));
const job = arg('job', null);
const runFilter = arg('run', null);

const url = (process.env.LOG_TURSO_DB_URL || process.env.TURSO_DB_URL || '').trim();
const token = (process.env.LOG_TURSO_DB_AUTH_TOKEN || process.env.TURSO_DB_AUTH_TOKEN || '').trim();
if (!url || !token) {
  console.error('缺少日志库凭证（LOG_TURSO_DB_URL 或 TURSO_DB_URL）');
  process.exit(1);
}

const client = new TursoClient({ url, authToken: token });

const pad = (s, n) => {
  const str = String(s ?? '-');
  const w = [...str].reduce((a, c) => a + (c.charCodeAt(0) > 127 ? 2 : 1), 0);
  return str + ' '.repeat(Math.max(0, n - w));
};

// —— 单次运行明细 ——
if (runFilter) {
  const rows = await readResults(client, runFilter);
  if (rows.length === 0) {
    console.log(`run_id=${runFilter} 没有结果明细记录`);
    process.exit(0);
  }
  console.log(`run_id=${runFilter} 的每源结果：\n`);
  console.log(
    pad('源', 12) + pad('名称', 12) + pad('状态', 10) + pad('记录', 7) +
    pad('页', 10) + pad('失败', 6) + pad('页范围', 14) + '首条 → 末条'
  );
  console.log('-'.repeat(120));
  for (const r of rows) {
    const range = r.first_page || r.last_page ? `${r.first_page ?? '-'}-${r.last_page ?? '-'}` : '-';
    console.log(
      pad(r.source_key, 12) + pad(r.source_name, 12) + pad(r.status, 10) + pad(r.records, 7) +
      pad(`${r.pages_ok ?? '-'}/${r.pages_total ?? '-'}`, 10) + pad(r.failures, 6) +
      pad(range, 14) + `${String(r.first_name ?? '-').slice(0, 16)} → ${String(r.last_name ?? '-').slice(0, 16)}`
    );
  }
  console.log(`\n共 ${rows.length} 个源。`);
  process.exit(0);
}

// —— 运行列表 ——
const rows = await readRuns(client, { limit, job });
if (rows.length === 0) {
  console.log('日志库还没有运行记录（还没跑过带凭证的采集）');
  process.exit(0);
}

console.log(
  pad('时间', 20) + pad('任务', 14) + pad('模式', 12) + pad('触发', 20) +
  pad('记录', 7) + pad('页', 10) + pad('失败', 6) + pad('推送', 7) + pad('状态', 9) + '耗时'
);
console.log('-'.repeat(115));
for (const r of rows) {
  const t = String(r.finished_at || '').replace('T', ' ').slice(0, 19);
  const dur = r.duration_ms ? `${(Number(r.duration_ms) / 1000).toFixed(0)}s` : '-';
  console.log(
    pad(t, 20) + pad(r.job, 14) + pad(r.mode, 12) + pad(r.trigger, 20) +
    pad(r.records, 7) + pad(`${r.pages_ok ?? '-'}/${r.pages_total ?? '-'}`, 10) +
    pad(r.failures, 6) + pad(r.pushed, 7) + pad(r.status, 9) + dur
  );
  if (r.message) console.log(`  ↳ ${String(r.message).slice(0, 200)}`);
}
console.log(`\n共 ${rows.length} 条${job ? `（job=${job}）` : ''}；按时间倒序。看某次明细：node scripts/logs.mjs --run <run_id>`);
