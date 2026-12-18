# 指标栏

## 接入

在工作台引入 `/platform/web/components/metricsPanel.mjs` 的 `renderMetricsPanel`。给容器加上 `wb-plugin-content`，设置可用高度。调用 `await renderMetricsPanel(panel, {api, postApi, pluginId, instanceId})`。关闭时调用 `panel.dispose()`。

## 分工

组件按窗格尺寸排列数值卡片，负责设置对话框。正式接入可参考 `plugins/official/metrics/web/main.mjs`。插件通过 api 提供指标定义、当前配置和数值，通过 postApi 预览和保存。查询权限由指标插件及宿主检查。

实验室的接入代码使用内存样例，只识别 `SELECT 12` 这样的数字示例。你输入的语句不会发给服务器，也不会在本地执行。

## 验证

点右上角齿轮，再点「待讨论」卡片的设置。把只读 SQL 改为 `SELECT 12`，点预览并保存。卡片应显示 12。取消勾选「显示在指标栏」后保存，卡片会隐藏。点击「重置示例」，卡片会重新出现并恢复到 6。
