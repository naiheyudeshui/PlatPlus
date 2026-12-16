# 仓库文件结构及规范说明

平台公共能力放在 `platform/`，插件各自放在 `plugins/official/`，可安装的应用放在 `examples/`。格式定义放在 `spec/contracts/`，验证工具放在 `tooling/`，回归用例放在 `tests/`。

在仓库根目录运行 `python tooling/validate_repo.py` 检查入口和依赖。运行 `python tooling/package_plugins.py --help` 查看如何列目录、打包和安装插件。当前仓库规则以源码中的 `REPO_SPEC.md` 为准。
