# 从点击「新增任务」到写入数据库

以在任务列表输入「写周报」为例。插件清单的公开操作叫 `study.tasks:task.create`，网页按钮也用 `task.create` 标出。宿主通过这个名字找到调用和帮助对应的入口。[操作索引](../dev-manual/task-create.md) · [查找需求](../../docs/requirements-migration.md)

## 浏览器发送什么

1. 任务窗格读取输入框，去掉首尾空白。如果当前按类别筛选，也带上所选类别。空着标题点加号时，界面打开编辑表单。表单点「保存」时也调用 `task.create`。
2. 任务插件把表单内容放进 `args.values`，再调用宿主提供的 `context.call`。宿主把插件 ID、函数名、参数和本次写入的 `requestId` 一起发给 `POST /api/v2/call`。[输入框与提交代码](../../platform/web/study/studyTaskWorkspace.mjs) · [窗格调用入口](../../apps/workbench/app.mjs)

## 宿主和插件分别做什么

宿主先找到已安装的任务插件。它按清单检查参数，从当前绑定找到 `tasks` 等抽象表对应的实际表和字段，再按函数声明设置数据库的读写范围。这里声明的写入是 `tasks:insert`，表示可以新增任务行。任务清单同时列出读取的抽象表，供业务函数校验类别和组织返回值。[清单](../../plugins/official/tasks/plugin.json) · [宿主执行入口](../../platform/backend/plugin_host.py) · [插件模型决策](../decisions/0016-plugin-model-v2.md)

业务函数检查标题、时间、类别和可选的父任务，生成任务编号，然后通过 `ctx.table("tasks").insert(values)` 写入。假如这个工作区把 `tasks` 绑到了已有任务表，宿主会将字段映射到那张表。数据库执行适用的守卫和回写规则。写入成功后，宿主记录操作并返回 `value.item`。校验失败时，事务回滚，页面显示原因。用相同的请求编号和参数重试已成功的调用，会返回原结果。[任务后端](../../plugins/official/tasks/backend/tasks.py) · [任务回归](../../tests/test_pilot_tasks_calendar.py)

浏览器拿到新任务，重新读取列表。用户可以从「新增任务帮助」打开操作说明。Agent 可以按同一个操作标识查请求格式和前置条件。[用户说明](../../plugins/official/tasks/docs/add.md) · [Agent 调用说明](../../plugins/official/tasks/docs/agent-actions.json)
