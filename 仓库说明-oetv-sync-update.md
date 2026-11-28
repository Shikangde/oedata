# oetv-sync-update（多接口更新）

只负责 **定时增量**：每 6 小时遍历 config 里的全部接口，各抓最新若干页，补新片、刷新剧集进度。

- 工作流：`.github/workflows/update.yml`（cron `0 */6 * * *`，UTC，即北京时间 08/14/20/次日02 点）
- 接口清单：`config.json` 的 `sources`（共 50 个）
- 写入库：`UPLOAD_TARGET`（默认 t1；每 5 个接口共用一个库，改名或改库分配直接改 config.json 的 target 字段）

## 推送

```bash
cd oetv-sync-update
git init -b main && git add -A && git commit -m "init: oetv-sync-update"
gh repo create <你的账号>/oetv-sync-update --private --source=. --remote=origin --push
```

## Secrets

必填 `TURSO_DB_URL`、`TURSO_DB_AUTH_TOKEN`；分库时再加 `TURSO2_DB_URL`、`TURSO2_DB_AUTH_TOKEN`；
独立日志库加 `LOG_TURSO_DB_URL`、`LOG_TURSO_DB_AUTH_TOKEN`。

## 本仓不含

单接口全量工作流（site-01…50）在另一个仓库 **oetv-sync-full**，不要在这里加定时。
