# 开发插件交互

以任务卡拖到日历为例。任务清单声明 `taskCard`，日历清单声明 `timeGrid` 和在时间格上可用的函数。用户在「数据与连接」里启用连接后，宿主才会执行这条拖放。可以直接查看两份正式清单。[任务清单](../plugins/official/tasks/plugin.json) · [日历清单](../plugins/official/calendar/plugin.json)

## 清单、界面和执行

1. 在 `tables` 声明函数所需的抽象表。在装配或改绑时，宿主将它映射到具体表。日历可以绑定到任务插件的任务表，使两个界面显示同一条记录。
2. 在 `functions` 声明参数和读写范围。按钮用宿主提供的调用入口执行函数。拖放也能执行该函数，并从来源和落点取参数。
3. 在 `modules` 声明可参与交互的界面模块。在任务卡上写 `data-pp-module="taskCard"` 和 `data-pp-key="T42"`。时间格可以只有模块名，前端通过 `slot(module, resolver)` 根据指针位置提供时间。
4. 松开鼠标后，宿主前端把两个模块、记录键和落点参数发送至 `POST /api/v2/gesture`。服务端找到已启用的连接，检查函数、绑定和访问范围，再执行写入并记录来源。连接如果返回预填内容，则将内容交给目标窗格。番茄钟在这一步显示任务，用户点击开始后才创建计时会话。

[清单规范](../spec/contracts/platplus-plugin-v2.schema.json) · [拖放与模块登记](decisions/0017-module-registry-and-same-module-drags.md) · [交互预设](../apps/workbench/interactions-v2.json)

## 帮助和测试

在 `docs/manual.json` 把界面的模块或控件指向对应的 Markdown 章节。控件用 `data-pp-op` 标明函数。开发时从工作台帮助入口打开对应章节，再用临时工作区测实际交互。[任务手册清单](../plugins/official/tasks/docs/manual.json)

运行 `python tooling/official_browser.py`，用 Edge 验证日历排期、计时预填和导图拖放。修改参数、绑定或写入范围时，同时检查旧版本冲突与权限拒绝。[开发指南](development.md#校验与测试)
