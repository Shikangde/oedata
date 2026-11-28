/**
 * 把母版仓库拆成两个独立项目（两个 GitHub 仓库）：
 *
 *   1) oetv-sync-update —— 多接口更新：只有 update.yml（6 小时定时增量，遍历全部接口）
 *   2) oetv-sync-full   —— 多接口全量：只有 site-01.yml … site-50.yml（手动、单接口全量）
 *
 * 两个仓库各自独立：自己的 config.json、自己的 secrets、自己的产物。
 *
 * 用法：
 *   node scripts/make-two-repos.mjs                      # 输出到 ../oetv-sync-update 与 ../oetv-sync-full
 *   node scripts/make-two-repos.mjs --out-root ../repos  # 指定输出根目录
 *   node scripts/make-two-repos.mjs --update-name a-update --full-name a-full
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, def = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const outRoot = path.resolve(arg('out-root', path.join(root, '..')));
const updateName = arg('update-name', 'oetv-sync-update');
const fullName = arg('full-name', 'oetv-sync-full');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const wfRoot = path.join(root, '.github', 'workflows');
const dbWf = fs.readdirSync(wfRoot).filter((f) => /^db-.*\.yml$/i.test(f)).sort();
const privPath = path.join(root, 'config.json');
const exPath = path.join(root, 'config.example.json');
const priv = fs.existsSync(privPath) ? readJson(privPath) : null;
const example = readJson(exPath);

/** 复制公共骨架：scripts / db / package.json / README / .env.example / .gitignore */
function scaffold(dir, { ignoreConfig }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const item of ['scripts', 'db']) {
    fs.cpSync(path.join(root, item), path.join(dir, item), { recursive: true });
  }
  for (const f of ['package.json', 'README.md']) {
    fs.copyFileSync(path.join(root, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, '.gitignore'),
    ['node_modules/', 'out/', '.env', '*.log', ...(ignoreConfig ? ['config.json'] : [])].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, '.env.example'), `TURSO_DB_URL=
TURSO_DB_AUTH_TOKEN=
TURSO2_DB_URL=
TURSO2_DB_AUTH_TOKEN=
LOG_TURSO_DB_URL=
LOG_TURSO_DB_AUTH_TOKEN=
UPLOAD_MODE=turso
LOG_TO_DB=true
`);
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
}

// ---------- 1) 更新仓 ----------
const updateDir = path.join(outRoot, updateName);
scaffold(updateDir, { ignoreConfig: false });
// 更新仓：用本地真实接口配置（没有就退回示例），再用示例补齐缺失的 26-50 占位接口
const updateCfg = priv ? JSON.parse(JSON.stringify(priv)) : JSON.parse(JSON.stringify(example));
// 默认更新仓只用真实接口（25 个）；要连带占位接口一起铺，加 --with-placeholders
if (priv && process.argv.includes('--with-placeholders')) {
  const have = new Set((updateCfg.sources || []).map((s) => s.key));
  const extra = (example.sources || []).filter((s) => !have.has(s.key));
  if (extra.length) {
    updateCfg.sources = [...(updateCfg.sources || []), ...extra];
    console.log(`[split] 更新仓补齐 ${extra.length} 个占位接口（${extra[0]?.key}…${extra[extra.length - 1]?.key}）`);
  }
  updateCfg.targets = { ...(example.targets || {}), ...(updateCfg.targets || {}) };
  updateCfg.upload = { ...(example.upload || {}), ...(updateCfg.upload || {}) };
}
fs.writeFileSync(path.join(updateDir, 'config.json'), `${JSON.stringify(updateCfg, null, 2)}\n`);
fs.copyFileSync(path.join(root, '.github', 'workflows', 'update.yml'),
  path.join(updateDir, '.github', 'workflows', 'update.yml'));
