# 宿主壳层对齐与 system 迁移计划（2026-12-13）

本计划是 [system-migration-map](../system-migration-map.md) 的执行版。目标不是“功能有了就行”，而是**旧工作台的壳层结构、分组、图标感和操作位置保持一致**，底层换成 PlatPlus 的宿主登记与 BSP 布局。

## 0. 视觉基线

旧截图：

- `D:\system\3dStudio\build\ui-redesign-20261117\after.png`
- `D:\system\3dStudio\build\ui-redesign-20261117\light.png`
- `D:\system\3dStudio\build\dock-eight-20261119\phone\actual-app-native.png`
- `D:\system\3dStudio\build\dock-depth-20261118\phone\actual-app-native.png`

当前截图：

- 用 Edge/Playwright 截 `http://127.0.0.1:18835/` 的 1440×1000 和 390×844。

验收必须包含截图对比：

- 三组入口的位置、边框、透明底一致；
- 应用入口以图标为主，不再用当前的大字标签按钮；
- 系统工具保持工具箱整组边框；
- Dock 支持四边停靠、六点拖柄、横竖方向；
- 页面组合有缩略图。

## 1. 结构对照

| 旧结构 | 当前结构 | 处理 |
|---|---|---|
| `.app-shell` | `body` 直接放 `bootstrap-header` | 新增 `app-shell` |
| `.topbar` | `.bootstrap-header` | 改造成 `topbar`，保留标题但缩小 |
| `[data-application-launcher]` | 无 | 迁入旧 `applicationLauncher` |
| `.wb-launcher-pins` | `wb-app-groups` 文字按钮 | 用旧 pinned dock 替换 |
| `.wb-page-pins` | 无 | 迁入 `pageTemplates` 入口 |
| `.wb-system-tools` | 只有帮助按钮 | 接 `platplus_system_tool` |
| `.wb-bsp-dock` | 无 | 迁入 `dockBars` |
| `.study-*` 面板 | 已迁 | 保留 |

## 2. 实施阶段

### Phase 3.0 — 基线与结构（先做）

- 截当前图，和旧图并排保存到 `build/shell-baseline/`。
- 在 `apps/workbench/index.html` 增加 `app-shell`、`topbar`、`data-application-launcher`、`wb-page-pins`、`wb-system-tools` 挂载点。
- 保留现有 `#workspace` 和 BSP 渲染器。
- 不先改面板内部样式。

验收：DOM 结构与旧壳层一一对应；当前功能不回归。

### Phase 3.1 — applicationLauncher

- 迁入 `3dworkbench/web/components/applicationLauncher.mjs`、`applicationLauncherState.mjs`、`applicationLauncher.css`、`anchoredPanel.mjs` 到 `platform/web/shell/`。
- 只改资源路径和 import，不改交互逻辑。
- `setApplications` 从 `/api/v2/registry.apps` 生成：
  - `applicationId = app.plugin`
  - `label = app.name`
  - `iconDescriptor = {src: app.icon, mode: 'original'}`
  - `defaultPinned`：任务/日历/番茄钟/秒表/导图
- `onActivate = openPlugin`；`onBeginDrag` 接现有 `beginLayoutDrag`。
- 删除 `app.mjs` 的 `renderApps` 文字按钮组和 `styles.css` 的 `.wb-app-groups` 样式。
- 验收：全部应用网格、搜索、固定、拖到工作区、点击打开与旧版一致。

### Phase 3.2 — 系统工具入口

- 从 `/api/v2/registry.systemTools` 生成系统工具按钮/菜单，不写死在 HTML。
- 帮助、语言、主题、刷新、删除、反馈先接宿主已有能力；没有实现的功能隐藏，不显示假按钮。
- 系统工具组使用旧 `systemTools` 的整组边框和图标样式。

### Phase 4.1 — dockBars

- 迁入 `dockBars.mjs`、`dockBars.css`、`applicationPlacement.mjs`。
- 三组：应用、页面组合、系统工具。
- 四边停靠、方向自适应、六点拖柄、偏好持久化。
- 删除 `pluginWorkspace.css` 中重复的旧 dock 样式或只保留面板使用部分。

### Phase 4.2 — 页面组合

- 迁入 `pageTemplate.mjs`、`pageTemplateStore.mjs`、`layoutThumbnail.mjs`、`pageTemplates.mjs`、`pageTemplates.css`。
- 复用当前 `BSP_SCHEMA`，保存到 `platplus_page_template`。
- 旧模板 localStorage 一次性导入。
- 应用模板前检查插件存在与版本；缺失/不兼容只提示，不破坏当前布局。

### Phase 5 — 系统工具迁移

- `system-help/language/theme/refresh/delete/bug-feedback` 迁为 `platplus_system_tool` 或宿主服务。
- `plugin-manager/component-lab/mermaid-designer` 按映射表迁为 tool/app。
- 旧 `contributes.systemTool` / `contributes.launcher` 只作为迁移输入。

