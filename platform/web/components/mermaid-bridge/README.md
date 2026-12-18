# 图表拖放

把图表拖到正文编辑区，接收一份可以继续修改的图表源码。

## 接入

在按钮上调用 `bindMermaidDrag(handle, getDocument)`。拖动开始时，`getDocument` 返回图表的 `title` 和 `source`。在接收区域调用 `bindMermaidDrop(target, {receive})`。关闭窗格时分别调用两次绑定返回的清理函数。

## 分工

组件传递拖动时的副本。接收方决定把它放到哪里。样例用 `mermaidFence` 包成 Markdown 代码块，只在下面显示，原图和工作区都保持原样。

## 验证

把“发布流程”按钮拖进虚线框，检查代码块和 `receive` 事件。重置后聚焦按钮并按回车，应看到同一份内容。
