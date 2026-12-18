# 官方插件的组件复用清单

想给插件加搜索，先去「公共组件实验室」试用，再看[公共组件使用手册](../platform/web/components/README.md)。下表按功能列出 19 个官方插件。点插件名可打开它的前端入口，点组件名可查看具体实现。

**直接**表示插件代码调用或转发平台实现。**间接**表示插件打开一个现成的面板，面板再使用组件。**独立**表示这部分交互仍是专用实现。一个插件可以同时有这三种情况。实验室根据导入关系列出使用者，下面按实际执行的功能区分。

## 树、任务与学习

| 插件 | 已复用的部分 | 独立部分与下一步建议 |
| --- | --- | --- |
| [思维导图](../plugins/official/mindmap/web/main.mjs) | 直接用[树数据与导入导出](../platform/web/components/treeControls.mjs)、[联动查询](../platform/web/components/relation-badge/index.mjs)。通过[导图面板](../platform/web/study/studyTreeWorkspace.mjs)间接用资料卡片、树图、大纲和搜索。 | 正文编辑和跨窗格拖动仍独立。先把大纲行的拖动手柄提取出来，节点能拖到哪里仍由插件声明。 |
| [需求管理](../plugins/official/requirements/web/main.mjs) | 直接用[资料卡片](../platform/web/components/plan-library/index.mjs)、[树工作区](../platform/web/treeWorkspace.mjs)、工具栏、按钮、父节点搜索、联动和导入导出。 | 讨论、回复、阶段颜色留给需求插件。适合与导图共用详情页的返回、保存和未保存提示。 |
| [任务列表](../plugins/official/tasks/web/main.mjs) | 通过[任务面板](../platform/web/study/studyTaskWorkspace.mjs)间接用搜索、可展开工具组和分解树。选中候选后按标题筛选。 | 分解树还在自己组装父子关系，可改用 `treeRows`。四象限的排布和任务优先级仍由任务插件决定。 |
| [日历](../plugins/official/calendar/web/main.mjs) | 通过[日历面板](../platform/web/study/studyCalendarPlugin.mjs)间接用搜索、操作菜单，与任务列表共用任务编辑器。选中日程后跳到相应日期和时段。 | 时间格和拖动排期独立。可与任务列表共用候选的标题、时间和编号格式。 |
| [番茄钟](../plugins/official/pomodoro/web/main.mjs) | 通过[计时面板](../platform/web/study/studyTimers.mjs)间接用类别下拉框、单元格编辑器。 | 可把事宜旁的关联按钮改用公共标签，保留原有跳转。拖入后只预填，开始后才记录关联。 |
| [秒表](../plugins/official/stopwatch/web/main.mjs) | 同样进计时面板，共用时长格式化。入口直接转入 `renderStopwatchPanel`，不会创建番茄钟的类别下拉框。 | 计次和分段统计独立。可与番茄钟共用计时读数、开始和暂停按钮。 |
| [复习](../plugins/official/review/web/main.mjs) | 直接用[正文渲染](../platform/web/study/studyMarkdown.mjs)显示答案。 | 翻面和评分按钮独立。可共用按钮外观及提交中状态，评分仍只响应用户选择。 |

导图和需求还共用一段后端代码。[树操作](../platform/backend/tree_operations.py)负责按顺序遍历和检查移动后是否成环。[导图](../plugins/official/mindmap/backend/mindmap.py)和[需求](../plugins/official/requirements/backend/requirements.py)各自读取允许访问的记录，再交给公共函数。[联动摘要](../platform/backend/reference_summary.py)只查直接关联。例如节点连着任务，任务又连着番茄钟，节点不会把这段计时也算进去。

## 表格、统计与文件

