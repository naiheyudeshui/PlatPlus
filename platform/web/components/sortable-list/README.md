# 列表排序

拖动时先用虚线标出放手后的位置。想取消时按 Escape。

## 接入

每项设置唯一且稳定的 `data-sort-id`，在拖动开始时记住编号，结束时清除。调用 `createSortableList({container, axis, getDragId, onCommit})`。用 `vertical` 排纵向列表，`horizontal` 排横向列表，`grid` 排等大的网格。让每一项都能获得键盘焦点。

## 分工

组件计算新顺序。插件在 `onCommit` 里按 `order` 重新排列并决定是否保存，关闭时调用 `dispose()`。样例只改当前列表，`commit` 事件还给出所移动的 `id` 和紧随其后的 `beforeId`，排在最后时后者为空。

## 验证

把第一项拖到最后，检查事件中的顺序。聚焦后按 Alt 和上方向键把它移回一位。再拖一次并按 Escape，检查列表顺序保持不变。