### Phase 6 — 入口统一与旧数据迁移

- v1 工具继续由宿主登记为 tool；不强行迁 v2。
- 旧固定应用、页面模板、主题/语言偏好一次性迁移。
- 迁移失败保留原数据并提示。

### Phase 7 — 验收

- 截图：桌面 1440×1000、手机 390×844、深色/浅色。
- 交互：全部应用、搜索、固定、拖到工作区、Dock 换边、页面组合恢复、系统工具点击/拖放。
- 回归：任务/日历/番茄钟/秒表/导图/复习；现有 Python/Node/Edge。

## 3. 明确不做

- 不在当前 `wb-app-groups` 文字按钮上继续修补；Phase 3.1 直接替换。
- 不重写 BSP 布局引擎。
- 不复制旧系统工具的第二套实现。
- 不强制把 v1 工具迁 v2。
- 不为了截图一致去改业务面板内容；只对齐壳层结构、分组、图标和操作位置。

## 4. 首个可交付

Phase 3.0 + 3.1 完成即交付：

- 旧式 `app-shell/topbar`；
- 全部应用启动器；
- 任务/日历等入口不再显示为文字按钮；
- 旧固定项迁移；
- 截图对照通过。

## 5. 拖拽预览修复（2026-12-13）

### 根因

旧 CSS 用 `.wb-bsp-host.is-live-pane-preview .wb-bsp-leaf` 把正在拖拽的窗格拍平成绝对定位的预览层；当前 `#workspace` 只有 `wb-workbench wb-bsp-workspace`，没有 `wb-bsp-host`。于是：

- `is-live-pane-preview` 加上了，但选择器不匹配；
- 被拖拽的窗格仍按 flex 布局留在文档流里；
- 结果不是旧版的半透明预览 + 细边框，而是被 Dock/工作区布局挤压后的错误阴影；
- Dock 的 grid 布局又改变了可用宽度，视觉差异被放大。

### 修复

`#workspace` 增加 `wb-bsp-host`：

```html
<main id="workspace" class="wb-workbench wb-bsp-host" ...>
```

验证：在页面中给 `#workspace` 加 `is-live-pane-preview` 后，`.wb-bsp-leaf` 的计算样式为 `position:absolute`，说明旧 CSS 的拍平规则重新生效。

后续还需要在顶部/左/右/底部 Dock 四种停靠、浅色/深色、桌面/手机尺寸下做拖拽截图回归。

### 第二个根因：绝对定位的包含块

加了 `wb-bsp-host` 后，叶子会变成 `position:absolute`，但 `#workspace` 本身没有 `position:relative`。绝对定位的包含块就落到了 `.app-shell` 或视口上，于是 A/B 窗格在拖拽时会覆盖顶部/底部 Dock，放手后才恢复。

修复：

```css
#workspace.wb-bsp-host { position:relative; }
```

`#workspace` 原有的 `overflow:hidden` 现在会裁切预览层；Playwright 验证：

- `offsetParent` 是 `workspace`；
- 预览框与 workspace 边界一致；
- 不再覆盖 Dock。

## 5.1 2026-12-14 修复

- 日历：`.study-calendar-panel` 原来在自动高度的 `.workbench-pane-content` 里，`height:100%` 只能得到内容高度。增加 `:has(.study-calendar-panel)` 的 flex 填充规则后，时间轴和日/周视图占满窗格。
- 外部拖入：启动器/系统工具/页面组合的拖拽来源是应用 ID 或工具 ID，不是窗格叶子 ID。新增外部 drop 捕获路径：
  - 应用 ID 通过 `applyBspDrop` 插入目标窗格；
  - 页面组合 ID 直接应用布局；
  - 系统工具 ID 交给宿主动作，删除工具按目标窗格删除。
- 页面组合复用：固定页面组合按钮现在点击直接应用，也支持拖入工作区。

## 5.2 2026-12-14 线上对照后的重新修复

旧线上 `http://10.0.0.107:18033/` 的结构：

```html
<main id="workbench" class="wb-workbench wb-bsp-workspace">
  <section class="wb-bsp-host">...</section>
</main>
```

当前已恢复同样的内层 host：

```html
<main id="workspace" class="wb-workbench wb-bsp-workspace">
  <section class="wb-bsp-host">...</section>
</main>
```

更关键的拖拽根因：

- `app.mjs` 导入 `/platform/web/dragGesture.mjs`；
- `bspWorkspaceRenderer.mjs` 导入 `/platform/web/dragGesture.mjs?v=20261026-gesture3`；
- 两个 URL 产生两个模块实例，`beginLayoutDrag` 写入的 session 与 `currentDrag()` 读取的 session 不是同一个；
- 所以 `dragover` 有事件，但 `preview.state` 一直是 `idle`，drop 也不触发。

已统一为无 query 的同一模块实例。旧线上从固定 Dock 拖应用、拖到空 leaf/已有 leaf、窗格 A→B 都已重新可用。

