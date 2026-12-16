# 0001：基础目录与合同组织

采用spec/platform/plugins/apps/runtimes/examples/docs/tooling/tests/third_party分工。公共后端称backend，区别于构建工具tooling。Schema字段、ID和布局格式保持稳定。

apps/workbench承担最小装配，examples/minimal/hello承担示例业务。平台服务不依赖具体应用的业务规则或默认数据库。

spec/contracts中的37份合同是唯一Schema源。当前运行时只支持明示的示例，不声称通过校验就支持完整v2。

未来格式调整：先写清现有格式的实际问题、候选解决方案，以及已有插件和数据的兼容成本，再讨论决定。尽量先用参数映射或适配器解决个例。决定后同步作者源、模板、错误样例、校验、帮助和升级说明。

来源记录保存上游commit和文件哈希。有意的引用路径适配单独标记，保留真实来源及变更依据。
