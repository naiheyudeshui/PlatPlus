# Mermaid 图表

渲染流程图文本，供设计器和 Markdown 共用。

## 接入

使用 source 传入 Mermaid 文本。需要持续更新时在 createMermaidPreview 返回的句柄上调用 setSource。

## 分工

组件只渲染用户提供的文本，图表资料的保存与权限归插件。

## 验证

修改节点标题并验证图形更新。输入错误时显示原因，重新输入后能继续预览。