| 插件 | 已复用的部分 | 独立部分与下一步建议 |
| --- | --- | --- |
| [表目录](../plugins/official/table-catalog/web/main.mjs) | 直接用[表格导航](../platform/web/components/tableSurface.mjs)，通过[导航控件](../platform/web/workbenchPlatform.mjs)间接用搜索，筛选已有列表。 | 打开表格窗格由插件决定。可与表格、打印共用显示表名、视图类型的候选。 |
| [通用表格](../plugins/official/table-grid/web/main.mjs) | 直接用表格、行内编辑器和[数据源选项](../platform/web/components/dropdown/index.mjs)。列筛选间接用搜索。 | 分页、删除提示独立。可提取翻页和行数显示，编辑锁和版本检查继续走绑定接口。 |
| [打印表格](../plugins/official/table-print/web/main.mjs) | 直接用 `renderTableChoices` 生成原生下拉选项，与通用表格共用。 | 打印页面独立。可共用只读分页取数，保留打印行数上限和纸张样式。 |
| [指标栏](../plugins/official/metrics/web/main.mjs) | 直接用[指标面板](../platform/web/components/metricsPanel.mjs)，间接用确认框和图标。面板没有单独的指标搜索。 | 数值卡片独立。可提取数值、单位和无数据提示，查询和设置留给指标插件。 |
| [SQLite 触发器](../plugins/official/sqlite-triggers/web/main.mjs) | 删除前用[公共确认框](../platform/web/components/dialogs.mjs)核对触发器名和表名。 | 卡片、SQL 输入和预览由插件负责。影响范围可与导入预览共用列表，创建前仍要预览并确认。 |
| [图表画板](../plugins/official/mermaid-designer/web/main.mjs) | [设计器](../plugins/official/mermaid-designer/web/mermaidDesigner.mjs)直接用文档标签、视图胶囊和确认框。旧入口转发到[公共 Mermaid 渲染器](../platform/web/components/mermaidRenderer.mjs)。 | 画布、形状和撤销历史独立。可先统一工具栏在窄窗时收起操作的方式。 |
| [万用可视化](../plugins/official/universal-visualizer/web/main.mjs) | 直接用文件服务和[预览面板](../platform/web/components/universalVisualizerPanel.mjs)，间接用拖动传递。 | Markdown 预览有独立实现。优先评估共用正文渲染，验证上传文件中的链接和图片。 |
| [仓库导入导出](../plugins/official/repository-bundles/web/main.mjs) | 直接转发[导入导出面板](../platform/web/components/repositoryBundlePanel.mjs)。导图和需求也通过树工具调用同一套预览和下载。 | 文件选择、合并预览仍是专用界面。可提取文件选择和影响列表，保留导入范围检查。 |

## 系统工具与开发

| 插件 | 已复用的部分 | 独立部分与下一步建议 |
| --- | --- | --- |
| [外观](../plugins/official/system-theme/web/main.mjs) | 直接用外观面板，通过[主题库](../platform/web/systemTools/themeGallery.mjs)间接用搜索和可展开工具组。 | 可共用资料卡片的操作区。预览颜色、切换主题仍由外观服务负责。 |
| [问题反馈](../plugins/official/bug-feedback/web/main.mjs) | 直接用[宿主反馈表单](../platform/web/shell/feedbackForm.mjs)。 | 输入、提交和状态提示写在表单内。可与需求回复共用提交期间禁用按钮、失败保留正文的处理。 |
| [插件管理](../plugins/official/plugin-manager/web/main.mjs) | [公共搜索框](../platform/web/components/search-box/index.mjs)按当前清单的名称、ID 和状态筛选，选中后定位卡片。卸载前用公共确认框。 | 版本、安装状态和操作按钮由插件显示。安装、卸载和连接授权由宿主处理。 |
| [公共组件实验室](../plugins/official/component-lab/web/main.mjs) | [目录](../plugins/official/component-lab/web/ui.mjs)直接用搜索筛选组件。[设计器](../plugins/official/component-lab/web/designer.mjs)通过公共目录挂载组件。 | 选中、拖放编排和导出仍由实验室负责。后续可共用工具栏与按钮，演示区加载的组件单独计作样例。 |

## 已验证的交互与后续工作

1. **取消操作。** [工作台浏览器验收](../tooling/official_browser.py)在卸载插件和删除触发器时分别点「取消」，检查没有提交写入请求，焦点回到原按钮。
2. **搜索定位。** 同一验收在插件管理里按中文名和 ID 筛选，检查候选标出的安装状态，再用键盘定位卡片。表目录和列筛选已有结果列表，继续在原列表选择。
3. **下一轮提取组合组件。** 从导图与需求的详情操作区、表格与打印的分页读取各选一对真实调用验证。把参数、事件、主题、样例和测试放在组件旁，按[手册](../platform/web/components/README.md)更新实验室和帮助。
