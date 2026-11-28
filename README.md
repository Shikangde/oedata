> **1.5.0 修复**：全量采集跑完大量页（约 13 万条以上）时 `allRecords.push(...r.records)` 会因展开参数过多触发 `RangeError: Maximum call stack size exceeded`，已改为逐条 push。数据不会丢——崩溃发生在采集完成、汇总产物阶段，各窗口已提前入库。

# oetv-sync-multi · 多接口增量更新（v1.2.4）

遍历 **25 个 MacCMS 采集站接口**（`config.json` 里的 `sources`，可增删），每次只抓各自最新若干页，补新片、刷新已有片的剧集进度。

- **影片数据** → Turso 影片库（`vod_items` / `vod_item_sources`）
- **运行日志 + 每源结果** → Turso 日志库 skdlog（`sync_runs` / `sync_results`）

两个库分开：日志随便写、随便清，不影响影片数据；多个采集仓库都能往同一张日志表写。

---

## 1. 目录结构

```
oetv-sync-multi/
├── .github/workflows/update.yml   # 定时任务：每 6 小时 + 手动触发
├── config.example.json            # 4 个采集源、并发、过滤、上传通道
├── .env.example                   # 环境变量模板（对应 GitHub Secrets）
├── db/schema-data.sql             # 影片库建表（vod_items / vod_item_sources）
├── db/schema-log.sql              # 日志库建表（sync_runs / sync_results / full_progress）
├── scripts/
│   ├── fetch.mjs                  # 采集主脚本
│   ├── init-db.mjs                # 一键建两个库的表
│   ├── logs.mjs                   # 查看运行日志与每源结果
│   └── lib/
│       ├── parse.mjs              # 字段映射 / 剧集解析 / 片名规范化
│       ├── turso.mjs              # Turso HTTP 写入（upsert 归并）
│       ├── runlog.mjs             # 写 sync_runs / sync_results
│       └── d1-rest.mjs            # D1 REST 备用通道
└── out/                           # 运行产物（不入库）
```

## 2. 一次性准备

### 2.1 建表

两种库都准备好 URL + token 后：

```bash
cp .env.example .env
# 编辑 .env，填入 TURSO_DB_URL / TURSO_DB_AUTH_TOKEN / LOG_TURSO_DB_URL / LOG_TURSO_DB_AUTH_TOKEN
node scripts/init-db.mjs
```

看到下面两行就成功了：

```
[init] 影片库 分类字典已写入 35 条
[init] 影片库 校验通过：vod_items / vod_item_sources / vod_categories
[init] 日志库 校验通过：sync_runs / sync_results / full_progress
```

也可以只建一边：`node scripts/init-db.mjs --data` / `--log`。

### 2.2 配置采集源

编辑 `config.example.json` 的 `sources` 数组（或复制成 `config.json` 再改）：

```json
"sources": [
  { "key": "site_26", "name": "线路 1", "baseUrl": "https://hhzyapi.com/api.php/provide/vod" },
  { "key": "site_27", "name": "线路 2", "baseUrl": "https://api.wujinapi.com/api.php/provide/vod" },
  { "key": "site_28", "name": "线路 3", "baseUrl": "https://api.apibdzy.com/api.php/provide/vod" },
  { "key": "site_29", "name": "线路 4", "baseUrl": "https://360zy.com/api.php/provide/vod" }
]
```

`key` 一旦定下来不要改——它决定入库后的 `source_key`，改了等于换了一个新源。

**当前版本已内置 25 个接口（`site_01`~`site_25`，`name` 即接口名）**，`config.json` 直接可用。
要增删接口，按 `接口名@接口链接` 一行一个，用脚本批量生成：

```bash
# 把 "名称@https://xxx/api.php/provide/vod" 一行一条的文件传进去
node scripts/gen-sources.mjs interfaces.txt      # 生成并写回 config.json
```

`baseUrl` 只写接口基址，不要带 `?ac=videolist` / `?ac=list` 这类查询串和结尾斜杠，脚本会自己拼分页参数。
以 `.php` / `.html` / `.json` 结尾的静态接口地址（例如 `https://x.com/cjapi/mc10/vod/json.html`）会自动用 `?ac=...` 直接接查询串，不会多补一个斜杠。

> 完整的部署/定时任务/查日志步骤见 **部署与定时任务.md**，这里只列要点。

## 3. 部署到 GitHub（新建一个仓库）

```bash
git init
git add .
git commit -m "oetv-sync-multi v1.0.0"
git remote add origin https://github.com/<你的账号>/oetv-sync-multi.git
git push -u origin main
```

> `.env` 已在 `.gitignore` 里，不会被提交。**不要把 token 提交上去。**

### 3.1 配置 Secrets

