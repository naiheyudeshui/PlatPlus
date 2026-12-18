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
