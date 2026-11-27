#!/usr/bin/env node
/**
 * 从「接口名@接口链接」清单批量生成 config.json 的 sources。
 *
 *   node scripts/gen-sources.mjs interfaces.txt           # 写回 config.json
 *   node scripts/gen-sources.mjs interfaces.txt --dry     # 只打印结果，不写文件
 *
 * 清单格式：一行一个，`名称@https://xxx/api.php/provide/vod`
 *   - 空行、以 # 开头的行忽略
 *   - baseUrl 自动去掉查询串（?ac=list 等）和结尾斜杠
 *   - key 按顺序生成 site_01、site_02 …，已存在的同名接口会沿用原 key（避免换 key 等于换源）
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function normalizeUrl(raw) {
  const url = String(raw || '').trim().split('?')[0].replace(/\/+$/, '');
  return url;
}

function parseList(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim().replace(/^\uFEFF/, '');
    if (!t || t.startsWith('#')) continue;
    const at = t.lastIndexOf('@');
    if (at <= 0) {
      console.warn(`[gen] 跳过无法解析的行: ${t}`);
      continue;
    }
    const name = t.slice(0, at).trim();
    const baseUrl = normalizeUrl(t.slice(at + 1));
    if (!name || !/^https?:\/\//.test(baseUrl)) {
      console.warn(`[gen] 跳过非法条目: ${t}`);
      continue;
    }
    out.push({ name, baseUrl });
  }
  return out;
}

const file = process.argv[2];
if (!file) {
  console.error('用法: node scripts/gen-sources.mjs <清单文件> [--dry]');
  process.exit(2);
}

const dry = process.argv.includes('--dry');
const list = parseList(fs.readFileSync(file, 'utf8'));
if (list.length === 0) {
  console.error('[gen] 清单里没有有效接口');
  process.exit(2);
}

const cfgPath = fs.existsSync(path.join(root, 'config.json'))
  ? path.join(root, 'config.json')
  : path.join(root, 'config.example.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

const oldByName = new Map((cfg.sources || []).map((s) => [s.name, s]));
const oldByUrl = new Map((cfg.sources || []).map((s) => [s.baseUrl, s]));

const sources = list.map((item, i) => {
  const prev = oldByName.get(item.name) || oldByUrl.get(item.baseUrl);
  return {
    key: prev?.key || `site_${String(i + 1).padStart(2, '0')}`,
    name: item.name,
    baseUrl: item.baseUrl,
  };
});

const dupKey = sources.length - new Set(sources.map((s) => s.key)).size;
if (dupKey > 0) console.warn(`[gen] 警告：出现 ${dupKey} 个重复 key，请检查清单里的重名接口`);

cfg.sources = sources;

if (dry) {
  console.log(JSON.stringify(cfg.sources, null, 2));
  console.log(`[gen] 共 ${sources.length} 个接口（未写入）`);
} else {
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  console.log(`[gen] 已写入 ${path.basename(cfgPath)}，共 ${sources.length} 个接口`);
  for (const s of sources) console.log(`  ${s.key}  ${s.name}  ${s.baseUrl}`);
}
