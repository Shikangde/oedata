/**
 * 拆仓工具：把一个（或一组）接口拆成一个独立可推送的 GitHub 仓库目录。
 *
 * 用法：
 *   node scripts/make-repo-pack.mjs --name oetv-sync-a --sites site_01,site_02 --target data --out ../oetv-sync-a
 *   node scripts/make-repo-pack.mjs --name oetv-sync-b --sites site_11-site_20 --target data2 --out ../oetv-sync-b
 *   node scripts/make-repo-pack.mjs --name oetv-sync-c --range 21-30 --out ../oetv-sync-c
 *
 * 参数：
 *   --name    仓库目录名 / 仓库标识（必填）
 *   --sites   逗号分隔的接口 key，支持段写法 site_01-site_05
 *   --range   简写区间，如 1-10 或 21-30（与 --sites 二选一）
 *   --target  该仓库写入的库名（config.targets 里的名字，默认 data）
 *   --out     输出目录（默认 ../<name>）
 *   --with-update  一并生成定时多接口增量工作流 update.yml（默认不带）
 *
 * 生成的仓库是完整可运行的：scripts/ db/ package.json + config.json +
 * .github/workflows/site-XX.yml（只含本仓库负责的接口）。
 * 仓库内的库凭证统一成 TURSO_DB_URL / TURSO_DB_AUTH_TOKEN 两个 secret，
 * 即“一个仓库 = 一个库”，换库只改 secrets 不需要改文件。
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
function arg(name, def = '') {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const has = (name) => argv.includes(`--${name}`);

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const name = arg('name');
if (!name || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
  console.error('缺少或非法的 --name（只允许字母数字 . _ -）');
  process.exit(2);
}

const target = arg('target', 'data');
const outDir = path.resolve(arg('out', path.join(root, '..', name)));

// 优先用本地私有 config.json（含真实接口地址）；示例里独有的占位接口补进来
const privPath = path.join(root, 'config.json');
const exPath = path.join(root, 'config.example.json');
const example = JSON.parse(fs.readFileSync(exPath, 'utf8'));
const cfg = fs.existsSync(privPath) ? JSON.parse(fs.readFileSync(privPath, 'utf8')) : example;
if (fs.existsSync(privPath)) {
  const have = new Set((cfg.sources || []).map((s) => s.key));
  const extra = (example.sources || []).filter((s) => !have.has(s.key));
  if (extra.length) {
    cfg.sources = [...(cfg.sources || []), ...extra];
    console.log(`[pack] 私有 config 缺 ${extra.length} 个接口，已用示例占位补齐`);
  }
}
const cfgFile = fs.existsSync(privPath) ? 'config.json' : 'config.example.json';
const allKeys = (cfg.sources || []).map((s) => s.key);

function expandRange(range) {
  const m = String(range).match(/^(\d+)-(\d+)$/);
  if (!m) return null;
  const a = +m[1];
  const b = +m[2];
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const out = [];
  for (let i = lo; i <= hi; i += 1) out.push(`site_${String(i).padStart(2, '0')}`);
  return out;
}

let wanted = [];
if (arg('sites')) {
  for (const raw of arg('sites').split(',')) {
    const t = raw.trim();
    if (!t) continue;
    const seg = t.split('-');
    if (seg.length === 2 && /site_\d+/.test(seg[0]) && /site_\d+/.test(seg[1])) {
      const a = +seg[0].replace('site_', '');
      const b = +seg[1].replace('site_', '');
      for (let i = Math.min(a, b); i <= Math.max(a, b); i += 1) wanted.push(`site_${String(i).padStart(2, '0')}`);
    } else {
      wanted.push(t);
    }
  }
} else if (arg('range')) {
  wanted = expandRange(arg('range')) || [];
} else {
  console.error('需要 --sites 或 --range 指定本仓库负责的接口');
  process.exit(2);
}

wanted = [...new Set(wanted)];
const unknown = wanted.filter((k) => !allKeys.includes(k));
if (unknown.length) {
  console.error(`${cfgFile} 里没有这些接口：${unknown.join(', ')}`);
  console.error(`可用接口：${allKeys.join(', ')}`);
  process.exit(2);
}
if (!cfg.targets || !cfg.targets[target]) {
  console.error(`config.targets 里没有 "${target}"（当前有：${Object.keys(cfg.targets || {}).join(', ')}）`);
  process.exit(2);
}

// 1) 复制仓库骨架
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const item of ['scripts', 'db']) {
  fs.cpSync(path.join(root, item), path.join(outDir, item), { recursive: true });
}
for (const item of ['package.json', 'README.md', '单接口工作流管理.md']) {
  const p = path.join(root, item);
  if (fs.existsSync(p)) fs.copyFileSync(p, path.join(outDir, path.basename(p)));
}

// 2) 生成本仓库 config.json：只保留本仓库接口，库凭证统一为 TURSO_DB_URL
const sources = (cfg.sources || [])
  .filter((s) => wanted.includes(s.key))
  .map((s) => ({ ...s, target: 'data' }));

const newCfg = {
  ...cfg,
  targets: { ...(example.targets || {}), ...(cfg.targets || {}) },
  targets: {
    data: { kind: 'data', envUrl: 'TURSO_DB_URL', envToken: 'TURSO_DB_AUTH_TOKEN' },
    log: { kind: 'log', envUrl: 'LOG_TURSO_DB_URL', envToken: 'LOG_TURSO_DB_AUTH_TOKEN' },
  },  // 覆盖上面合并来的多库定义：拆仓后每仓只用自己那一个库
  sources,
  upload: { ...(cfg.upload || {}), target: 'data' },
};
fs.writeFileSync(path.join(outDir, 'config.json'), `${JSON.stringify(newCfg, null, 2)}\n`);

// 3) 生成工作流：只为本仓库的接口生成，env 里库固定 data
const wfDir = path.join(outDir, '.github', 'workflows');
fs.mkdirSync(wfDir, { recursive: true });

const tpl = fs.readFileSync(path.join(root, '.github', 'workflows', 'site-01.yml'), 'utf8');
for (const key of wanted) {
  const num = key.replace('site_', '');
  let yml = tpl
    .replace(/site_01/g, key)
    .replace(/site-01/g, `site-${num}`)
    .replace(/接口01/g, `接口${num}`)
    .replace(/单接口全量 site-01 接口01/g, `单接口全量 site-${num} 接口${num}`)
    .replace(/UPLOAD_TARGET: data/g, 'UPLOAD_TARGET: data');
  fs.writeFileSync(path.join(wfDir, `site-${num}.yml`), yml);
}

if (has('with-update')) {
  const up = path.join(root, '.github', 'workflows', 'update.yml');
  if (fs.existsSync(up)) fs.copyFileSync(up, path.join(wfDir, 'update.yml'));
}

// 4) .env.example / .gitignore
fs.writeFileSync(path.join(outDir, '.env.example'), `# 本仓库只用一个库：${name} → Turso 库「${target}」
TURSO_DB_URL=
TURSO_DB_AUTH_TOKEN=
LOG_TURSO_DB_URL=
LOG_TURSO_DB_AUTH_TOKEN=
UPLOAD_MODE=turso
UPLOAD_TARGET=data
LOG_TO_DB=true
`);
fs.writeFileSync(path.join(outDir, '.gitignore'), `node_modules/\n.env\nconfig.json\nout/\n`);

// 5) 仓库说明
const list = sources.map((s) => `| \`${s.key}\` | ${s.name} | \`${s.baseUrl}\` |`).join('\n');
fs.writeFileSync(path.join(outDir, `仓库说明-${name}.md`), `# ${name}

本仓库共 ${sources.length} 个接口，全部手动触发，无定时任务。

| 接口 | 名称 | 地址（占位需替换） |
| --- | --- | --- |
${list}

## 推送前要做的事

1. 把本目录推到 GitHub 新建仓库：
   \`\`\`bash
   cd ${path.basename(outDir)}
   git init && git add -A && git commit -m "init: ${name}"
   git remote add origin git@github.com:<你的账号>/${name}.git
   git push -u origin main
   \`\`\`
2. 仓库 Settings → Secrets and variables → Actions 配两个：
   \`TURSO_DB_URL\`、\`TURSO_DB_AUTH_TOKEN\`（指向库「${target}」）
3. 本地 \`.env\` 填同样两个值后建表：
   \`\`\`bash
   node scripts/init-db.mjs
   \`\`\`
4. 改 \`config.json\` 里各接口的 \`baseUrl\`（现在是 \`https://AAAAAA.COM\` 占位），
   到 Actions 里选对应工作流 → Run workflow。
`);
console.log(`[pack] 已生成仓库目录: ${outDir}`);
console.log(`[pack] 接口 ${sources.length} 个: ${wanted.join(', ')}`);
console.log(`[pack] 目标库: ${target}（仓库内统一用 TURSO_DB_URL/TURSO_DB_AUTH_TOKEN）`);
console.log(`[pack] 工作流 ${wanted.length} 个: ${wanted.map((k) => `site-${k.replace('site_', '')}.yml`).join(', ')}`);
