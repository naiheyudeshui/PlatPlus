# 仓库管理平台

在 PlatPlus 根目录运行。脚本首次准备 Python 依赖。打开终端输出的地址，默认使用端口 18843。按 Ctrl+C 停止。

```sh
bash examples/repo-workbench/start.sh
```

```powershell
.\examples\repo-workbench\start.cmd
```

默认数据在 `data/repo-workbench/`。兼容旧安装的 `build/repo-workbench-data/`。启动时沿用已有工作区。新建独立工作区时加 `--data-dir <路径>`，需要空库时加 `--empty`。进入工作台后，从「帮助」打开应用和插件说明。[需求迁移与 Agent 命令](../../docs/requirements-migration.md)

生成 ZIP 时在相同命令后加 `--package`。默认输出到 `build/`，解压后用同一组命令启动。发布包带公开样例种子。
