# 外部依赖与来源

此目录保存相关代码、资源的来源与许可信息，也用于需要随包提供的外部源码、字体和媒体。

Python运行依赖通过requirements.txt和requirements-lock.txt记录；前端测试依赖通过package.json/package-lock.json记录，安装目录不提交。它们不因为未复制进本目录就不算第三方依赖。

相关代码来源及文件哈希见 [source-lock.json](source-lock.json)。这份机器记录保留真实上游标识，供校验和溯源使用。项目整体许可证尚待决定；新增第三方代码或媒体时，按其实际许可记录和分发。

Markdown 渲染、净化与高亮依赖的许可随各自的 `vendor/` 目录保留。Mermaid 和公共净化组件的许可位于 `platform/web/vendor/`。官方插件适配记录包含上游基准提交、源文件和目标文件哈希，以及来源文件是否包含工作树修改。
