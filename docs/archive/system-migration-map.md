# system 仓库迁移映射（2026-12-13）

本文件是 Phase 1 的盘点结果。源仓库只读：`D:\system\3dStudio\3dworkbench`。目标是把旧工作台的应用、页面组合和系统工具迁到 PlatPlus 的宿主登记与壳层，不复制第二套布局或壳层实现。

## 1. 分类规则

- **app**：打开后有窗格、主要面向用户任务的应用。
- **tool**：辅助工具窗格，通常面对数据表或内容。
- **system**：宿主常驻能力，可能没有窗格，只有按钮/拖放/菜单。
- **不迁移**：与当前产品范围无关，或已由宿主/其他插件取代。

## 2. 旧插件清单

### 应用

| 旧插件 | 旧位置 | 目标 | 说明 |
|---|---|---|---|
| study.schedule | `study-kb/plugins` | 已迁为 `study.tasks` app | 保持 v2 |
| study.calendar | `study-kb/plugins` | 已迁为 `study.calendar` app | 保持 v2 |
| study.pomodoro | `study-kb/plugins` | 已迁为 `study.pomodoro` app | 保持 v2 |
| study.stopwatch | `study-kb/plugins` | 已迁为 `study.stopwatch` app | 保持 v2 |
| study.node-tree | `study-kb/plugins` | 已迁为 `study.mindmap` app | 保持 v2 |
| study.review-table | `study-kb/plugins` | `study.review`（数据已有，界面下一轮） | 不新增旧式清单 |

### 工具

| 旧插件 | 旧位置 | 目标 |
|---|---|---|
| sqlite-triggers | `3dworkbench/plugins/official/sqlite-triggers` | tool；已有 v1 版本 |
| table-print | `3dworkbench/plugins/official/table-print` | tool；已有 v1 版本 |
| universal-visualizer | `3dworkbench/plugins/official/universal-visualizer` | tool；已有 v1 版本 |
| component-lab | `3dworkbench/plugins/official/component-lab` | tool；迁面板，登记到 `platplus_app` |
| mermaid-designer | `3dworkbench/plugins/official/mermaid-designer` | tool/app；迁面板，登记到 `platplus_app` |
| study.table-catalog | `study-kb/plugins` | 已迁 tool |
| study.table-grid | `study-kb/plugins` | 已迁 tool |
| study.metrics | `study-kb/plugins` | 已迁 tool |

### 系统工具

| 旧插件 | 旧行为 | 目标 |
|---|---|---|
| system-help | 工具栏帮助、拖到控件 | `platplus_system_tool: system.help`，复用 `help` 服务 |
| system-language | 语言菜单 | `system.language`，宿主服务 |
| system-theme | 外观菜单、独立设置窗格 | 点击 `system.theme` 选择明暗或打开设置，拖入后打开 `official.system-theme`。复用原版配色编辑、壁纸、页面缩放、主题库和主题 ZIP |
| system-refresh | 刷新窗格 | `system.refresh`，宿主 action |
| system-delete | 垃圾桶/关闭窗格 | `system.delete`，宿主 drop/action |
| bug-feedback | 问题反馈面板 | 点击 `system.feedback` 打开反馈表单，拖入后将同一表单放进 `official.bug-feedback` 窗格 |
| plugin-manager | 插件安装和管理 | tool；接 `Host.install/uninstall`，不复制旧安装器 |

旧清单中的 `contributes.launcher`、`contributes.systemTool`、`permissions` 只作为迁移输入；新插件清单不再声明分组。

## 3. 壳层与页面组合

| 旧文件 | 用途 | 目标 |
|---|---|---|
| `web/components/applicationLauncher.mjs` | 全部应用网格、搜索、固定、拖到工作区 | 迁入 `platform/web/shell/applicationLauncher.mjs` |
| `web/components/applicationLauncher.css` | 启动器样式 | 迁入 shell 样式 |
| `web/components/applicationLauncherState.mjs` | 固定/排序状态 | 复用，存储键迁移 |
| `web/components/dockBars.mjs` + `.css` | 三组 Dock、四边停靠、六点拖柄 | 迁入 shell |
| `web/applicationPlacement.mjs` | 应用插入布局 | 复用/适配 |
| `web/pageTemplate.mjs` | 页面模板格式 | 复用（`workbench.page-template/v1`） |
| `web/pageTemplateStore.mjs` | 本地/远端页面库 | 适配到宿主 `platplus_page_template` |
| `web/components/layoutThumbnail.mjs` | 布局缩略图 | 复用 |
| `web/systemTools/pageTemplates.mjs` + `.css` | 页面组合面板 | 迁入 shell |
| `web/components/anchoredPanel.mjs` | 启动器定位 | 迁入 shell 依赖 |
| `web/systemTools/index.mjs` | 系统工具入口 | 拆成宿主系统工具登记与前端按钮 |

当前 PlatPlus 已有 `BSP_SCHEMA = workbench.layout.bsp/v1`，与旧页面模板布局格式一致；页面组合直接复用，不新建布局引擎。

## 4. 迁移顺序

1. 宿主 `platplus_system_tool` / `platplus_page_template` 与 API。
2. 壳层 `app-shell`、`shellHost`、applicationLauncher。
3. dockBars 与页面组合。
4. 系统工具登记与旧面板迁移。
5. 应用/工具入口收口，v1 工具兼容。
6. 旧 localStorage 数据一次性迁移与诊断。

## 5. 明确不做

- 不重写 BSP 布局、不改页面模板格式。
- 不把 `platplus/1` 工具强制迁 v2；统一发生在宿主登记层。
- 不复制旧插件安装器/系统工具的第二套实现。
- 不迁移与当前产品范围无关的旧原型。
