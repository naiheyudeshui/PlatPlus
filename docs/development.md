# 人与 Agent 的开发指南

本指南说明开发时要改哪里、遵守什么规则，以及如何验证。仓库管理平台和学习平台都可从根目录启动。[安装与使用](../README.md)

## 开始修改前

先阅读根目录 [AGENTS.md](../AGENTS.md)，检查 Git 状态，确认已有修改。说明本次改动属于平台、插件还是应用装配，再选文件位置。当前工作台仍是基础部署，完整功能范围见[阶段说明](bootstrap-status.md)。

`platform/` 保存公共实现，`apps/workbench/` 组合公共能力，插件保存自己的界面与业务逻辑。公共能力只维护一份。`tooling/` 放构建、校验等开发工具；正式后端放 `backend/`，避免再将全部后端泛称为 tools。

## 文件和声明

前端使用 ES Modules（`.mjs`）、HTML 和 CSS，后端使用 Python；清单与机器格式用 JSON，说明用 Markdown。需要数据库时，结构与升级按所属平台或插件归档。可用的现行目录及说明见[目录职责](repository-layout.md)。

插件目录按需包含 `plugin.json`、`contracts/`、`web/`、`backend/`、`migrations/`、`assets/`、`docs/` 和 `tests/`。图标、媒体与种子资源归插件；多人共用的第三方资源统一记录来源、版本和许可。

平台合同的唯一作者源是 `spec/contracts/`。保留已有 Schema ID 和语义，不能手工维护另一套看似相同的副本。插件自己的操作输入格式可以放在插件 `contracts/`；它不因此成为平台通用规范。

