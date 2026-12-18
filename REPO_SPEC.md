# PlatPlus 仓库规范

本页对应 `REQ-REPO-001`，记录本地起草的目录职责和依赖规则。开发者按下表找到文件归属。

首版按 `Q-REPO-001` 用本页说明仓库规则，由校验代码和测试执行具体判断。多个工具实际需要复用同一组规则时，再确定适合提取成清单的字段。

## 找到代码归属

| 目录 | 职责 |
| --- | --- |
| `platform/` | 宿主的前后端、内置服务和数据库结构 |
| `plugins/official/` | 按功能划分的插件及各自的帮助 |
| `apps/workbench/` | 工作台页面和默认装配 |
| `examples/` | 可安装的仓库管理平台和学习平台 |
| `spec/contracts/` | 可机器校验的格式规则 |
| `tooling/`、`tests/` | 构建、校验、验收脚本及测试夹具 |
| `third_party/` | 外部资源的来源和许可 |
| `docs/` | 当前说明、决策及历史归档 |

`spec/contracts/` 提供平台格式的机器定义。使用方式放到插件帮助，设计原因放到对应决策记录。源码引用外部代码或资源时，来源和文件校验由 `third_party/source-lock.json` 管理。[开发指南](docs/development.md)

插件各自保有一个目录和一份 `plugin.json`。插件目录入口说明如何找出合规的插件、按 ID 批量打包，以及把选中的目录安装到指定位置。[插件目录与命令](plugins/README.md)

## 按声明连接平台和插件

应用装配插件，平台通过清单和宿主接口加载插件。插件之间通过抽象表绑定、声明的函数和交互登记交换数据。`platplus/2` 插件的业务写入从宿主声明的函数进入，插件再通过 `Context` 访问声明的表。[第二版插件模型](docs/decisions/0016-plugin-model-v2.md)

## 共用界面与后端代码

开发插件前查[组件复用清单](docs/component-inventory.md)。公共控件、样式、交互与可试用的例子放在 `platform/web/components/`。每个公开组件在同一目录提供清单、说明和可运行示例。现有入口由清单指向真实路径。使用者从平台引入，业务规则和授权继续由插件声明。公共后端算法放在 `platform/backend/`，调用方只传入获准读取的数据或受约束的操作。[组件使用手册](platform/system/help/docs/components.md)

## 保存能够审阅和重建的内容

Git 保存源码、文档、测试和公开样例种子。真实需求及讨论使用本地工作区 SQLite。需求备份、快照和 SQL 草稿保存在本地 `data/`。ZIP 使用公开样例，新工作区在首次启动时导入。[需求迁移](docs/requirements-migration.md)

给用户的需求问题要能单独读懂。每个 `Q-*` 节点要写清当前操作、触发问题的例子，以及每个选项对用户和已有数据的影响。[问题节点写法](docs/requirements-spec.md#问题节点怎么写)

## 减少需求讨论的等待

需求讨论属于仓库治理，工具由 `REQ-SPEC-009` 跟踪。用户在问题里写一次回复。Agent 按编号读最新一轮，已有确定结论且归入现有需求时，用一条命令提交到同一工作区。工具保留原话、结论和需求编号，并在保存时检查版本。根 README 和工作台的帮助都指向需求插件的同一份正文。[需求插件手册](plugins/official/requirements/docs/use.md)

用同一场景比较命令数、服务器请求数和实际耗时。比如将一个明确答复归入已有需求，应只保存两处，一处是需求里的结论，一处是原问题里的答复和回收状态。回归测试核对两次保存之间的版本传递和中途冲突时的提示。[要求与验收](docs/requirements-rollout.md) · [回归测试](tests/test_requirements_cli.py)

## 应用装配与发布

`REQ-APP-001` 属于仓库治理。应用入口和默认配置放在应用或示例目录。启动和打包共用应用配置，读取同一组插件、连接和页面模板。ZIP 包含运行所需文件、公开种子和文件校验值。

每个可安装示例在 `examples/` 有独立入口，根 README 给出启动命令。应用和插件的帮助在工作台内打开。运行库和文件默认放在 `data/`，ZIP 默认放在 `build/`。[两个示例](docs/requirements-rollout.md#两个可安装示例)

交付时把 ZIP 解压到另一个目录，从解压后的文件启动。测试要确认示例能打开、数据来自仓库种子、包内文件与校验值一致。仓库里的开发者入口、启动命令和验收用例可直接追到对应需求。[示例说明](examples/repo-workbench/README.md) · [打包回归](tests/test_repository_example.py)

## 怎样检查

`python tooling/validate_repo.py` 检查根入口、官方插件清单、工作台装配目录，以及平台后端和各插件后端里能静态识别的 Python 导入。例如 `calendar/backend` 直接导入任务插件后端会报出文件和行号。指标栏等插件后端由宿主按清单加载。运行时动态加载和前端依赖由集成检查覆盖。

Git 工作区中的校验还会读取索引。示例运行数据默认在 `data/`，生成的安装包和验收报告在 `build/`。如果数据库被误加入 Git，校验会指出具体路径。从源码 ZIP 运行时，继续做目录和依赖检查。

完整验收使用 `python tooling/validate.py`、`python -m unittest discover -s tests` 和 `npm test`。新增检查应指出规则和文件，并配负例证明能报出实际违规。
