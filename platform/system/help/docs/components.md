# 公共组件使用手册

在「全部应用」打开「公共组件实验室」。先搜索要做的事情，例如“搜索”“联动”或“导出”，选中一项试用，再复制接入代码。每个样例使用演示数据，想看真实的调用和保存过程，可以在验证页新开临时工作区。这个工作区只包含公开示例，和原工作区分别保存。

## 先找可用的组件

做新插件时，先打开实验室，按用途或插件编号筛选。想知道“点下按钮会发生什么”，先试用，再看「事件」。想接入已有页面，打开「说明书」看参数和分工，「接入代码」给出可运行的起点。设计页只列出允许拖入画布的组件。

在仓库里，从 `platform/web/components/` 进入组件目录。每一项的 `component.json` 标明公开编号、版本、入口和依赖，`README.md` 讲如何使用，`examples.mjs` 把实际实现接到可重置的数据上。入口可能是当前目录的 `index.mjs`，也可以是已有公共文件。开发者可以直接引入入口中的函数，或用 `mountComponent` 按编号挂载。后者使用样例的默认值，正式接入需要提供真实数据和回调。

## 一个搜索框怎样接入两种数据

例如在任务中输入“报告”。公共搜索框等到中文输入结束才查找，负责展开列表、上下选择、回车、清空和关闭。任务列表沿用当前分类和状态，选中后按标题筛选。日历在输入前只列出当前日期范围内的安排，键入后可跨日期查找，选中后跳到对应时间。导图直接筛选已经加载的节点。

下面示范任务插件如何改成按编号定位。候选由当前插件自己的读取函数提供。中途换了关键词或关掉窗格，旧请求会收到取消信号。

```javascript
import {createSearchBox} from '/platform/web/components/search-box/index.mjs';

export function mount(container, context) {
  const search = createSearchBox({
    document: container.ownerDocument,
    placeholder: '搜索任务',
    debounceMs: 200,
    // 在任务插件内使用。换插件时改为该插件清单里声明的读取函数。
    async getOptions(keyword, {signal}) {
      const result = await context.call('task.list', {
        args: {search: keyword, limit: 20}, write: false, signal
      });
      return result.items.map(task => ({
        id: task.id, label: task.title, description: task.start_at || '未排期'
      }));
    },
    // 选中只负责定位。编辑和保存仍由业务操作处理。
    onSelect: item => context.openTasks(item.id)
  });
  container.append(search.element);
  return search;
}
```

如果当前窗格已加载全部记录，可以把上例中的查询和选择改成下面这两项。`rows` 只包含本次打开的树，`session` 是创建这棵树时返回的对象。

```javascript
// 放在 createSearchBox 的参数中。点开时 keyword 为空，会列出当前树的候选。
getOptions: keyword => rows
  .filter(row => row.title.includes(keyword))
  .map(row => ({id: row.id, label: row.title, description: row.parentTitle || '根级'})),
onSelect: row => session.reveal(row.id)
```

关闭窗格时调用搜索框的 `dispose()`。已有结果列表的页面可以传 `getResults`，让方向键进入当前列表。向外部服务发请求时可把 `getOptions` 的第二个参数中的 `signal` 交给支持取消的请求函数，避免迟到的结果覆盖新输入。

## 工具栏如何扩展

以一份打开的需求树为例。左边负责去哪儿，中间负责对当前内容做什么，右边决定如何看同一份内容。

| 位置 | 建议内容 | 扩展示例 |
| --- | --- | --- |
| 左边 | 返回资料列表、上一级 | 只保留最短的返回路径，首页可以留空 |
| 中间 | 新建、查找、折叠、联动 | 常用按钮直接放在这里，低频操作放进可折叠操作组 |
| 右边 | 互斥的视图胶囊 | 树图、大纲之外还可增加看板，给每种模式独立的编号、文字和图标 |

在资料列表中，左侧显示资料类型，中间用于查找，右侧提供新建和导入。处理单份资料时，从该资料的齿轮打开操作。处理一个分支时，从该节点详情操作。这样就能根据按钮所在位置判断影响范围。

下面为同一份资料增加第三种展示方式。按钮名称会成为读屏标签和悬停提示。调用方传入 `showView`，负责用同一份记录画出所选视图，保留选中位置。

```javascript
import {createToolbar} from '/platform/web/components/toolbar/index.mjs';
import {actionButton} from '/platform/web/components/button/index.mjs';
import {createWorkspaceModeCapsule} from '/platform/web/components/documentWorkspace.mjs';

export function projectBar(doc, {back, add, showView}) {
  const modes = createWorkspaceModeCapsule(doc, {
    active: 'graph',
    items: [
      {id: 'graph', label: '树图', icon: 'tree'},
      {id: 'outline', label: '大纲', icon: 'contents'},
      {id: 'board', label: '看板', icon: 'split-columns'}
    ],
    onChange(id) {
      showView(id);
      modes.setActive(id);
    }
  });
  return createToolbar(doc, {
    left: [actionButton(doc, {label: '返回', icon: 'back', run: back})],
    center: [actionButton(doc, {label: '新建', icon: 'plus', run: add})],
    right: [modes.element]
  });
}
```

