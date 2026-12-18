# 万用可视化

## 接入

从 `/platform/web/components/universalVisualizerPanel.mjs` 引入 `renderUniversalVisualizerPanel`。在插件内调用 `renderUniversalVisualizerPanel(panel, {...context, fileAssets})`。关闭时调用 `panel.dispose()`。示例在 `plugins/official/universal-visualizer/web/main.mjs`。

## 分工

组件按文件类型渲染表格、文章和代码。正式插件从 `createFileAssets({pane: context})` 获取工作台文件服务。宿主负责文件权限和存储。

实验室使用内存文件服务。可以选择或拖入 256 KB 以内的 CSV、Markdown、JSON 和 TXT 文件。文件只在浏览器内预览，不能拖给其他插件。图片和 PDF 需要工作台文件地址，请在正式插件内查看。

## 验证

在「选择示例文件」切换三份样例，检查表头、章节标题和 JSON 缩进。再拖入自己的文本文件。事件只显示文件类型。点击「重置示例」会回到进度表。
