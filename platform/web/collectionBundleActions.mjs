import { createFileAssets } from "./fileAssets.mjs";
import { createRequestId } from "./requestId.mjs";

export const COLLECTION_ADAPTER = "host.owned-collection/v1";

export function createCollectionBundleActions({
  files = createFileAssets(), document = globalThis.document, confirm,
} = {}) {
  const win = document.defaultView;
  // A network failure may follow a committed import. Retrying the same selected
  // file must reuse the request identity, including when the picker is reopened.
  const requests = new Map();
  const migrations = new Map();
  const fileKey = file => JSON.stringify([file.name, file.size, file.lastModified]);
  async function ready() {
    if ((await files.status()).initialized) return true;
    if (!await confirm({ title: "启用当前资料库的文件存储？", message: "方案与附件备份使用当前连接的资料库。启用后会在该服务的数据目录中建立文件索引和托管空间。", confirmLabel: "启用文件存储", danger: false })) return false;
    await files.initialize();
    return true;
  }
  return {
    ensureReady: ready,
    async migrateCurrent(config, { dirty = false } = {}) {
      if (!config?.id || dirty) throw new Error("请先保存当前方案，再关联旧方案的工作区。");
      if (!await ready()) return false;
      let pending = migrations.get(config.id);
      if (!pending) {
        const preview = await files.previewWorkspaceMigration(config.id);
        if (!preview.canMigrate) {
          const reasons = {
            "plan-in-use-close-panes-first": "请先关闭正在使用此方案的窗格",
            "unsupported-or-invalid-content-or-attachments": "正文、历史或附件缺失/损坏，需先检查修复",
            "foreign-attachment-ownership": "附件已登记在其他工作区，需显式复制迁移",
            "shared-source-in-another-workspace": "基础表仍被其他工作区的方案使用",
          };
          throw new Error("暂不能关联：" + preview.blockers.map(code => reasons[code] || "存在尚未支持的归属或依赖，请保留整库备份").join("；"));
        }
        if (!await confirm({ title: "将旧方案关联到当前工作区？", message: `“${preview.name}”：${preview.rowCount} 条记录、${preview.assetCount} 个附件。将登记到 ${preview.workspaceId}，保留原方案身份、正文和历史；原文件位置保持不变。请先保存完整备份。`, confirmLabel: "确认关联", danger: false })) return false;
        pending = { token: preview.token, requestId: createRequestId(win.crypto) };
        migrations.set(config.id, pending);
      }
      try {
        const result = await files.migrateWorkspace(config.id, pending.token, { requestId: pending.requestId });
        if (!result?.migrated) throw new Error("资料库未确认关联结果，请重试检查。");
        migrations.delete(config.id);
        return true;
      } catch (error) {
        if (error.status >= 400 && error.status < 500) migrations.delete(config.id);
        throw error;
      }
    },
    async exportCurrent(config, { dirty = false } = {}) {
      if (!config?.id || dirty) throw new Error("请先保存当前方案，再导出方案和附件。");
      if (!await ready()) return false;
      const selection = { scope: "unit", adapter: COLLECTION_ADAPTER, id: config.id, pluginId: config.plugin_id };
      const preview = await files.previewBundle(selection);
      if (!await confirm({ title: "导出已保存方案及附件？", message: `“${preview.name}”：${preview.rowCount} 条记录、${preview.assetCount} 个附件，原文件共 ${(preview.assetBytes / 1024 / 1024).toFixed(2)} MiB。包内可能含私人内容。导出后请妥善保存。`, confirmLabel: "下载 ZIP", danger: false })) return false;
      const url = new URL(files.bundleExportUrl(selection), document.location.href);
      if (url.origin !== document.location.origin) throw new Error("备份下载地址必须属于当前资料库。");
      if (typeof win.StudyNative?.downloadFile === "function") {
        win.StudyNative.downloadFile(url.href, "workbench-plan.zip", "application/zip");
      } else {
        const link = document.createElement("a");
        link.href = url.href; link.download = "workbench-plan.zip"; link.hidden = true;
        document.body.append(link); link.click(); link.remove();
      }
      return true; // Download started; the browser/native layer owns completion.
    },
    async importFile(file) {
      if (!file?.size) throw new Error("请选择非空的方案 ZIP 文件。");
      if (file.size > 2 * 1024 ** 3) throw new Error("方案包超过 2 GiB 上限。");
      if (!await confirm({ title: "将方案包导入为新副本？", message: "将在当前资料库为包中对应的插件建立新方案、数据表和附件，不覆盖原方案。仅支持宿主自有树表、复习表方案包；不会安装程序。", confirmLabel: "导入副本", danger: false })) return null;
      if (!await ready()) return null;
      const key = fileKey(file);
      let requestId = requests.get(key);
      if (!requestId) { requestId = createRequestId(win.crypto); requests.set(key, requestId); }
      try {
        const result = await files.importBundle(file, { requestId, expectedScope: "unit", expectedAdapter: COLLECTION_ADAPTER });
        if (!result?.ok || result.scope !== "unit" || !result.imported?.config?.id) throw new Error("资料库返回了无效的方案导入结果。");
        requests.delete(key);
        return result.imported;
      } catch (error) {
        if (error.status >= 400 && error.status < 500) requests.delete(key);
        throw error;
      }
    },
  };
}
