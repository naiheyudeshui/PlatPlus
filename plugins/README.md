# 插件目录与打包

每个插件放在自己的目录中，目录里有一个 `plugin.json`。新插件可用清单 ID 命名，例如 `plugins/example.notes/`。仓库自带的插件集中在 `plugins/official/`，例如任务列表位于 `plugins/official/tasks/`，清单 ID 为 `study.tasks`。选择插件时用清单 ID，打包和安装会保留其原目录名。[仓库规范](../REPO_SPEC.md)

```text
plugins/
├── README.md
├── official/
│   └── tasks/
│       └── plugin.json
└── example.notes/
    ├── plugin.json
    ├── web/main.mjs
    ├── backend/
    ├── locales/
    ├── assets/
    └── docs/README.md
```

每个插件都需要 `plugin.json`。声明了视图才需要 `web/main.mjs`。有业务函数时按清单约定提供 `backend/`，有翻译、图标和样式时分别放入 `locales/` 和 `assets/`。所有插件由宿主按 `platplus/2` 加载和校验。[开发指南](../docs/development.md) · [第二版清单](../spec/contracts/platplus-plugin-v2.schema.json)

应用图标的文件位置、尺寸和明暗主题配色写在平台手册。打开工作台的「帮助 → 插件开发」可阅读同一页。[插件图标与主题配色](../platform/system/help/docs/plugin-icons.md)

工作台手册正文放在插件自己的 `docs/help.md`。宿主从标题生成目录，用模块名或操作名找到对应段落。分章或多语言的手册用 `docs/manual.json` 登记页面。点击 Dock 的「帮助」可以浏览已安装插件的手册。[手册编写](../platform/system/help/docs/develop-plugins.md)

## 把自定义插件装进两个示例

实验室生成的 `demo.project` 解压后会得到 `demo-project` 目录。把它放到 `plugins/` 下，确认清单路径为 `plugins/demo-project/plugin.json`。打开目标应用的 `examples/repo-workbench/app.json` 或 `examples/learning-workbench/app.json`，保留原来的 `plugins`，在同一层增加 `"extraPlugins": ["demo-project"]`。重启后从「全部应用」打开。打包这个应用时会一并带上选中的插件源码。

填写目录名，可以使用小写字母、数字，段落之间可以用短横线或点。已有多个插件就把目录名依次写在数组中。自定义清单 ID 使用自己的前缀，避开宿主分配权限时使用的 `official.`、`study.`、`system.`。只加载可信插件，插件中的后端代码会在本机运行。

## 从仓库选插件

先按根 README 安装 Python 依赖，然后在仓库根目录运行以下命令。

```sh
python tooling/package_plugins.py list
python tooling/package_plugins.py package study.tasks study.calendar --output build/plugin-zips
python tooling/package_plugins.py install study.tasks study.calendar --output build/plugin-files
```

- `list` 显示合规插件的目录、ID 和格式版本，也会指出缺少清单、重名 ID、视图入口缺失等问题。工作区的插件依赖和连接仍由工作台校验。
- `package` 为每个选中的插件生成一份以 ID 命名的 ZIP。解压后得到一个完整的插件目录。
- `install` 从源目录复制选中的插件目录。若手上是 ZIP，先解压到源目录，再用 `--source 路径` 指向它。安装文件后，由目标应用的装配配置决定加载哪些目录，再由工作台处理该插件的数据绑定。

将 ID 换成 `--all` 可选择所有合规插件。`--output` 用于指定打包或安装位置。工具遇到同名目标会报错，已有文件和目录会保留。包里包含受支持的源码、文档、配置和资源文件。数据库、私人附件目录、隐藏文件和构建缓存留在本地。

```sh
python tooling/package_plugins.py --help
python tooling/package_plugins.py package --help
python tooling/package_plugins.py install --help
python tooling/package_plugins.py --source /path/to/unpacked-plugins list
```