插件需要调用宿主服务，或为同一份业务契约申请第二套实际表时，可以查看[三类插件的 v2 实施方案](plugin-access-v2-plan.md#申请与调用的数据示意)。这节列出了清单字段、宿主审批入口和业务函数如何携带来源标识。

修改规范前，记录实际问题、替代方案、兼容影响和升级办法，讨论后再改。同步更新声明样例、校验、帮助和相关测试。当前决定见[0001-bootstrap](decisions/0001-bootstrap.md)。

## 先沿一条实际调用链阅读

修改「新增任务」前，从[按钮到数据库](architecture/task-create.md)看清调用步骤，再从[生成的操作索引](dev-manual/task-create.md)找到清单、前后端函数和测试。前端 JSDoc 和后端 Docstring 记录局部契约，修改后运行 `python tooling/build_dev_manual.py` 重新生成索引和 Agent 调用说明。`python tooling/build_dev_manual.py --check` 检查生成物是否与源码对应，`python tooling/help_audit.py` 检查帮助映射和章节锚点。[提取工具调研](dev-manual-research.md)

宿主测试启动一个独立工作区，通过 `/api/v2/call` 调用导图的 `node.list`，并检查参数校验、静态资源和手册。[宿主测试](../tests/test_host.py)

插件通过 `mount(container, context)` 挂载。context 提供请求函数、实例 ID、页面会话状态、选中的 `presentation` 和 `showHelp`。插件返回 `dispose()` 以清理实例资源，可以同时返回 `updatePresentation(next)` 更新已有界面。两个实例各有状态。

## 寻找和复用组件

先看[19 个插件的组件清单](component-inventory.md)。从「公共组件实验室」试用，再打开[完整手册](../platform/system/help/docs/components.md)查入口、参数、事件和示例。开发者和 Agent 都在组件旁改[说明书源码](../platform/web/components/README.md)，手册和实验室从同一份源码生成。

新增公开组件后运行 `python tooling/build_component_catalog.py`，提交更新的目录和帮助。用 `python tooling/build_component_catalog.py --check` 检查是否漏生成。安装了 Playwright 和 Edge 时，用 `python tooling/component_lab_browser.py` 验证真实操作、布局保存和生成插件的安装，用 `python examples/repo-workbench/browser_check.py` 验证导图与需求联动。[组件边界与验收](decisions/0025-public-components.md)

## 窗格尺寸与展示

窗格级 CSS 和 MJS 统一使用 `wb-pane` 的内容盒，用 CSS px 表示。插件清单的 `views` 用像素声明自动展示条件。[窗格尺寸统一标准](pane-sizing.md)说明分割、测量、排版、切换、旧声明转换和浏览器验收的完整流程。

## 创建新插件

从功能相近的官方插件开始。插件用第二版清单声明抽象表、业务函数、界面模块、视图和所需宿主能力。应用配置层选择要装配的插件。帮助正文放在插件的 docs 目录，由手册清单指向相关章节。[清单定义](../spec/contracts/platplus-plugin-v2.schema.json) · [插件交互开发手册](plugin-interactions.md)

需求管理和思维导图都把带父子关系的节点交给平台树组件。树组件提供大纲、树图、缩放、折叠和搜索。需求管理为节点加上阶段、颜色和证据，并在选中节点时打开需求正文或分轮讨论。两个插件都在自己的窗格里提供导入导出按钮，共用宿主的预览和合并接口。[树组件](../platform/web/treeWorkspace.mjs) · [需求插件](../plugins/official/requirements/web/main.mjs)

## 引用、数据与来源

使用仓库内模块和宿主明确提供的资源地址，不写本机绝对路径。软链接只是可选的本地开发便利，交付物要包含真实资源。真实数据库、私人附件、凭据以及依赖安装目录不提交。

相关代码的来源和哈希记录在 `third_party/source-lock.json`。修改受记录文件时，保留原始哈希、记录目标哈希和理由，不为消除校验错误而无说明地改锁。目标哈希按 LF 计算（CRLF 视为 LF），仓库用 `.gitattributes` 统一以 LF 检出，所以校验结果与 `core.autocrlf` 无关。`adjustedImports` 表示存在模块引用路径调整。

## 校验与测试

在仓库根目录用安装了 `requirements-lock.txt` 的 Python 运行检查。若使用虚拟环境，Windows 的解释器是 `.venv\Scripts\python.exe`，macOS/Linux 是 `.venv/bin/python`。

```sh
python tooling/validate.py
python -m unittest discover -s tests -v
npm ci --ignore-scripts
npm test
```

前端测试需要 Node.js 22 或更新版本。首次准备前端测试或依赖锁变化时运行 `npm ci`。

校验器加载装配中的清单，检查官方目录是否齐全，并验证错误样例。新增业务后，补上实际使用该功能的验收。

### 浏览器验收

当前验收脚本通过 Playwright 启动 Microsoft Edge，需要本机安装 Edge。先在准备运行验收脚本的 Python 环境中安装 Playwright；它与提供服务的 `.venv` 可以不同。无需为了这个步骤改工作台的运行依赖锁。

Windows PowerShell：

```powershell
python -m pip install playwright==1.56.0
python tooling/browser_smoke.py --python .venv/Scripts/python.exe
```

macOS/Linux 可将 `python` 换成 `python3`，将最后的解释器路径换成 `.venv/bin/python`。当前脚本固定选择 Edge，不会自动改用 Chromium；没有 Edge 时需先准备浏览器环境。Windows 下已有浏览器验收证据，其他系统尚待验证。

脚本把源码复制到临时目录，在临时工作目录启动学习平台，检查插件资源和窄屏布局。窄屏模拟不等于 Android 真机验收，报告中应说明实际覆盖范围。

单独验收「新增任务」帮助时运行 `python tooling/task_help_browser.py`。脚本使用临时工作区，将 Dock 的帮助拖到新增按钮，生成 `build/browser/task-create-help.png`，再按说明创建任务并刷新页面核对结果。

## 交付修改

说明改了什么、实际验证了什么、哪些仍未实现。同步更新受影响的帮助入口。新增能力若还不能使用，写明状态和依赖，不让目录名、模板或按钮暗示它已经可用。

代码、文档与测试在同一次修改中保持一致；是否提交、推送或发布按当次任务授权执行。

## 文档维护

文档服务三类阅读任务：README 帮第一次拿到仓库的人理解并启动；开发指南帮助人和 Agent 按同一规则修改；插件说明帮助使用者完成具体操作。

## 三个入口各负责什么

[根 README](../README.md) 帮读者找到安装、插件帮助、需求和开发的入口。安装页只写准备环境、启动、停止和生成安装包所需的命令。在工作台帮助中查看具体操作。正式需求的正文、讨论、决定和阶段从需求工作区读取。[本开发指南](#文件和声明) 说明怎样修改和验收，[插件使用入口](plugins.md) 指向插件帮助，`spec/contracts/` 保存可校验的格式定义。

## 写给第一次看到仓库的人

先交代要做什么、从哪里开始、成功后会看到什么。第一次使用术语时顺手解释，例如 Schema 是机器能检查的数据结构约定。操作先写按钮、输入与结果，内部文件和协议留给开发部分。

安装命令要说明执行目录、环境、何时只需执行一次，以及怎样停止。分别给出 Windows 与 macOS/Linux 的解释器路径。链接目标应真实存在，不依赖某个作者电脑的绝对路径。

## 用事实写当前状态

区分本地实现与GitHub已发布版本，区分可运行示例与完整功能。目录只有范围说明时明确写出，不让读者以为已有运行工程。验证记录说明实际平台和覆盖范围。

同一段详细说明只维护一个主源，其余地方放入口。格式变更的讨论规则见[决策记录](decisions/0001-bootstrap.md)；功能或命令变化时同步修改文档。

## 从读者角度检查

写完后按第一次接触项目的顺序阅读：能否理解项目用途，找到启动方法，看到成功结果，并知道下一步从哪里开始。检查命令、链接和当前实现是否一致，删除只有作者知道背景才能理解的表述。
