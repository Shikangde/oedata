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

## 分类：全库统一分类 ID（v1.2.0 新增）

所有库、所有接口共用一份固定分类字典 `scripts/lib/category.mjs`，`id` 写死不可改：

| id | 分类 | id | 分类 | id | 分类 |
|---|---|---|---|---|---|
| 1 | 动作片 | 13 | 纪录片 | 25 | 港台剧 |
| 2 | 喜剧片 | 14 | 武侠片 | 26 | 日韩剧 |
| 3 | 爱情片 | 15 | 古装片 | 27 | 欧美剧 |
| 4 | 科幻片 | 16 | 惊悚片 | 28 | 海外剧 |
| 5 | 恐怖片 | 17 | 灾难片 | 29 | 短剧 |
| 6 | 剧情片 | 18 | 音乐片 | 30 | 动漫 |
| 7 | 战争片 | 19 | 运动片 | 31 | 综艺 |
| 8 | 悬疑片 | 20 | 家庭片 | 32 | 电影 |
| 9 | 犯罪片 | 21 | 历史片 | 33 | 电视剧 |
| 10 | 冒险片 | 22 | 儿童片 | 34 | 其他 |
| 11 | 奇幻片 | 23 | 同性片 | 99 | 未分类 |
| 12 | 动画片 | 24 | 国产剧 | | |

- 建表时自动写入 `vod_categories`（37 条，幂等 upsert），不用手工维护。
- 已追加：**35 伦理片**（伦理、日韩伦理、欧美伦理、港台三级、成人片等 7 种写法都归到这里）、**36 写真**（写真/热舞类）。分类 id 只能往后追加，1–34 已上线不再改动。
- 是否入库这类影片由 `config.json` 的 `fetch.filterAdult` 控制：默认 `false`（入库并归到 35/36）；设成 `true` 时，命中成人关键词的记录会在采集阶段直接丢弃，35/36 就会一直是空的。
- `vod_items` 增加 `category_id`、`category_name` 两列，值由 `resolveCategory(type_name)` 归一：去空白、去括号、去「电影/片/剧/电视剧/连续剧」尾缀，再按别名表长词优先匹配。
- `vod_item_sources` 保留源站原始的 `type_id` / `type_name`，方便溯源对不上号时回查。
- 复合写法自动拆段：`电视剧/国产剧` → 24 国产剧，`电影,动作片` → 1 动作片，`综艺/真人秀` → 31 综艺；`电影`/`电视剧` 这类大类会让位给同一串里更具体的分类。
- 前端/API 直接按 `WHERE category_id = 1` 查，换库不用改任何逻辑。

体检哪些接口提供哪些分类（不写库，随便跑）：

```bash
node scripts/probe-categories.mjs                 # 全部接口
node scripts/probe-categories.mjs site_01 site_02 # 指定接口
```

结果落在 `out/categories-probe.json` 和 `out/categories-probe.md`：每个接口的分类条目数、每条源站叫法归到了哪个固定 id、哪些固定分类当前没有任何接口提供。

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