在设计器里，搜索框和胶囊放在同一工具栏、联动同一棵树时，预览会把折叠操作也放在中间。编辑布局时各个组件仍保留自己的手柄。模板带有树图和大纲，示例里的看板需要开发者自己提供。

## 树节点怎样按需要展开联动

树图和大纲共用一份节点。插件用 `decorateNode` 补上自己的模块、记录键和阶段色，用 `searchText` 提供可检索的正文，用 `onOpenNode` 打开自己的详情。工具栏传入 `loadRelations` 后才会显示联动按钮。例如需求插件使用 `relationLoader(context, 'requirement')`。加载前不会查询联动。

点联动后，平台按当前窗格的模块和记录键分批查询，每批至多 500 条。返回每个节点的直接关联、数量和累计时长。任务关联了一次计时，只有当该计时也直接关联当前节点时，才会计入该节点的时长。点击类型标签可筛选，点击节点标签能查看明细。未命中的节点稍微变淡，关闭联动恢复原样。颜色、文字和位置各有用途，主标题不能被标签遮住。

## 组件和插件各自负责什么

基础控件负责显示、输入与焦点。组合组件负责排列、缩放、折叠与选择。业务插件把行转换成显示数据，并在选择、点击或拖放时调用自己的已声明函数。拖放目标保留 data-pp-module 和 data-pp-key。宿主继续按当前窗格、绑定和授权检查操作。公共后端算法只接收经检查的数据或回调，例如树遍历与移动检查。组件没有额外的数据库权限。

## 主题与窗格

页面、普通面板、浮层分别使用 --page、--panel、--panel-raised，输入区域使用 --input，画布使用 --canvas。正文与辅助文字使用 --text 和 --text-muted。选中使用 --accent 和 --accent-soft，焦点使用 --focus。成功、警告、危险使用 --success、--warning、--danger，必须附带可读文字或图标。使用 --border、--shadow、--control-radius 和 --material-radius，图标从 createUiIcon 取得并继承 currentColor。跟随宿主的明暗、办公或新拟物样式。主题切换不能移动点击区域。

按窗格的内容宽度响应。列表工具栏左边放类型，中间搜索，右边新建和导入。进入文档后左边返回，中间放操作，右边切换互斥视图。低频操作在窄窗收进菜单。键盘与触屏都要能关闭浮层。每个窗格释放监听和后台请求，两个实例不能共享输入或选中值。

## 如何验证前后端

在「验证」打开临时工作区。它使用独立数据库和演示记录。可把导图中的“项目开发”拖到“统一搜索框”，查看需求详情和联动，再刷新核对保存结果。关闭所有临时工作区标签页后约 15 分钟会清理数据，也可在验证页手动关闭。实验室保存的设计属于当前工作区，临时工作区没有原有设计。调试新生成的插件时，还要把插件装入测试应用，验证页不会自动执行上传的代码。

在「设计」选择项目管理示例，试着用搜索框定位节点，再切换大纲。生成的 ZIP 中，`design.json` 是可以再次导入的布局，`web/layout.mjs` 是运行时使用的布局，手写的查询和事件处理放在 `web/connect.mjs`。首次安装后，更新设计时只替换两个布局文件。声明业务数据和函数时仍要按插件规范修改 `plugin.json`。

例如将生成的 `demo.project` 解压为 `plugins/demo-project/`，在目标示例的 `app.json` 中保留 `plugins`，在同一层添加 `"extraPlugins": ["demo-project"]`。重启后从「全部应用」打开。自定义插件使用自己的编号前缀，避开 `official.`、`study.`、`system.`。安装与打包读取同一份配置。

## 增加一个组件

在平台的 web/components 下给公开组件建一个英文短名目录。新组件的入口和样式放在该目录，兼容旧入口时由 component.json 指向实际平台文件。参考 search-box 的 component.json 填写版本、用途、参数、事件和所需服务。可容纳其他组件的位置写入 slots，列明允许放入的组件编号。设计器只保存数据。调整参数含义或移除参数时先升级版本并写迁移说明。

说明书写在同目录 README.md，至少包含接入、分工和验证。examples.mjs 导出的 mount 必须调用真实实现。样例收到容器、参数、插槽、事件函数和中止信号。返回带 dispose 的对象，在关闭前清理浮层和监听器。新增行为配套交互测试。运行 python tooling/build_component_catalog.py 更新实验室目录和帮助，再运行 python tooling/validate.py。自动生成的使用者根据源码导入链推导，动态加载和间接组合还需浏览器核对。

## 操作菜单

在按钮旁列出一组命令。

### 操作菜单 · 接入

通过 items 提供命令编号、名称、禁用状态。直接使用 chooseWorkbenchAction 时指定弹出位置 anchor。

### 操作菜单 · 分工

返回命令编号，插件执行该命令。选择数据值请使用下拉框。

### 操作菜单 · 验证

用上下键和回车选择。点外部关闭，焦点回到原按钮。

组件编号为 `wb.action-menu`，版本为 1.0.0。入口见 `platform/web/components/actionMenu.mjs`。

