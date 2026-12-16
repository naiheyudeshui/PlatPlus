# 0017 模块注册表、同模块拖拽与宿主应用分组

本记录补充 [0016](0016-plugin-model-v2.md)：插件安装后，宿主怎样把它的模块加入可拖拽集合，怎样允许同一模块之间排序，以及“应用 / 工具 / 系统”分组归谁。

## 问题

0016 把模块和函数声明好了，但前端只处理跨窗格的 `drop` / `attach`。任务重排、导图节点移动、日历事件移动仍由组件直接调用函数；安装一个新插件后，页面也不知道它的模块何时可以拖。应用、工具、系统仍是一排写死的文字按钮。

## 决定

**应用分组归宿主。** 新增 `platplus_app`，每行一个插件：名称、图标、`app_group`（`app` / `tool` / `system`）、顺序、状态、清单哈希。第三方插件默认 `app`；工具和系统插件由宿主安装器登记。插件清单不声明分组。

**模块注册表由已安装清单推导。** 宿主从 `platplus_plugin` 和插件的 `modules` 生成快照：`plugin/module/over/gestures/provides/attachable/read/write/signature`。不另存一份手工模块表，避免和清单漂移。模块键是 `(plugin_id, module)`；实例由 `instanceId` 区分。

**注册表有单调 revision。** `platplus_registry` 保存一个整数，安装、卸载、改绑、确认/停用交互时递增。`GET /api/v2/registry` 一次返回 `revision`、`apps`、`modules`、`interactions`；前端刷新启动器和 `gestureLayer`。

**交互签名。** 交互登记保存两端的模块签名和调用声明的摘要。模块声明或插件版本变化后，旧登记标记为“声明已变化，请重新确认”，不会继续生效。

**同模块也是落点。** 前端不再拦截“同一窗格、同一模块”。同模块、不同 key 是排序/移动；同 key 是无效落点。模块仍然只声明 `drop` 和 `provides.placement`，不声明固定的前/后/内/外属性。

**顺序归数据。** 任务、导图用 `parent_id` + `sort_order`；分类、标签用 `sort_order` / `dictionaryOrder`；日历用时间。目标个体加指针位置在拖拽时算出 `before` / `after` / `inside` / `zone`，函数接收 `anchor_id` + `placement` 改写自己的字段。宿主不维护第二棵树。

**数据拖拽和壳层拖拽分开。** 模块到模块（含同模块排序）走 `gestureLayer` + `/api/v2/gesture`；窗格移动/拆分、启动器图标拖到工作区仍由 `bspWorkspaceRenderer` 处理，不进入插件函数登记。

**组件保留自己的预览。** 任务树、导图、日历的本地预览和撤销保留；提交改为调用 `gestures.perform`（或 `gestures.start`），由宿主解析交互并执行函数。第三方插件只要标注 `data-pp-module` / `data-pp-key`，就自动获得拖拽来源。

## 兼容与升级

- 新增 `platplus_app`、`platplus_registry`；已有工作区启动时回填应用行。
- `/api/v2/registry` 为新增接口；旧接口保留。
- 交互的 `spec_json` 增加 `signature`；旧登记没有签名时按当前声明继续生效，直到下一次重新确认。
- `gestureLayer.update` 改为接收有效交互数组，仍兼容旧调用。
- 工具插件仍是 `platplus/1`；它们由宿主登记为 `tool`，不进入模块注册表。

## 尚未覆盖

- `D:\system\3dStudio` 的页面组合、完整启动器/Dock 和系统工具迁移（下一里程碑）。
- 点击手势的统一；拉伸仍走 `context.stretch`。
- 批量 `this` 多行操作。
