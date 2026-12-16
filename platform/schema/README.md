# 平台数据库结构

只收纳平台自身的SQL结构和升级脚本。插件自有数据库的创建与升级归插件，应用业务结构归应用。当前最小工作台无数据库，不需要建表脚本。

`requirements-exchange-preview.sql` 定义单棵需求树 SQL 交换预览中的两张表，由 `tooling/requirements_sql.py` 使用。工作台启动时不运行这份 SQL。[预览命令](../../docs/requirements-migration.md#导入旧需求树)