仓库 → **Settings → Secrets and variables → Actions → New repository secret**，逐个添加：

| Secret | 必填 | 说明 |
|---|---|---|
| `TURSO_DB_URL` | 是 | 影片库地址，`https://<库名>-<组织>.turso.io` |
| `TURSO_DB_AUTH_TOKEN` | 是 | 影片库 token |
| `LOG_TURSO_DB_URL` | 是 | 日志库（skdlog）地址 |
| `LOG_TURSO_DB_AUTH_TOKEN` | 是 | 日志库 token |
| `UPLOAD_MODE` | 否 | 默认 `turso` |
| `LATEST_PAGES` | 否 | 默认 5 |
| `D1_ACCOUNT_ID` / `D1_DATABASE_ID` / `D1_API_TOKEN` | 否 | 只在走 d1-rest 通道时用 |
| `IMPORT_ENDPOINT` / `IMPORT_TOKEN` | 否 | 只在走 worker 通道时用 |

## 4. 怎么用

### 自动跑

`update.yml` 里的 cron：`0 */6 * * *`（**UTC**）→ 北京时间 **08:00 / 14:00 / 20:00 / 次日 02:00**。

改频率就改这一行（记得是 UTC，比北京晚 8 小时）：

```yaml
- cron: '0 */3 * * *'   # 每 3 小时
- cron: '0 1,13 * * *'  # 每天北京 09:00、21:00
```

### 手动跑一次

仓库 → **Actions** → 左侧 `vod-multi-update` → 右侧 **Run workflow**：

- `latestPages`：每个接口抓最新几页（默认 5）
- `uploadMode`：`turso`（默认）/ `d1-rest` / `worker` / `none`

命令行也行：

```bash
gh workflow run update.yml -f latestPages=3 -f uploadMode=turso
gh run watch
```

### 看结果

```bash
node scripts/logs.mjs                    # 最近 20 次运行
node scripts/logs.mjs --limit 50
node scripts/logs.mjs --job multi-update # 只看本任务
node scripts/logs.mjs --run <run_id>     # 看某一次的每源明细（含首末片名、页范围）
```

运行列表里最重要的是 `status`：

- `ok`：全部源正常
- `partial`：有源/页失败，但整体跑完（**这是常态**，某个源临时 403/503 不影响整轮）
- `failed`：所有源都没抓到东西

只有「上传失败」或「全源零记录」才会让任务标红退出；单源失败只记日志。

## 5. 本地调试

```bash
# 只抓 1 页、不写影片库，验证配置和入库
PAGE_LIMIT=1 MODE=incremental UPLOAD_MODE=none node scripts/fetch.mjs

# 正常增量
MODE=incremental LATEST_PAGES=5 node scripts/fetch.mjs

# 解析库自测
node scripts/lib/parse.test.mjs
```

## 分类：两层结构 大分类 → 小分类（v1.2.6 起）

所有库、所有接口共用一份两层字典 `scripts/lib/category.mjs`，`id` 写死不可改：

| 大分类 | 小分类（id = 大类 ×100 + 序号） |
| --- | --- |
| 1 电影 | 101 动作片 · 102 喜剧片 · 103 爱情片 · 104 科幻片 · 105 恐怖片 · 106 剧情片 · 107 战争片 · 108 悬疑片 · 109 犯罪片 · 110 冒险片 · 111 奇幻片 · 112 动画电影 · 113 惊悚片 · 114 灾难片 · 115 家庭片 · 116 历史片 · 117 儿童片 · 118 武侠片 · 119 古装片 · 120 同性片 · 121 西部片 |
| 2 电视剧 | 201 国产剧 · 202 港台剧 · 203 日韩剧 · 204 欧美剧 · 205 海外剧 |
| 3 短剧 | 301 女频恋爱 · 302 言情总裁 · 303 重生民国 · 304 年代穿越 · 305 现代都市 · 306 反转爽剧 · 307 古装仙侠 · 308 脑洞悬疑 · 309 战神 · 310 豪门 · 311 宫斗 · 312 权谋 · 313 女性成长 · 314 刑侦 · 315 商战 · 316 求生 · 317 玄幻 · 318 赘婿 · 319 擦边短剧 |
| 4 动漫 | 401 国产动漫 · 402 日韩动漫 · 403 欧美动漫 · 404 港台动漫 · 405 海外动漫 · 406 AI漫剧 · 407 动态漫 · 408 有声动漫 · 409 动漫电影 · 410 里番 |
| 5 综艺 | 501 大陆综艺 · 502 日韩综艺 · 503 港台综艺 · 504 欧美综艺 · 505 海外综艺 · 506 真人秀 |
| 6 纪录片 | 601 纪录片 |
| 7 体育 | 701 篮球 · 702 足球 · 703 台球斯诺克 · 704 其他赛事 |
| 8 伦理 | 801 港台三级 · 802 韩国伦理 · 803 日本伦理 · 804 西方伦理 · 805 伦理片 |
| 9 写真 | 901 写真 · 902 热舞 |
| 10 音乐 | 1001 演唱会 · 1002 音乐片 |

