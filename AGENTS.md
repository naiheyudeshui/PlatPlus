# PlatPlus 开发入口

- 修改前检查 Git 状态，保留已有修改。按仓库规范确认目录职责、运行数据边界和发布规则。[仓库规范](REPO_SPEC.md)
- 插件采用 `platplus/2`。改动契约时同步规范、校验、样例和帮助。更新受锁文件时记录适配原因。[开发指南](docs/development.md)
- 从仓库管理平台读取当前需求，使用和用户相同的工作区。按编号查询用 `tooling/requirements_cli.py --workbench http://127.0.0.1:18843 show Q编号 --latest`。提交前核对版本。[需求插件手册](plugins/official/requirements/docs/use.md) · [需求阶段与回收规则](docs/requirements-spec.md#需求状态和回收规则)
- 运行 `python tooling/validate.py`、`python -m unittest discover -s tests` 和 `npm test`。浏览器验收见开发指南。
