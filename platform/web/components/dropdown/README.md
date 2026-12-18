# 单选下拉框

从固定值中选择一个。选项很多时优先使用搜索选择。

## 接入

提供 items 数组，id 作为实际值，label 用于显示。直接使用 createChoiceDropdown 时传入 value 和 label 组成的 options。

## 分工

组件控制展开、键盘焦点和浮层位置。插件接到 change 后执行选择，保存失败时恢复原值。表和视图选择可用 renderTableChoices。

## 验证

在底部和窄窗里打开，检查选项可见并能通过 Escape 取消。
