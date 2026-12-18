# 开发 PlatPlus 插件

从一个带 `plugin.json` 的目录开始。清单给插件一个稳定 ID，声明它的模块、视图和业务函数。有视图时，宿主加载 `web/main.mjs` 的 `mount`，把窗格实例和调用函数的接口交给前端。业务函数放在 `backend/`，通过宿主提供的 Context 读写已声明的数据。

前端为表示数据的元素写 `data-pp-module`，为执行函数的控件写 `data-pp-op`。拖放和帮助都用这些标注定位控件所属的插件和模块。

为插件准备入口图标时，按工作台的尺寸、线条和主题配色约定制作资源。[插件图标与主题配色](plugin-icons.md)

## 复用公共组件

先从「全部应用」打开「公共组件实验室」，搜索需要的控件，查看实际交互和接入代码。[公共组件使用手册](components.md)介绍工具栏布局、搜索补全、主题、树图联动以及如何接入后台数据。

## 写插件手册 {#write-help}

将说明放在插件目录里的 `docs/help.md`，第一行写一级标题。宿主按 `plugin:<插件 ID>` 收录，目录标题取自 Markdown。模块 `taskCard` 对应 `## 任务卡片 {#taskCard}`，操作 `task.create` 对应 `## 新增任务 {#task-create}`。

多章、多语言或需要指定跳转目标的插件可用 `docs/manual.json`，登记 Markdown 页面和显式映射。为已有的工作区补充说明保留页面 ID。页内链接用 `#锚点`，同一本手册跨页可用 `chapter.md#锚点`。链接到另一本手册时用 `/help?document=文档ID&page=页面ID&anchor=锚点`，省略页面时跳到手册首页。

在仓库运行 `python tooling/validate.py`，检查手册首页、目标、锚点和手册链接。用工作台打开插件，从 Dock 把「帮助」拖到控件上，确认打开对应章节。