同时对齐：

- 应用打开：已有应用聚焦；空 leaf 替换；否则拆分。
- 默认固定应用恢复到旧线上 13 个中当前存在的 10 个。
- 系统工具选择框改为 3 列卡片网格。
- 页面组合对话框补回名称输入、说明、保存、撤销、列表。

## 6. 当前状态（2026-12-13）

已完成：

- `app-shell` / `topbar` 结构；
- 迁入旧 `applicationLauncher`、`applicationLauncherState`、`anchoredPanel` 和 CSS；
- 启动器由 `/api/v2/registry.apps` 驱动；
- 顶部文字按钮组已移除；官方模式下隐藏 Hello/新增示例和说明行；
- 启动器 Node 测试（98 个 Node 测试全过）。

已完成：

- `dockBars` 三组与四边停靠；
- 页面组合宿主库、保存/应用/删除、BSP 缩略图；
- 系统工具中的帮助/外观/刷新图标组。

尚未完成：

- 旧页面组合画廊的完整交互（重命名、固定、图标、旧库一次性迁移）；
- 旧系统工具中的语言、删除、反馈；
- 完整的旧偏好迁移和截图并排验收。

## 7. 剩余任务与详细执行计划

### 7.1 拖拽预览回归（最高优先级，紧接本次修复）

1. 用 Playwright 在顶部/左/右/底部 Dock 四种布局下拖拽窗格，截取拖拽中截图。
2. 校验：
   - `#workspace.is-live-pane-preview` 存在；
   - 被拖拽叶子为 `position:absolute`；
   - `.wb-bsp-result-preview` 位置/尺寸正确；
   - Dock lane 不覆盖、不裁切预览。
3. 加入浏览器回归脚本，防止以后删掉 `wb-bsp-host`。

### 7.2 页面组合完整化

1. 后端补页面组合 `rename`、`pin`、`icon`、`viewport` 字段和接口。
2. 旧 `pageTemplateStore` 的 `workbench.page-template-library/v1` 数据一次性导入。
3. 页面组合卡片支持重命名、固定到 Dock、图标选择。
4. 保留现有缩略图和保存/应用/删除。

### 7.3 系统工具完整迁移

1. `system.language`：接宿主语言/本地化设置。
2. `system.delete`：接窗格删除与拖到删除区。
3. `system.feedback`：接反馈面板。
4. `plugin-manager`、`component-lab`、`mermaid-designer` 按映射表登记为 tool/app，不再由插件自行声明 systemTool。

### 7.4 旧偏好与旧数据迁移

1. 固定应用、Dock 边、页面组合、主题/语言一次性迁移。
2. 迁移失败保留旧数据并提示，不覆盖。
3. 迁移记录写入宿主诊断。

### 7.5 最终验收

1. 旧/新截图并排：桌面 1440×1000、手机 390×844、浅色/深色。
2. Dock 四边、页面组合、系统工具、拖拽预览全部覆盖。
3. Python、Node、validate、Playwright 全部通过。
4. 不修改 `D:\system` 源仓库。

### 7.6 本轮验收结果（2026-12-13）

- 拖拽边界：`tooling/browser/check_shell.py` 在 top/right/bottom/left 四边全部通过；预览 `offsetParent=workspace`，与 Dock 无交集。
- 页面组合：保存、固定、删除已通过 Playwright smoke test。
- 系统工具：6 个图标组；语言切换、反馈提交已通过 Playwright smoke test。
- 截图：
  - `build/acceptance-desktop-light.png`
  - `build/acceptance-desktop-dark.png`
  - `build/acceptance-phone-light.png`
  - `build/shell-check/drag-{top,right,bottom,left}.png`
- P5 已完成：`component-lab`、`mermaid-designer`、`plugin-manager`。
- 旧页面库导入已通过 Playwright fixture：`workbench-bsp-dock:page-templates` → 宿主页面库；旧偏好模块 Node 测试通过。
- P0-P4 已完成；P5 是独立的旧应用移植，不阻塞当前壳层。

### 7.7 P5 旧插件移植状态

已完成：

- `component-lab`：复制旧 panel、inventory、runtime，改为 `web/main.mjs` 的 `mount`，登记为 `tool`；Playwright 已打开并显示 28 个组件目录。
- `mermaid-designer`：复制设计器、canvas、document、store、renderer、bridge、vendor geometry，改接当前 `platform/web` 依赖；新增文件设置 GET/POST 路由；Playwright 已创建流程图，控制台无错误。
- `plugin-manager`：没有复制旧安装器/权限模型；改为宿主原生面板，读取 `/api/v2/plugins`，调用当前 install/uninstall。旧 `contributes.launcher/systemTool` 不参与登记。

P5 状态：三个旧工具均已登记为宿主 `tool`，都能从启动器打开。旧插件中的 zip 安装、权限审批、usage/unit 视图没有迁移；这些不属于当前宿主 API。
