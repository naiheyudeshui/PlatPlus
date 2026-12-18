# 插件开发帮助规范

[公共组件使用手册](/help?document=platform%3Aplatplus&page=components) · [插件图标与主题配色](/help?document=platform%3Aplatplus&page=plugin-icons)

把 Markdown 放进插件自己的 `docs/help.md`，第一行写手册标题。宿主会将其加入当前工作区的手册目录。需要拆成多个页面或提供多个语言版本时，用 `docs/manual.json` 登记入口和子页。每页用稳定的 `pageId` 标识。

比如任务卡标注 `data-pp-module="taskCard"`，手册标题写 `## 任务卡片 {#taskCard}`。新增任务按钮标注 `data-pp-op="task.create"`，标题写 `## 新增任务 {#task-create}`。需要指定其他页面或锚点时，在 `docs/manual.json` 的 `help` 中登记映射。[平台手册中的写法](/help?document=platform%3Aplatplus&page=develop-plugins&anchor=write-help)

安装时宿主检查目标和章节，把 Markdown 加载进 SQLite。开发时运行 `python tooling/validate.py`，再在工作台把帮助拖到目标上核对。
