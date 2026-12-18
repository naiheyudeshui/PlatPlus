# 表导航

在「原始基本表」里找「项目任务」，再到「外观视图」选择「今日任务」。点分组旁的搜索图标，只会在该组里找。把条目拖到「常用」，方便下次直接选取。

## 接入

从 `tableSurface.mjs` 引入 `renderObjectNavigator`。传入导航容器、表和视图清单 `objects`、当前名称 `activeName` 及选择回调 `onSelect`。清单中的 `name` 是实际名称，`name_zh` 是显示名称，`kind` 填 `table` 或 `view`。给每个窗格设置独立的 `storageKey` 保存排序、常用项和折叠状态。

## 分工

正式插件向宿主请求 `schema.list`，只传入已获准展示的对象。用户点选后，插件决定打开表格还是更新当前预览。实验室只用三条本地示例，选择时发送 `select` 事件。卸载时调用容器的 `disposeNavigator` 和 `disposeSidebarSections` 释放监听。

## 验证

搜索「类别」并选择「任务类别」，在「事件」中核对名称。把它加入常用区，再点「重置示例」，确认示例恢复初始状态。
