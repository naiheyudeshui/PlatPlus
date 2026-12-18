# 树图与大纲

显示可折叠、缩放、查找的节点，适合需求树和思维导图。

## 接入

提供 roots，每项包含 id、title、children 和原始 data。createTreeWorkspace 支持 toolbarActions、decorateNode、renderOutlineDetail 和 loadRelations。treeRows 可将带 parent_id 的行转换为树。

## 分工

查找用 onSelect，真正打开节点用 onOpenNode。插件保留自己的正文、编辑、拖放声明和版本检查。联动只查当前树的直接关联，时间只按会话计算。

## 验证

搜索折叠的子节点。点联动试着筛选任务和番茄，关闭后原有节点和文字恢复。用滚轮缩放或拖动画布，切换大纲后查看同一节点。