**没有「其他」「未分类」**：预告片、影视解说、资讯、短片这类栏目不进任何分类，影片的 `category_id` / `big_id` 留空，前端不展示。

- 建表时自动写入 `vod_categories`（85 条 = 10 大 + 75 小，幂等 upsert），字段 `id / parent_id / name / slug / sort_order`，`parent_id = 0` 就是大分类。
- `vod_items` 存三层信息：`big_id`（大分类）+ `category_id`（小分类 id，0 表示源站只给到大类）+ `category_name`。
- 归一由 `resolveCategory(type_name)` 完成：去空白/括号/尾缀，再按别名表长词优先匹配；复合写法 `电视剧/国产剧`、`电影,动作片` 拆段后取更具体的那个。
- 源站只给大类词（电影 / 动漫 / 电视剧 / 综艺…）时，`sub_id = 0`，影片归到大分类本身。
- 前端按大类查：`WHERE big_id = 4`（动漫）；按小类查：`WHERE category_id = 401`（国产动漫）。

体检哪些接口提供哪些分类（不写库，随便跑）：

```bash
node scripts/probe-categories.mjs                 # 全部接口
node scripts/probe-categories.mjs site_01 site_02 # 指定接口
```

### 源站分类字典表 `source_categories`（v1.2.5 新增，v1.2.6 改为两层）

上面是「我们自己的分类」，`source_categories` 存「每个源站自己怎么叫」，全量抓下来长期留在库里，两个用途：

1. 某些站（`api_mac10` 系）的 `videolist` 只给 `type_id` 不给 `type_name`，采集时用这张表把 id 反查成名字；
2. 前端想按源站原生栏目筛选（比如某站的「AI漫剧」），直接查这张表。

```bash
node scripts/sync-source-categories.mjs                 # 全部接口，幂等 upsert
node scripts/sync-source-categories.mjs site_01 site_02 # 只跑指定接口
node scripts/sync-source-categories.mjs --dry           # 只打印不写库
node scripts/export-categories.mjs                      # 导出 out/source_categories.csv + out/分类对照表.md（大→小→各站栏目全列出）
```

- 表结构：主键 `source_key + type_id`，字段 `source_name / type_name / big_id / big_name / sub_id / sub_name / category_id / category_name / excluded / sort_order / updated_at`。
- `excluded = 1` 表示该栏目明确不归分类（预告/资讯/其他），只为反查名字保留。
- 取数优先级：`ac=list` 的 `class[]`（最全）→ `ac=list` 的 `list[]` → `videolist` 首页去重 → 已采集数据回填。
- 请求带 3 次退避重试；某个源站整体 503 时只跳过它，其余照常入库。
- 定时任务里单独一步「同步源站分类字典」，`continue-on-error: true`，失败不影响主采集。
- 当前实测（2026-11-28 清库重建后）：859 条 / 18 个接口，其中归入分类 814 条、不归分类 45 条；豆瓣（site_11）、360、魔都、如意、iKun、快车、樱花 7 个源站当前 503 未连通。

## 单接口全量工作流（v1.2.7 新增）

`.github/workflows/site-01.yml` … `site-30.yml` 共 30 个工作流，**一个工作流只采一个接口，全部仅手动触发（workflow_dispatch），不含任何定时 schedule**，用于按需对单个源做全量补采。

- 每个 yml 的 `SITE_KEYS: site_XX` 决定采集哪个接口；改这一行即可换源，也支持逗号分隔多个。
- 接口地址统一在 `config.example.json` 的 `sources` 里管理：当前 30 条全部是 `https://AAAAAA.COM` 占位，替换成真实地址后即可在 Actions 页手动运行。
- 运行参数：`pageLimit`（0=全量，1-3=试跑）、`uploadMode`（turso/none）。
- `fetch.mjs` 支持 `SITE_KEYS=site_01 node scripts/fetch.mjs` 或 `node scripts/fetch.mjs site_01` 只跑指定源；占位地址会打印 `[skip]` 并正常结束，不发无效请求。
- **每个工作流存哪个库**：yml 的 `env` 段有一行 `UPLOAD_TARGET: data`，可改成 `data2` / `data3` / `none`；也可以在该接口的 `sources[].target` 里指定。
- 库清单在 `config.example.json` 的 `targets`（`data`→`TURSO_DB_URL`、`data2`→`TURSO2_DB_URL`、`data3`→`TURSO3_DB_URL`）。新库要先建表：`node scripts/init-db.mjs --target data2` 或 `--all-targets`。
- 完整对照表与新增第 31 个接口的步骤见仓库根目录 **`单接口工作流管理.md`**。
- 原 `update.yml`（6 小时多接口增量定时）保持不变；这 30 个工作流不设定时。

