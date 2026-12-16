# 需求数据迁移

用户和 Agent 共用[需求插件手册](../plugins/official/requirements/docs/use.md)。在工作台打开「帮助」中的「在仓库管理平台讨论需求」，也会读到这份手册。

## 导入旧需求树

先运行 `python tooling/requirements_snapshot.py --server http://服务地址:18033`。默认写到 `data/requirements-archive/latest/`。本机启动仓库管理平台，用以下命令预览。核对计数后，在同一条命令后加 `--apply`。

```sh
python tooling/requirements_workspace.py import data/requirements-archive/latest/snapshot.json --tree platplus-official
python tooling/requirements_workspace.py export data/requirements-export.md --tree platplus-official
```

`import` 可读快照 JSON、单树 SQL 或可读回的 Markdown。发生同编号冲突时，可使用「仓库导入导出」对仓库数据包逐条选择。归档链路可通过 `tooling/requirements_sync.py --help` 比较两份工作副本，并将无冲突的合并预览存为新文件。
