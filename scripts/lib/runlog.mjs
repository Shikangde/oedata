/**
 * 日志落库：把一次运行的摘要写进 sync_runs，把每源明细写进 sync_results。
 *
 * 日志库与影片库分开：LOG_TURSO_DB_URL 指向 skdlog，多个采集仓库共用同一套凭证，
 * 谁跑都能写进同一张表，看历史不用来回切仓库。
 *
 * 写入失败不影响主任务，只打警告（由调用方处理）。
 */

const RUN_COLUMNS = [
  'run_id', 'job', 'mode', 'trigger', 'repo', 'actor',
  'started_at', 'finished_at', 'duration_ms',
  'records', 'pages_ok', 'pages_total', 'failures',
  'upload_mode', 'pushed', 'upload_failures',
  'status', 'exit_code', 'sources_json', 'message',
];

const RESULT_COLUMNS = [
  'run_id', 'job', 'mode', 'source_key', 'source_name',
  'status', 'records', 'pages_ok', 'pages_total', 'failures',
  'first_page', 'last_page', 'first_name', 'last_name',
  'category_json', 'detail_json',
];

function pick(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** 写一条整体运行日志（sync_runs）。 */
export async function recordRun(client, entry) {
  const sql =
    `INSERT INTO sync_runs (${RUN_COLUMNS.join(', ')}) VALUES (` +
    RUN_COLUMNS.map((c) => (c === 'finished_at' ? "COALESCE(?, datetime('now'))" : '?')).join(', ') +
    ')';
  const args = RUN_COLUMNS.map((c) =>
    c === 'finished_at' ? (entry.finished_at ? pick(entry.finished_at) : null) : pick(entry[c])
  );
  await client.batch([{ sql, args }]);
  return true;
}

/**
 * 写运行结果明细（sync_results），每个源一行。
 * @param {object} meta { runId, job, mode }
 * @param {object[]} reports 每源统计（fetch.mjs 的 sourceReports）
 */
export async function recordResults(client, meta, reports) {
  if (!reports || reports.length === 0) return 0;
  const sql =
    `INSERT INTO sync_results (${RESULT_COLUMNS.join(', ')}) VALUES (` +
    RESULT_COLUMNS.map(() => '?').join(', ') + ')';
  const stmts = reports.map((r) => ({
    sql,
    args: RESULT_COLUMNS.map((c) => {
      switch (c) {
        case 'run_id': return pick(meta.runId);
        case 'job': return pick(meta.job);
        case 'mode': return pick(meta.mode);
        case 'source_key': return pick(r.key);
        case 'source_name': return pick(r.name);
        case 'status': return pick(r.status);
        case 'records': return pick(r.records);
        case 'pages_ok': return pick(r.okPages);
        case 'pages_total': return pick(r.pagecount);
        case 'failures': return pick(r.failures);
        case 'first_page': return pick(r.firstPage ?? null);
        case 'last_page': return pick(r.lastPage ?? null);
        case 'first_name': return pick(r.firstName ?? null);
        case 'last_name': return pick(r.lastName ?? null);
        case 'category_json': return pick(r.categoryCounts ?? null);
        case 'detail_json': return pick({ order: r.order, stopReason: r.stopReason, hitSeen: r.hitSeen });
        default: return null;
      }
    }),
  }));
  await client.batch(stmts);
  return stmts.length;
}

/** 最近运行历史。 */
export async function readRuns(client, { limit = 20, job = null } = {}) {
  const n = Math.max(1, Math.min(200, Number(limit) || 20));
  const where = job ? `WHERE job = '${String(job).replace(/'/g, '')}'` : '';
  return client.query(
    `SELECT id, run_id, job, mode, trigger, repo, actor, started_at, finished_at, duration_ms,
            records, pages_ok, pages_total, failures, upload_mode, pushed, upload_failures,
            status, exit_code, message
       FROM sync_runs ${where} ORDER BY id DESC LIMIT ${n}`
  );
}

/** 某次运行的结果明细。 */
export async function readResults(client, runId) {
  return client.query(
    `SELECT source_key, source_name, status, records, pages_ok, pages_total, failures,
            first_page, last_page, first_name, last_name, created_at
       FROM sync_results WHERE run_id = ? ORDER BY id`,
    [runId]
  );
}