## 上传目标：数据写进哪个库（v1.1.0 新增）

`config.targets` 定义候选数据库，`UPLOAD_TARGET` 决定本次写哪一个（可多写）：

```json
"targets": {
  "data":  { "kind": "data", "envUrl": "TURSO_DB_URL",     "envToken": "TURSO_DB_AUTH_TOKEN" },
  "data2": { "kind": "data", "envUrl": "TURSO2_DB_URL",    "envToken": "TURSO2_DB_AUTH_TOKEN" }
}
```

> 运行日志不走 `targets`，它由 `LOG_TURSO_DB_URL` / `LOG_TURSO_DB_AUTH_TOKEN` 单独决定。
> 这两个变量留空时自动回落到主库（`TURSO_DB_URL`），也就是数据、日志同库。

| `UPLOAD_TARGET` | 效果 |
|---|---|
| `data`（默认） | 只写主影片库 |
| `data,data2` | 同时双写两个影片库（迁移/备份用） |
| `all` | 写所有能拿到凭证的目标 |
| `none` | 不写库，只出产物 |

新增一个库只要三步：建库 → 在 `targets` 加一项（指定它的两个环境变量名）→ 在 Secrets 里补这两个变量。不用改代码。

> 日志若与数据同库，建表脚本会把 `vod_*` 与 `sync_*` 两套表都建在同一个库里，互不冲突。


## 6. 常见问题

**Q：某次运行 `partial`，site_28 一直 403？**
源站开了 Cloudflare 挑战，对 GitHub Actions 的出口 IP 拒了。脚本会跳过它继续跑别的源，不影响任务成功。长期无解就去 `config` 里摘掉这个源。

**Q：运行没写日志？**
先确认 Secrets 里有 `LOG_TURSO_DB_URL` / `LOG_TURSO_DB_AUTH_TOKEN`，并且已经跑过 `node scripts/init-db.mjs --log` 建表。日志写入失败不会让采集失败，只在日志里打一行警告。

**Q：cron 不准时？**
GitHub 的 schedule 在整点高峰会排队，延迟几分钟到十几分钟正常。另外仓库 **60 天无提交** 会自动停用 schedule，提交一次或在 Actions 页点 `Enable workflow` 即可恢复。

**Q：想让两个任务并行跑？**
本任务和 `oetv-sync-single` 是两个独立仓库，天然并行，互不影响。同类任务内部加了 `concurrency` 锁，不会叠跑。

### 多仓库 / 多数据库
- 数据要写到多个库：工作流 env 的 `UPLOAD_TARGET` 写 `data2`，或 `data,data2` 双写，或 `all`、`none`。
- 要把接口拆到多个 GitHub 仓库：`node scripts/make-repo-pack.mjs --name oetv-sync-a --range 1-10 --target data --out ../oetv-sync-a`，生成的目录是可直接推送的完整仓库（每仓只需 `TURSO_DB_URL`/`TURSO_DB_AUTH_TOKEN` 两个 secret）。
- 完整步骤见 **`多仓库与多数据库操作.md`**。

### 库与日志的分配规则（当前口径）
- 接口 **1–25** → 数据库 `data`，接口 **26–50** → 数据库 `data2`（写在各 `site-XX.yml` 的 `UPLOAD_TARGET`）。
- 日志两处都写：**本次使用的影片库一份**（就地排查）+ **独立日志库 `log` 一份**（`LOG_TURSO_DB_URL`，全局历史）；两个地址相同则自动去重只写一次。
- `kind: data` 的库 `init-db` 会同时建影片表与日志表；`kind: log` 只建日志表。
- 当前共 50 个工作流；以后加接口照 `site-50.yml` 复制、改 `SITE_KEYS` 与 `UPLOAD_TARGET` 即可。

### 两个仓库怎么分（更新仓 / 全量仓）
母版仓库同时含定时增量与 50 个单接口全量，正式部署建议拆成两个独立仓库：

- **oetv-sync-update**：只有 `update.yml`（6 小时定时增量，遍历全部接口），config 用真实地址；
- **oetv-sync-full**：只有 `site-01.yml…site-50.yml`（手动单接口全量，1–25→data，26–50→data2）。

一键生成两个目录：
```bash
node scripts/make-two-repos.mjs                 # 输出到 ../oetv-sync-update 与 ../oetv-sync-full
node scripts/make-two-repos.mjs --out-root ../repos
```
两个目录都是可直接 `git init` 推送的完整仓库，各自带 `仓库说明-*.md`。