可监听的事件有 `action`。

### 操作菜单 · 参数

- 按钮名称 `label`，默认值为 `更多操作`。

导入此文件的入口包括 study.calendar、study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.action-menu', container, {
    props: {"label": "更多操作"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 文章打印预览

将正文排版成独立打印页面，自动移除按钮和查找标记。

### 文章打印预览 · 接入

用 buildArticlePrintDocument(article, {title}) 生成打印页面。实验室只显示预览，点预览按钮可重新排版。

### 文章打印预览 · 分工

打印样式和安全处理由公共函数提供。应用中由用户确认打印时再调用 printArticle。

### 文章打印预览 · 验证

先修改文字，再点更新预览。核对正文保留且编辑按钮没有进入预览。

组件编号为 `wb.article-print`，版本为 1.0.0。入口见 `platform/web/components/articlePrint.mjs`。

可监听的事件有 `preview`。

### 文章打印预览 · 参数

- 段落文字 `text`，默认值为 `选择要验收的范围，记录实际结果。`。

导入此文件的入口包括 study.mindmap。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.article-print', container, {
    props: {"text": "选择要验收的范围，记录实际结果。"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 正文查找

在当前文章中高亮关键词并在命中位置之间跳转。

### 正文查找 · 接入

把查找按钮作为 anchor，滚动区作为 body，target 返回要搜索的正文。点击按钮打开查找框。

### 正文查找 · 分工

createArticleSearch 只标记当前正文，调用方负责加载文档和调用 dispose。正文重绘后可调用 refresh。

### 正文查找 · 验证

输入“组件”，按回车或 Shift 加回车切换位置。关闭后原文保持不变。

组件编号为 `wb.article-search`，版本为 1.0.0。入口见 `platform/web/components/articleTools.mjs`。

可监听的事件有 `open`。

### 正文查找 · 参数

- 示例文字 `text`，默认值为 `第一节介绍组件，第二节讲组件如何配合。`。

导入此文件的入口包括 study.mindmap。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.article-search', container, {
    props: {"text": "第一节介绍组件，第二节讲组件如何配合。"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 图标按钮

触发一次动作，例如新建、返回或打开帮助。

### 图标按钮 · 接入

调用 actionButton，传入 label、icon 和 run。工具栏通常只显示图标，表单主按钮同时显示文字。

### 图标按钮 · 分工

组件为图标加上可读名称并提供点击事件。保存期间由插件禁用按钮，失败时恢复。

### 图标按钮 · 验证

用键盘聚焦并按回车。禁用后点击无响应，切换主题时图标仍然可见。

组件编号为 `wb.button`，版本为 1.0.0。入口见 `platform/web/components/button/index.mjs`。

可监听的事件有 `click`。

### 图标按钮 · 参数

- 名称 `label`，默认值为 `新建`。
- 图标 `icon`，默认值为 `plus`。
- 显示文字 `showLabel`，默认值为 `True`。
- 禁用 `disabled`，默认值为 `False`。

导入此文件的入口包括 study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.button', container, {
    props: {"label": "新建", "icon": "plus", "showLabel": true, "disabled": false},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 确认对话框

在有影响的操作前说明范围和后果。

### 确认对话框 · 接入

传入标题和消息。业务代码使用 confirmWorkbenchAction 并等待结果。

### 确认对话框 · 分工

仅在用户确认后调用插件自己的操作，取消、销毁和 Escape 都应保持原状。

### 确认对话框 · 验证

打开、取消、再次打开并确认，检查事件值分别为 false 和 true。

组件编号为 `wb.dialog`，版本为 1.0.0。入口见 `platform/web/components/dialogs.mjs`。

可监听的事件有 `confirm`。

### 确认对话框 · 参数

- 标题 `title`，默认值为 `删除示例`。
- 说明 `message`，默认值为 `仅演示确认流程，不会修改数据。`。
- 危险操作 `danger`，默认值为 `True`。

导入此文件的入口包括 official.component-lab、official.mermaid-designer、official.plugin-manager、official.sqlite-triggers、study.metrics、study.mindmap、study.requirements、study.review、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.dialog', container, {
    props: {"title": "删除示例", "message": "仅演示确认流程，不会修改数据。", "danger": true},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 文档标签

用于在同一个窗格中打开多份内容。点标题切换文档，将一张标签拖到另一张上可以互换位置。点关闭图标，或让标签获得焦点后按 Escape 关闭。

### 文档标签 · 接入

从 `documentWorkspace.mjs` 引入 `createDocumentTab`。传入文档标题 `title`、图标 `icon`、切换回调 `onActivate` 和关闭回调 `onClose`。将返回的 `element` 放进标签栏。改名后用 `setTitle` 更新标题，切换文档时对各标签调用 `setActive`。

### 文档标签 · 分工

标签提供点击、关闭和拖动起点。插件负责展示正文、处理落点、在关闭前询问是否保存草稿。确定关闭后调用 `dispose`。不需要拖动时把 `draggable` 设为 `false`。

### 文档标签 · 验证

切换到「验收步骤」，拖动标签换位，确认正文仍对应选中项。关闭它后应显示另一篇正文。关闭全部标签后点「重置示例」恢复两篇文档。

组件编号为 `wb.document-workspace`，版本为 1.0.0。入口见 `platform/web/components/documentWorkspace.mjs`。

可监听的事件有 `activate`、`close`、`move`。

### 文档标签 · 参数

- 第一篇标题 `title`，默认值为 `需求说明`。

导入此文件的入口包括 official.mermaid-designer、study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.document-workspace', container, {
    props: {"title": "需求说明"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 拖动反馈

提供跟随指针移动的预览。

### 拖动反馈 · 接入

开始拖动时传入 source 和 content，移动时把指针事件传给 move。

### 拖动反馈 · 分工

反馈层只提供视觉预览，落点由插件手势和宿主连接检查。销毁时清理预览。

### 拖动反馈 · 验证

按住移动到边缘后松开，检查预览消失。

组件编号为 `wb.drag-feedback`，版本为 1.0.0。入口见 `platform/web/components/dragFeedback.mjs`。

可监听的事件有 `start`、`end`。

### 拖动反馈 · 参数

- 拖动内容 `label`，默认值为 `拖动这个按钮`。

导入此文件的入口包括 official.mermaid-designer、study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.drag-feedback', container, {
    props: {"label": "拖动这个按钮"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 拖动手柄

六个圆点提示用户可以在这里按住拖动。工作台窗格和工具组都可以使用同一个标记。

### 拖动手柄 · 接入

先创建按钮并设置可读的名称，例如“移动窗格”。调用一次 `appendDragGrip(button)`，加载 `dragGrip.css`。圆点跟随按钮文字颜色，键盘聚焦时会显示轮廓。

### 拖动手柄 · 分工

组件只画手柄。插件负责确定可移动的范围、拖动和键盘操作。要调整列表顺序，可配合列表排序组件。样例把移动限制在滑轨内，`change` 事件给出位置百分比，工作台布局保持原样。

### 拖动手柄 · 验证

按住手柄左右拖动，放开后查看位置。拖动中按 Escape 应恢复原位。也可以聚焦后使用左右方向键微调，用 Home 和 End 移到两端。

组件编号为 `wb.drag-grip`，版本为 1.0.0。入口见 `platform/web/components/dragGrip.mjs`。

可监听的事件有 `change`。

### 拖动手柄 · 参数

- 初始位置百分比 `position`，默认值为 `25`。

导入此文件的入口包括 工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.drag-grip', container, {
    props: {"position": 25},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 单选下拉框

从固定值中选择一个。选项很多时优先使用搜索选择。

### 单选下拉框 · 接入

提供 items 数组，id 作为实际值，label 用于显示。直接使用 createChoiceDropdown 时传入 value 和 label 组成的 options。

### 单选下拉框 · 分工

组件控制展开、键盘焦点和浮层位置。插件接到 change 后执行选择，保存失败时恢复原值。表和视图选择可用 renderTableChoices。

### 单选下拉框 · 验证

在底部和窄窗里打开，检查选项可见并能通过 Escape 取消。

组件编号为 `wb.dropdown`，版本为 1.0.0。入口见 `platform/web/components/dropdown/index.mjs`。

可监听的事件有 `change`。

### 单选下拉框 · 参数

- 控件名称 `label`，默认值为 `选择项目`。

导入此文件的入口包括 official.table-print、study.pomodoro、study.stopwatch、study.table-grid。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.dropdown', container, {
    props: {"label": "选择项目"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 放大编辑

在小窗格填写长段文字时，可以放大输入框，写完再回到原位置。

### 放大编辑 · 接入

先把多行输入框放到页面中，再调用 `enhanceExpandableTextarea(input, {title})`。如果编辑区还有预览和工具栏，可用 `createEditorExpansion` 把整个编辑区作为 `element`，并传入输入框 `input` 和放大按钮 `trigger`。

### 放大编辑 · 分工

两种尺寸使用同一个输入框。插件负责校验和保存，关闭窗格时调用返回对象的 `dispose()`。样例的 `expanded` 事件表示是否已放大，`input` 只报告文字长度。重置示例会丢弃草稿。

### 放大编辑 · 验证

选中几个字，点击右下角放大。确认选区仍在，修改内容后按 Escape 返回。再试一次左上角的返回按钮，检查两次输入都保留。

组件编号为 `wb.editor-expansion`，版本为 1.0.0。入口见 `platform/web/components/editorExpansion.mjs`。

可监听的事件有 `expanded`、`input`。

### 放大编辑 · 参数

- 编辑页标题 `title`，默认值为 `讨论记录`。
- 初始草稿 `text`，默认值为 `选中这行中的几个字，再点右下角的放大按钮。`。

导入此文件的入口包括 study.mindmap。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.editor-expansion', container, {
    props: {"title": "讨论记录", "text": "选中这行中的几个字，再点右下角的放大按钮。"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 展开工具组

在资料卡片或窗格上按需展开一排操作。

### 展开工具组 · 接入

将 trigger 按钮和 content 操作区交给 createExpandableToolbar。

### 展开工具组 · 分工

操作区在收起时保留挂载。插件在关闭卡片或退出时调用 dispose。

### 展开工具组 · 验证

点齿轮展开，触发复制事件，按 Escape 关闭。

组件编号为 `wb.expandable-toolbar`，版本为 1.0.0。入口见 `platform/web/components/expandableToolbar.mjs`。

可监听的事件有 `copy`。

导入此文件的入口包括 official.system-theme、study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.expandable-toolbar', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 图表拖放

把图表拖到正文编辑区，接收一份可以继续修改的图表源码。

### 图表拖放 · 接入

在按钮上调用 `bindMermaidDrag(handle, getDocument)`。拖动开始时，`getDocument` 返回图表的 `title` 和 `source`。在接收区域调用 `bindMermaidDrop(target, {receive})`。关闭窗格时分别调用两次绑定返回的清理函数。

### 图表拖放 · 分工

组件传递拖动时的副本。接收方决定把它放到哪里。样例用 `mermaidFence` 包成 Markdown 代码块，只在下面显示，原图和工作区都保持原样。

### 图表拖放 · 验证

把“发布流程”按钮拖进虚线框，检查代码块和 `receive` 事件。重置后聚焦按钮并按回车，应看到同一份内容。

组件编号为 `wb.mermaid-bridge`，版本为 1.0.0。入口见 `platform/web/components/mermaidBridge.mjs`。

可监听的事件有 `receive`。

导入此文件的入口包括 official.mermaid-designer。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.mermaid-bridge', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## Mermaid 图表

渲染流程图文本，供设计器和 Markdown 共用。

### Mermaid 图表 · 接入

使用 source 传入 Mermaid 文本。需要持续更新时在 createMermaidPreview 返回的句柄上调用 setSource。

### Mermaid 图表 · 分工

组件只渲染用户提供的文本，图表资料的保存与权限归插件。

### Mermaid 图表 · 验证

修改节点标题并验证图形更新。输入错误时显示原因，重新输入后能继续预览。

组件编号为 `wb.mermaid-renderer`，版本为 1.0.0。入口见 `platform/web/components/mermaidRenderer.mjs`。

可监听的事件有 `error`。

### Mermaid 图表 · 参数

- 图表内容 `source`，默认值为 `graph LR; A[需求] --> B[实现]; B --> C[验证]`。

导入此文件的入口包括 official.mermaid-designer。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.mermaid-renderer', container, {
    props: {"source": "graph LR; A[需求] --> B[实现]; B --> C[验证]"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 图表存储

保存一份图表源码，继续编辑后可以恢复上次保存的内容。

### 图表存储 · 接入

把插件获准使用的文件服务传给 `createMermaidStore(files)`。先调用 `load()`，再用 `save(document, base)` 保存。新建时 `base` 为空，修改时传上次读到的原件。删除时把原件传给 `remove`。

### 图表存储 · 分工

组件检查版本，遇到其他窗格改过的图表会报告冲突。插件应保留草稿并提醒用户重新读取。样例传入内存读写函数，每次挂载都有独立副本，重置后清空。

### 图表存储 · 验证

点击“保存副本”，修改源码后点“重新读取”，应恢复原内容。再点“删除副本”和“重新读取”，应提示暂无副本并保留草稿。

组件编号为 `wb.mermaid-store`，版本为 1.0.0。入口见 `platform/web/components/mermaidStore.mjs`。

可监听的事件有 `save`、`load`、`remove`、`error`。

导入此文件的入口包括 official.mermaid-designer。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.mermaid-store', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 图表放大查看

看不清流程图时，可以放大、平移，关闭后原图保持原样。

### 图表放大查看 · 接入

图表渲染完成后，把包含 `.study-mermaid-svg` 的容器传给 `openMermaidViewer(figure)`。每个容器放一张图。关闭窗格时调用它返回的关闭函数。

### 图表放大查看 · 分工

查看器复制已经画好的图，只调整副本的位置和大小。插件负责提供原图。样例点击放大时发出 `open` 事件。

### 图表放大查看 · 验证

点击“放大查看”，用滚轮缩放，拖动图表，再点“适应窗口”。按 Escape 退出，核对原图位置和大小。

组件编号为 `wb.mermaid-viewer`，版本为 1.0.0。入口见 `platform/web/components/mermaidViewer.mjs`。

可监听的事件有 `open`。

导入此文件的入口包括 official.mermaid-designer。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.mermaid-viewer', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 指标栏

### 指标栏 · 接入

在工作台引入 `/platform/web/components/metricsPanel.mjs` 的 `renderMetricsPanel`。给容器加上 `wb-plugin-content`，设置可用高度。调用 `await renderMetricsPanel(panel, {api, postApi, pluginId, instanceId})`。关闭时调用 `panel.dispose()`。

### 指标栏 · 分工

组件按窗格尺寸排列数值卡片，负责设置对话框。正式接入可参考 `plugins/official/metrics/web/main.mjs`。插件通过 api 提供指标定义、当前配置和数值，通过 postApi 预览和保存。查询权限由指标插件及宿主检查。

实验室的接入代码使用内存样例，只识别 `SELECT 12` 这样的数字示例。你输入的语句不会发给服务器，也不会在本地执行。

### 指标栏 · 验证

点右上角齿轮，再点「待讨论」卡片的设置。把只读 SQL 改为 `SELECT 12`，点预览并保存。卡片应显示 12。取消勾选「显示在指标栏」后保存，卡片会隐藏。点击「重置示例」，卡片会重新出现并恢复到 6。

组件编号为 `wb.metrics-panel`，版本为 1.0.0。入口见 `platform/web/components/metricsPanel.mjs`。

可监听的事件有 `preview`、`save`、`remove`。

接入业务时可能用到 metrics.read、metrics.definitions、metrics.dashboard、metrics.preview、metrics.saveDefinition、metrics.deleteDefinition、metrics.saveDashboard。

导入此文件的入口包括 study.metrics。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.metrics-panel', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 视图胶囊

在同一份内容的互斥视图之间切换。

### 视图胶囊 · 接入

将胶囊放到工作区工具栏右侧。items 每一项提供 id、label、icon。选择后调用 setActive 同步选中项。

### 视图胶囊 · 分工

插件按 change 中的模式编号切换视图，保留原记录和选中位置。可独立开关的联动、筛选放在中间操作区。

### 视图胶囊 · 验证

切换树图与大纲，检查仅一个模式高亮。用方向键切换，再缩窄窗格。

组件编号为 `wb.mode-capsule`，版本为 1.0.0。入口见 `platform/web/components/documentWorkspace.mjs`。

可监听的事件有 `change`。

### 视图胶囊 · 参数

- 起始模式 `active`，默认值为 `graph`。

导入此文件的入口包括 official.mermaid-designer、study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.mode-capsule', container, {
    props: {"active": "graph"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 资料卡片与列表

查找、打开、拖动资料，或在齿轮菜单导出。

### 资料卡片与列表 · 接入

传入 items。要自定义卡片动作，调用 createLibrary 并提供 actions、buttons 和 onOpen。多个列表使用不同的 storageKey。

### 资料卡片与列表 · 分工

卡片列表只保存浏览顺序。资料创建、删除或导出由插件按所选编号执行。

### 资料卡片与列表 · 验证

从搜索打开卡片，再拖动手柄调整顺序。展开齿轮后应只操作当前资料。

组件编号为 `wb.plan-card-list`，版本为 1.0.0。入口见 `platform/web/components/plan-library/index.mjs`。

可监听的事件有 `open`、`create`、`export`。

### 资料卡片与列表 · 参数

- 列表标题 `title`，默认值为 `项目`。

导入此文件的入口包括 study.mindmap、study.requirements。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.plan-card-list', container, {
    props: {"title": "项目"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 关联标签

用可读的名称、数值和颜色显示记录关联。

### 关联标签 · 接入

传入名称、数量和主题色含义。需要联动明细时用 relationLoader 对接当前插件的模块。

### 关联标签 · 分工

任务、计时、需求等摘要由宿主限定查询范围，组件负责显示。普通浏览不加载摘要。未开始的计时没有正式关联，来源被删或不可用时显示原因。

### 关联标签 · 验证

试用不同颜色组合。开启联动后点击标签，核对已保存记录的标题和时长。

组件编号为 `wb.relation-badge`，版本为 1.0.0。入口见 `platform/web/components/relation-badge/index.mjs`。

可监听的事件有 `inspect`。

### 关联标签 · 参数

- 类别 `label`，默认值为 `任务`。
- 数量 `count`，默认值为 `3`。
- 颜色含义 `tone`，默认值为 `accent`。

导入此文件的入口包括 study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.relation-badge', container, {
    props: {"label": "任务", "count": 3, "tone": "accent"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 资料合并预览

用两份同名需求体验先比较版本、再确认合并的过程。

### 资料合并预览 · 接入

点击“填入示例文件”，再预览，选择版本并重新预览，最后确认。mountRepositoryBundlePanel 接收 request 和 refreshPanes，按 scope 限制操作范围。

### 资料合并预览 · 分工

实验室仅模拟一条记录的比较，不会读取或提交工作区。正式合并需要插件和宿主核对范围与预览版本。

### 资料合并预览 · 验证

修改选择后，确认按钮应暂时禁用。重新预览并确认后，在事件中查看采用的版本。

组件编号为 `wb.repository-bundle`，版本为 1.0.0。入口见 `platform/web/components/repositoryBundlePanel.mjs`。

可监听的事件有 `preview`、`import`。

接入业务时可能用到 repository-bundles/preview、repository-bundles/import。

导入此文件的入口包括 study.mindmap、study.repository-bundles、study.requirements。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.repository-bundle', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 窄屏折叠操作组

工具栏空间不足时，把同一组操作收进一个菜单。试试改变预览宽度，观察「复制」「编辑」「导出」三个按钮如何变成「更多操作」。

### 窄屏折叠操作组 · 接入

从 `responsiveActionGroup.mjs` 引入 `createResponsiveActionGroup`。提供组名 `label`、菜单按钮 `trigger` 和操作列表 `actions`。每项包含稳定的 `id`、菜单名称 `label` 和已绑定点击行为的 `button`。把返回的 `element` 放进公共工具栏中间区域。

在工具栏的父容器上设置 `container: wb-tree-tools / inline-size`。宿主样式按这个容器的宽度判断，宽度在 640 CSS 像素及以下时收起操作。要测试展开效果，预览区域本身也需要足够宽。

### 窄屏折叠操作组 · 分工

菜单选中后会触发对应按钮的点击行为。只在按钮上绑定一次业务操作。更新禁用状态后调用 `sync()`，全部禁用时菜单按钮也会禁用。退出窗格时调用 `dispose()` 关闭菜单、移除尺寸监听。

### 窄屏折叠操作组 · 验证

宽窗点「编辑」，窄窗从「更多操作」里选「编辑」，两次都应收到同一个 `edit` 操作。打开菜单后按 Escape 取消，确认没有执行操作。示例只记录选择，不会复制或导出真实文档。

组件编号为 `wb.responsive-action-group`，版本为 1.0.0。入口见 `platform/web/components/responsiveActionGroup.mjs`。

可监听的事件有 `action`。

### 窄屏折叠操作组 · 参数

- 折叠菜单名称 `label`，默认值为 `更多操作`。

导入此文件的入口包括 study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.responsive-action-group', container, {
    props: {"label": "更多操作"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 搜索与自动补全

从当前范围找资料。可用于主题过滤、日历定位、节点查找。

### 搜索与自动补全 · 接入

实验室示例可以传入 items 数组，每项有 id、label 和 description，分别代表编号、标题和位置。直接调用 createSearchBox 时，传入 getOptions(keyword, {signal}) 返回候选数组或异步结果。已有搜索框可用 bindSearchBox 绑定。

### 搜索与自动补全 · 分工

input 仅通知输入。select 返回选中的完整对象。插件按编号定位、筛选或填入，避免同名误选。无候选时显示提示。异步查询只接受最后一次有效响应。

### 搜索与自动补全 · 验证

输入中文，按上下键和回车选择，再试空结果、网络失败和快速切换关键词。关闭窗格时应撤销未完成的查询。

组件编号为 `wb.search-box`，版本为 1.0.0。入口见 `platform/web/components/search-box/index.mjs`。

可监听的事件有 `input`、`select`、`submit`。

接入业务时可能用到 插件只读函数，可选。

### 搜索与自动补全 · 参数

- 提示文字 `placeholder`，默认值为 `搜索项目`。
- 选择后回填标题 `fill`，默认值为 `False`。
- 等待毫秒数 `debounceMs`，默认值为 `150`。

导入此文件的入口包括 official.component-lab、official.plugin-manager、official.system-theme、study.calendar、study.metrics、study.mindmap、study.pomodoro、study.requirements、study.stopwatch、study.table-catalog、study.table-grid、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.search-box', container, {
    props: {"placeholder": "搜索项目", "fill": false, "debounceMs": 150},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 列表排序

拖动时先用虚线标出放手后的位置。想取消时按 Escape。

### 列表排序 · 接入

每项设置唯一且稳定的 `data-sort-id`，在拖动开始时记住编号，结束时清除。调用 `createSortableList({container, axis, getDragId, onCommit})`。用 `vertical` 排纵向列表，`horizontal` 排横向列表，`grid` 排等大的网格。让每一项都能获得键盘焦点。

### 列表排序 · 分工

组件计算新顺序。插件在 `onCommit` 里按 `order` 重新排列并决定是否保存，关闭时调用 `dispose()`。样例只改当前列表，`commit` 事件还给出所移动的 `id` 和紧随其后的 `beforeId`，排在最后时后者为空。

### 列表排序 · 验证

把第一项拖到最后，检查事件中的顺序。聚焦后按 Alt 和上方向键把它移回一位。再拖一次并按 Escape，检查列表顺序保持不变。

组件编号为 `wb.sortable-list`，版本为 1.0.0。入口见 `platform/web/components/sortableList.mjs`。

可监听的事件有 `commit`。

导入此文件的入口包括 study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.sortable-list', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 表导航

在「原始基本表」里找「项目任务」，再到「外观视图」选择「今日任务」。点分组旁的搜索图标，只会在该组里找。把条目拖到「常用」，方便下次直接选取。

### 表导航 · 接入

从 `tableSurface.mjs` 引入 `renderObjectNavigator`。传入导航容器、表和视图清单 `objects`、当前名称 `activeName` 及选择回调 `onSelect`。清单中的 `name` 是实际名称，`name_zh` 是显示名称，`kind` 填 `table` 或 `view`。给每个窗格设置独立的 `storageKey` 保存排序、常用项和折叠状态。

### 表导航 · 分工

正式插件向宿主请求 `schema.list`，只传入已获准展示的对象。用户点选后，插件决定打开表格还是更新当前预览。实验室只用三条本地示例，选择时发送 `select` 事件。卸载时调用容器的 `disposeNavigator` 和 `disposeSidebarSections` 释放监听。

### 表导航 · 验证

搜索「类别」并选择「任务类别」，在「事件」中核对名称。把它加入常用区，再点「重置示例」，确认示例恢复初始状态。

组件编号为 `wb.table-catalog`，版本为 1.0.0。入口见 `platform/web/components/tableSurface.mjs`。

可监听的事件有 `select`。

接入业务时可能用到 schema.list（由表目录插件调用）。

导入此文件的入口包括 study.mindmap、study.table-catalog、study.table-grid。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.table-catalog', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 数据表格

浏览示例记录并按列筛选。

### 数据表格 · 接入

传入 items，或者直接使用 renderObjectGrid 并提供 result.columns 与 result.rows。

### 数据表格 · 分工

组件处理选择和筛选。正式写入由插件检查绑定、锁和版本。打印保持只读。

### 数据表格 · 验证

点击行并观察选择事件。点击列标题设置筛选，再清空。

组件编号为 `wb.table-surface`，版本为 1.0.0。入口见 `platform/web/components/tableSurface.mjs`。

可监听的事件有 `select`、`filter`。

导入此文件的入口包括 study.mindmap、study.table-catalog、study.table-grid。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.table-surface', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 三段工具栏

按导航、当前操作和展示模式组织控件。

### 三段工具栏 · 接入

left 放返回或上一级。center 放新建、编辑、搜索与联动。right 放模式胶囊。直接调用 createToolbar 时传元素数组，设计器会检查每个放置位置。

### 三段工具栏 · 分工

导入本插件的资料放在资料列表右侧。整库迁移从「全部应用」打开「仓库导入导出」。单份导出收进卡片齿轮，分支导出放在节点详情。窄窗将低频操作用 responsiveActionGroup 收纳。

### 三段工具栏 · 验证

缩窄窗格，检查返回和视图切换始终可见。尝试把搜索拖到右侧，设计器应拒绝。

组件编号为 `wb.toolbar`，版本为 1.0.0。入口见 `platform/web/components/toolbar/index.mjs`。

可监听的事件有 `action`、`change`。

导航区域 `left` 可放入 wb.button。

操作区域 `center` 可放入 wb.search-box、wb.button、wb.dropdown、wb.relation-badge。

模式区域 `right` 可放入 wb.mode-capsule。

导入此文件的入口包括 study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.toolbar', container, {
    slots: {center: [document.createTextNode('项目管理')]},
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 树图与大纲

显示可折叠、缩放、查找的节点，适合需求树和思维导图。

### 树图与大纲 · 接入

提供 roots，每项包含 id、title、children 和原始 data。createTreeWorkspace 支持 toolbarActions、decorateNode、renderOutlineDetail 和 loadRelations。treeRows 可将带 parent_id 的行转换为树。

### 树图与大纲 · 分工

查找用 onSelect，真正打开节点用 onOpenNode。插件保留自己的正文、编辑、拖放声明和版本检查。联动只查当前树的直接关联，时间只按会话计算。

### 树图与大纲 · 验证

搜索折叠的子节点。点联动试着筛选任务和番茄，关闭后原有节点和文字恢复。用滚轮缩放或拖动画布，切换大纲后查看同一节点。

组件编号为 `wb.tree-workspace`，版本为 1.0.0。入口见 `platform/web/treeWorkspace.mjs`。

可监听的事件有 `open`。

接入业务时可能用到 references/summary，可选。

### 树图与大纲 · 参数

- 起始视图 `mode`，默认值为 `graph`。

导入此文件的入口包括 study.mindmap、study.requirements、study.tasks、工作台。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.tree-workspace', container, {
    props: {"mode": "graph"},
    emit(name, value) { console.log(name, value); }
  });
}
```

## 万用可视化

### 万用可视化 · 接入

从 `/platform/web/components/universalVisualizerPanel.mjs` 引入 `renderUniversalVisualizerPanel`。在插件内调用 `renderUniversalVisualizerPanel(panel, {...context, fileAssets})`。关闭时调用 `panel.dispose()`。示例在 `plugins/official/universal-visualizer/web/main.mjs`。

### 万用可视化 · 分工

组件按文件类型渲染表格、文章和代码。正式插件从 `createFileAssets({pane: context})` 获取工作台文件服务。宿主负责文件权限和存储。

实验室使用内存文件服务。可以选择或拖入 256 KB 以内的 CSV、Markdown、JSON 和 TXT 文件。文件只在浏览器内预览，不能拖给其他插件。图片和 PDF 需要工作台文件地址，请在正式插件内查看。

### 万用可视化 · 验证

在「选择示例文件」切换三份样例，检查表头、章节标题和 JSON 缩进。再拖入自己的文本文件。事件只显示文件类型。点击「重置示例」会回到进度表。

组件编号为 `wb.universal-visualizer`，版本为 1.0.0。入口见 `platform/web/components/universalVisualizerPanel.mjs`。

可监听的事件有 `preview`。

接入业务时可能用到 files.initialize、files.read、files.upload。

导入此文件的入口包括 official.universal-visualizer。

```javascript
import {mountComponent} from '/platform/web/components/catalog.mjs';

export function mount(container) {
  return mountComponent('wb.universal-visualizer', container, {
    props: {},
    emit(name, value) { console.log(name, value); }
  });
}
```
