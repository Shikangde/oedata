/**
 * 上传目标解析：决定本次采集的数据写进哪个（或哪些）数据库。
 *
 * 配置在 config.json 的 targets 里，每项给出「凭证从哪个环境变量取」：
 *   {
 *     "targets": {
 *       "data":  { "envUrl": "TURSO_DB_URL",     "envToken": "TURSO_DB_AUTH_TOKEN" },
 *       "data2": { "envUrl": "TURSO2_DB_URL",    "envToken": "TURSO2_DB_AUTH_TOKEN" },
 *       "log":   { "envUrl": "LOG_TURSO_DB_URL", "envToken": "LOG_TURSO_DB_AUTH_TOKEN" }
 *     }
 *   }
 *
 * 运行时用 UPLOAD_TARGET 选择：
 *   UPLOAD_TARGET=data            # 只写主影片库（默认）
 *   UPLOAD_TARGET=data,data2      # 双写两个影片库
 *   UPLOAD_TARGET=all             # 写 targets 里所有能拿到凭证的
 *   UPLOAD_TARGET=none            # 不写库，只出产物
 *
 * 每个 target 也可以直接写死 url / token（本地调试用，不建议进仓库）。
 */

export function resolveTargets(config, env = process.env) {
  const defs = config.targets || {};
  const raw = String(env.UPLOAD_TARGET || 'data').trim();
  if (raw.toLowerCase() === 'none') return [];

  const wanted = raw.toLowerCase() === 'all' ? Object.keys(defs) : raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (wanted.length === 0) return [];

  const out = [];
  const skipped = [];

  for (const name of wanted) {
    const d = defs[name];
    if (!d) throw new Error(`UPLOAD_TARGET 里的 "${name}" 在 config.targets 中不存在`);
    // kind:log 的库只装日志表，不能当影片写入目标（日志由 fetch 的 runlog 段单独写）
    if (String(d.kind || 'data') === 'log') {
      if (raw.toLowerCase() !== 'all') console.warn(`[targets] "${name}" 是日志库（kind:log），跳过影片写入`);
      continue;
    }
    const pick = (key) => (key ? (env[key] ?? env[String(key).toUpperCase()] ?? '') : '');
    const url = String(d.url || pick(d.envUrl) || '').trim();
    const token = String(d.token || pick(d.envToken) || '').trim();
    if (!url || !token) {
      skipped.push(name);
      continue;
    }
    out.push({
      name,
      kind: d.kind || 'data',
      url: url.replace(/\/+$/, '').replace(/^libsql:/, 'https:'),
      token,
    });
  }

  if (skipped.length) {
    console.warn(`[targets] 跳过未配置凭证的目标: ${skipped.join(', ')}`);
  }
  if (out.length === 0) {
    console.warn('[targets] 没有可用的上传目标（检查 config.targets 与对应环境变量）');
  } else {
    console.log(`[targets] 本次写入目标: ${out.map((t) => t.name).join(', ')}`);
  }
  return out;
}