for (const f of dbWf) fs.copyFileSync(path.join(wfRoot, f), path.join(updateDir, '.github', 'workflows', f));
fs.writeFileSync(path.join(updateDir, `仓库说明-${updateName}.md`), `# ${updateName}（多接口更新）

只负责 **定时增量**：每 6 小时遍历 config 里的全部接口，各抓最新若干页，补新片、刷新剧集进度。

- 工作流：\`.github/workflows/update.yml\`（cron \`0 */6 * * *\`，UTC，即北京时间 08/14/20/次日02 点）
- 接口清单：\`config.json\` 的 \`sources\`（共 ${(updateCfg.sources || []).length} 个）
- 写入库：\`UPLOAD_TARGET\`（默认 data，可用 Secret 覆盖成 data2 或 data,data2）

## 推送

\`\`\`bash
cd ${updateName}
git init -b main && git add -A && git commit -m "init: ${updateName}"
gh repo create <你的账号>/${updateName} --private --source=. --remote=origin --push
\`\`\`

## Secrets

必填 \`TURSO_DB_URL\`、\`TURSO_DB_AUTH_TOKEN\`；分库时再加 \`TURSO2_DB_URL\`、\`TURSO2_DB_AUTH_TOKEN\`；
独立日志库加 \`LOG_TURSO_DB_URL\`、\`LOG_TURSO_DB_AUTH_TOKEN\`。

## 本仓不含

单接口全量工作流（site-01…50）在另一个仓库 **${fullName}**，不要在这里加定时。
`);

// ---------- 2) 全量仓 ----------
const fullDir = path.join(outRoot, fullName);
scaffold(fullDir, { ignoreConfig: false });
// 全量仓：50 个占位接口（用户改 baseUrl 用），库按 1-25→data、26-50→data2
const fullSources = (() => {
  const merged = (priv?.sources || []).map((s) => ({ ...s }));
  const have = new Set(merged.map((s) => s.key));
  const extra = (example.sources || []).filter((s) => !have.has(s.key));
  if (extra.length) console.log(`[split] 全量仓用私人地址 ${merged.length} 个 + 占位 ${extra.length} 个`);
  return [...merged, ...extra].map((s, i) => ({ ...s, target: i < 25 ? 'data' : 'data2' }));
})();
const fullCfg = {
  ...example,
  targets: { ...(example.targets || {}), ...(priv?.targets || {}) },
  sources: fullSources,
  upload: { ...(example.upload || {}), target: 'data' },
};
fs.writeFileSync(path.join(fullDir, 'config.json'), `${JSON.stringify(fullCfg, null, 2)}\n`);
const siteFiles = fs.readdirSync(wfRoot).filter((f) => /^site-\d+\.yml$/i.test(f)).sort();
for (const f of siteFiles) fs.copyFileSync(path.join(wfRoot, f), path.join(fullDir, '.github', 'workflows', f));
for (const f of dbWf) fs.copyFileSync(path.join(wfRoot, f), path.join(fullDir, '.github', 'workflows', f));
fs.copyFileSync(path.join(root, '单接口工作流管理.md'), path.join(fullDir, '单接口工作流管理.md'));
fs.writeFileSync(path.join(fullDir, `仓库说明-${fullName}.md`), `# ${fullName}（多接口全量）

只负责 **手动单接口全量**：${siteFiles.length} 个工作流，一接口一个，全部 workflow_dispatch，无任何定时。

- 数据分配：接口 1–25 → 库 \`data\`；接口 26–50 → 库 \`data2\`（写在各 yml 的 \`UPLOAD_TARGET\`）
- 接口地址：\`config.json\` 的 \`sources\`（当前全是 \`https://AAAAAA.COM\` 占位，改 \`baseUrl\`）
- 日志：每个影片库一份 + 独立日志库 \`log\` 一份

## 推送

\`\`\`bash
cd ${fullName}
git init -b main && git add -A && git commit -m "init: ${fullName}"
gh repo create <你的账号>/${fullName} --private --source=. --remote=origin --push
\`\`\`

## Secrets

\`TURSO_DB_URL\`、\`TURSO_DB_AUTH_TOKEN\`（库1）、\`TURSO2_DB_URL\`、\`TURSO2_DB_AUTH_TOKEN\`（库2）、
\`LOG_TURSO_DB_URL\`、\`LOG_TURSO_DB_AUTH_TOKEN\`（日志库，可与库1 同址）。

## 本仓不含

定时增量工作流（update.yml）在另一个仓库 **${updateName}**。
`);

console.log(`[split] 更新仓: ${updateDir}`);
console.log(`[split]   工作流: update.yml（定时 6h），接口 ${(updateCfg.sources || []).length} 个，config.json 含真实地址`);
console.log(`[split] 全量仓: ${fullDir}`);
console.log(`[split]   工作流: ${siteFiles.length} 个（site-01…site-${String(siteFiles.length).padStart(2, '0')}），无定时，接口占位`);
