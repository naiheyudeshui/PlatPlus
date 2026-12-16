# 新增任务开发索引

由 `python tooling/build_dev_manual.py` 自动生成，请修改源码注释后重新生成。

`study.tasks:task.create` 对应需求 `REQ-DEV-001` 与 `REQ-HELP-001`。[查找需求](../requirements-migration.md) · [从按钮到数据库](../architecture/task-create.md)

## 公开契约

调用入口为 `POST /api/v2/call`。清单的读取范围是 `tasks.*`, `categories.*`, `tags.*`, `taskTags.*`, `dependencies.*`, `occurrences.*`, `dictionaryOrder.*`，写入范围是 `tasks:insert`。这些名字由宿主解析到工作区里的实际表。[清单中的函数](../../plugins/official/tasks/plugin.json#L975) · [Agent 调用说明和参数](../../plugins/official/tasks/docs/agent-actions.json)

## 前端适配

`tasksApi(call)` [浏览器入口](../../plugins/official/tasks/web/main.mjs#L38)

把任务窗格发出的命令交给宿主（REQ-DEV-001）。
新增任务时传入 values 和可选的 parent_id，返回宿主调用结果。保存失败交回界面提示。
@param {Function} call 宿主为当前窗格提供的插件函数调用入口。
@returns {Function} 供任务面板调用的请求函数。

## 业务函数

`create(ctx)` [后端实现](../../plugins/official/tasks/backend/tasks.py#L126)

新增一条任务（REQ-DEV-001）。

输入为 ctx.args["values"] 和可选的 parent_id。标题必填，去掉首尾空白后保存。
将任务写到 Context 绑定的 tasks 表，排在同级任务之后，返回包含 item 的字典。
标题、类别、时间或父任务不符合规则时，调用失败。

## 验证

现有回归用例通过宿主新增父任务和子任务，检查父子关联和列表结果。[任务回归](../../tests/test_pilot_tasks_calendar.py#L94) · [用户说明](../../plugins/official/tasks/docs/add.md)
