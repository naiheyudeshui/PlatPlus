"""Run the lab, generated plugin, and demonstration workbench with disposable data."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from zipfile import ZipFile
import json
import sys

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "platform/backend"), str(ROOT / "examples")]
from server import create_server
from workbench_app import configure, package
from package_plugins import inspect_plugins


@contextmanager
def example(data, plugin="official.component-lab", root=ROOT):
    profile = {"id": "test-lab", "title": "组件试用", "layout": {
        "schema": "workbench.layout.bsp/v1",
        "tree": {"kind": "leaf", "pluginId": plugin, "id": "lab", "instanceId": "lab"}}}
    assembly = configure("repo-workbench", root)[2]
    server = create_server(0, root=root, data_dir=data, profile=profile, assembly=assembly)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def verify_lab(page, folder):
    lab = page.locator(".wb-component-lab")
    def press(name):
        lab.get_by_role("button", name=name, exact=True).click()
    def item(key):
        return lab.locator(f'.lab-item[data-component="wb.{key}"]')
    catalog = lab.locator(".lab-item")
    catalog.first.wait_for()
    sample = lab.locator(".lab-sample")
    assert len(catalog.all()) > 0
    for row in catalog.all():
        row.click()
        if not row.get_by_text("待整理", exact=True).count():
            expect(sample).to_have_attribute("data-component-mounted", "true")
            assert sample.locator(":scope > *").count(), row.inner_text()
    item("tree-workspace").click()
    press("显示联动")
    expect(sample.locator(".pp-rel-link")).to_have_count(2)
    expect(sample.locator(".pp-rel-quiet")).to_have_count(2)
    sample.locator('.pp-rel-filter button').filter(has_text='番茄').click()
    expect(sample.locator(".pp-rel-link")).to_have_count(1)
    press("显示联动")
    expect(sample.locator(".pp-rel-quiet")).to_have_count(0)
    item("repository-bundle").click()
    press("填入示例文件")
    press("预览合并")
    versions = lab.get_by_label("REQ-LAB-001 选择保留的版本")
    versions.select_option("incoming")
    assert lab.get_by_role("button", name="确认合并").is_disabled()
    press("预览合并")
    press("确认合并")
    expect(sample).to_contain_text("合并完成")
    item("article-search").click()
    press("查找正文")
    page.get_by_label("搜索文章内容").fill("组件")
    expect(sample.locator("mark")).to_have_count(2)
    page.get_by_label("关闭搜索", exact=True).click()
    expect(sample.locator("mark")).to_have_count(0)
    item("article-print").click()
    press("更新预览")
    expect(sample.frame_locator("iframe").locator("body")).to_contain_text("验收")
    item("search-box").click()
    box = sample.get_by_role("combobox")
    box.fill("需求")
    page.get_by_role("option", name="整理需求", exact=False).first.wait_for()
    box.press("ArrowDown")
    box.press("Enter")
    press("事件")
    expect(lab.locator(".lab-log")).to_contain_text("select")
    press("接入代码")
    expect(lab.locator(".lab-code")).to_contain_text("wb.search-box")
    press("销毁实例")
    expect(box).to_have_count(0)
    press("重新挂载")
    expect(box).to_be_visible()
    page.set_viewport_size({"width": 400, "height": 700})
    lab.get_by_label("预览主题").select_option("dark")
    assert lab.evaluate("(el) => el.clientWidth >= el.scrollWidth")
    page.set_viewport_size({"width": 1460, "height": 940})
    press("设计")
    item("toolbar").drag_to(lab.locator(".lab-append"))
    center = lab.locator('[data-slot="center"]')
    center.wait_for()
    item("search-box").drag_to(center)
    expect(center.get_by_role("combobox")).to_be_visible()
    press("撤销")
    expect(center.get_by_role("combobox")).to_have_count(0)
    press("重做")
    expect(center.get_by_role("combobox")).to_be_visible()
    page.once("dialog", lambda dialog: dialog.accept())
    press("新建设计")
    press("使用项目管理示例")
    expect(lab.locator(".wb-tree-graph-node")).to_have_count(4)
    lab.get_by_label("插件名称").fill("项目管理演示")
    press("保存设计")
    expect(lab.locator(".lab-notice")).to_contain_text("已保存")
    page.reload()
    press("设计")
    selector = lab.get_by_label("已保存的设计")
    expect(selector.locator("option")).to_have_count(2)
    selector.select_option(index=1)
    expect(lab.get_by_label("插件名称")).to_have_value("项目管理演示")
    # Keep the save response pending while remounting the design view.
    paused = []
    def pause_write(route):
        if route.request.method == "POST":
            paused.append(route)
        else:
            route.continue_()
    page.route("**/api/component-lab/designs", pause_write)
    with page.expect_request(lambda req: req.method == "POST" and req.url.endswith("/designs")):
        press("保存设计")
    press("浏览")
    press("设计")
    expect(selector).to_be_disabled()
    paused[0].continue_()
    expect(selector).to_be_enabled()
    expect(selector.locator("option")).to_have_count(2)
    page.unroute("**/api/component-lab/designs", pause_write)
    press("预览界面")
    expect(lab.locator(".wb-tree-graph-node")).to_have_count(4)
    expect(lab.get_by_role("button", name="查找", exact=True)).to_have_count(0)
    expect(lab.get_by_role("tab", name="切换到大纲", exact=True)).to_have_count(0)
    expect(lab.get_by_role("tab", name="大纲", exact=True)).to_have_count(1)
    expect(lab.locator(".lab-design .pp-toolbar")).to_have_count(1)
    lab.get_by_role("button", name="全部折叠").click()
    expect(lab.locator(".wb-tree-graph-node")).to_have_count(1)
    lab.get_by_role("combobox", name="搜索项目").fill("编写")
    page.get_by_role("option", name="编写代码", exact=False).first.click()
    expect(lab.locator(".wb-tree-graph-node.is-selected")).to_have_attribute("data-node-id", "code")
    lab.get_by_role("tab", name="大纲", exact=True).first.click()
    expect(lab.locator("button.wb-tree-outline-title")).to_have_count(4)
    with page.expect_download() as download:
        press("生成插件")
    archive = folder / "export.zip"
    download.value.save_as(archive)
    with ZipFile(archive) as plugin:
        assert not plugin.testzip()
        plugin.extractall(folder / "generated")
    [entry] = inspect_plugins(folder / "generated")
    assert not entry.error, entry.error
    assert entry.plugin_id == "demo.project"
    design = json.loads((entry.directory / "design.json").read_text(encoding="utf-8"))
    assert design["name"] == "项目管理演示"

    press("验证")
    with page.context.expect_page() as opened:
        press("打开临时工作区")
    child = opened.value
    child.set_default_timeout(8000)
    mindmap = child.locator('[data-plugin-id="study.mindmap"]')
    requirements = child.locator('[data-plugin-id="study.requirements"]')
    mindmap.get_by_text('知识导图', exact=True).first.dblclick()
    mindmap.get_by_label('切换到大纲').click()
    requirements.get_by_label('切换到大纲').click()
    source = mindmap.locator('.wb-tree-outline-title').filter(has_text='项目开发')
    target = requirements.locator('.wb-tree-outline-title').filter(has_text='统一搜索框')
    source.drag_to(target)
    evidence = requirements.get_by_role('list', name='REQ-LAB-001 的来源')
    expect(evidence).to_contain_text('项目开发')
    child.reload(wait_until='networkidle')
    if not evidence.is_visible():
        requirements.get_by_label('切换到大纲').click()
    expect(evidence).to_contain_text('项目开发')
    assert child.request.get(child.url + "api/health").json()["profile"]["id"] == "component-lab-sandbox"
    original = page.request.get(page.url + "api/repository-bundles/export").json()
    assert original["plugins"]["study.requirements"]["nodes"] == []
    child.close()
    return entry


def main():
    (ROOT / 'build').mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="pp-component-lab-", dir=ROOT / 'build') as data, sync_playwright() as pw:
        folder = Path(data)
        edge = pw.chromium.launch(channel="msedge")
        try:
            errors = []
            page = edge.new_page(viewport={"width": 1460, "height": 940})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("response", lambda response: errors.append(response.url) if response.status >= 400 else None)
            page.set_default_timeout(8000)
            with example(folder / "lab") as url:
                page.goto(url)
                entry = verify_lab(page, folder)
            # Install exactly as documented into a relocated release.
            with ZipFile(package("repo-workbench", folder / "app.zip")) as release:
                release.extractall(folder)
            root = folder / "platplus-repo-workbench"
            with ZipFile(folder / "export.zip") as plugin:
                plugin.extractall(root / "plugins")
            path = root / "examples/repo-workbench/app.json"
            config = json.loads(path.read_bytes())
            config["extraPlugins"] = [entry.directory.name]
            path.write_text(json.dumps(config), encoding="utf-8")
            with example(folder / "example", entry.plugin_id, root) as url:
                page.goto(url)
                page.get_by_label("项目管理演示", exact=True).first.wait_for()
                expect(page.locator(".wb-tree-graph-node")).to_have_count(4)
                page.get_by_role("combobox", name="搜索项目").fill("开发")
                page.get_by_role("option", name="项目开发", exact=False).first.wait_for()
            assert not errors, errors
        finally:
            edge.close()
    print("Edge: 真实样例、搜索补全、销毁重建、拖拽设计、保存、临时工作区与生成插件安装通过")


if __name__ == "__main__":
    main()
