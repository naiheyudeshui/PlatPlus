# 开发手册工具调研

先试「新增任务」这一条路径。读者从表单出发，能找到 `study.tasks:task.create` 的声明、HTTP 调用、后端 `tasks.create(ctx)`、实际写入和回归用例。页面由架构说明和源码索引组成。源码索引负责链接签名、参数和注释，架构说明负责解释任务表为什么能换成工作区绑定的表。[任务清单](../../plugins/official/tasks/plugin.json) · [新增任务实现](../../plugins/official/tasks/backend/tasks.py) · [回归用例](../../tests/test_pilot_tasks_calendar.py)

## 写作流程

Anthropic 的 `doc-coauthoring` 提供三个环节。收集代码和读者背景，围绕一个完整流程写说明，再请只有手册的读者按它找到入口、写入位置和测试。Diátaxis 把面向任务的操作指南、解释架构的文章和参数参考分开，适合当前已经约定的开发手册与用户帮助分工。[doc-coauthoring](https://github.com/anthropics/skills/tree/main/skills/doc-coauthoring) · [Diátaxis](https://diataxis.fr/)

## 从源代码生成索引

- **Python 用 Griffe 做试点。** 它可以静态读取语法树，抽取函数签名、行号和 docstring。已在临时环境用 `griffe==2.4.1` 找到 `tasks.create(ctx)`，也确认当前函数缺少 docstring。需要网站导航时，再用 MkDocs 和 mkdocstrings 展示同一批内容。[Griffe](https://github.com/mkdocstrings/griffe) · [mkdocstrings-python](https://mkdocstrings.github.io/python/)
- **JavaScript 用 JSDoc 做试点。** `jsdoc -X` 可以输出结构化 JSON。用 `jsdoc@4.0.5` 实测，配置 `source.includePattern` 匹配 `.mjs` 后，可以找到前端的 `tasksApi`，并看到该函数目前没有 JSDoc。TypeDoc 适合将来需要类型模型时再比较。[JSDoc 命令行](https://jsdoc.app/about-commandline) · [TypeDoc](https://typedoc.org/)
- **Sphinx 适用于更完整的参考文档站。** `autodoc` 会导入目标模块，配置时得考虑本仓库的插件加载路径和导入副作用。第一轮的源码索引先采用静态提取。[Sphinx autodoc](https://www.sphinx-doc.org/en/master/usage/extensions/autodoc.html)

第一个操作使用 Python 标准库读取 `create` 的签名和 Docstring，从任务适配器读取 `tasksApi` 的签名和 JSDoc。生成器复用宿主读取清单和参数的逻辑，当前范围是 `task.create`。运行 `python tooling/build_dev_manual.py --check` 可以检查参数或注释更新后生成物是否同步。[生成的开发索引](../dev-manual/task-create.md)
