"""Verify contextual help, handbook drops and task creation in Edge."""

import argparse
import json
import sys
import tempfile
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from official_browser import ROOT, call, sync_playwright
from browser.check_dock_drop import point, start_drag
from playwright.sync_api import expect

sys.path.insert(0, str(ROOT / "platform/backend"))
from server import create_server


def check_help_and_create(page, base, screenshot):
    failures = []
    page.on("pageerror", lambda error: failures.append(str(error)))
    page.on("requestfailed", lambda request: failures.append(request.url))
    page.on("response", lambda response: response.status >= 400 and failures.append(
        f"{response.status} {urlsplit(response.url).path}"))
    page.goto(base)
    pane = page.locator('[data-plugin-id="study.tasks"]')
    button = pane.locator('button[data-pp-op="task.create"]')
    tool = page.locator('#system-tools [data-system-tool="system.help"]')
    dialog = page.get_by_role("dialog", name="操作帮助")
    button.wait_for()
    start_drag(page, tool, *point(button, .5, .5))
    expect(button).to_have_attribute('data-help-drop', '')
    expect(dialog).to_have_count(0)
    page.mouse.up()
    dialog.get_by_role("heading", name="新增任务", exact=True).wait_for()
    expect(button).not_to_have_attribute('data-help-drop', '')
    assert dialog.locator("#task-title").inner_text() == "填写标题"
    screenshot.parent.mkdir(parents=True, exist_ok=True)
    dialog.screenshot(path=screenshot)
    dialog.get_by_role('button', name='在完整手册中查看').click()
    book = page.get_by_role('dialog', name='完整帮助手册')
    expect(book.locator('#task-title')).to_have_text('填写标题')
    expect(book.get_by_role('navigation').get_by_role('button', name='新增任务', exact=True)).to_have_attribute('aria-current', 'page')
    book.get_by_role('button', name='编辑补充说明').click()
    book.get_by_role('textbox', name='工作区 Markdown').fill('标题请写成动词开头。')
    book.get_by_role('button', name='保存补充说明').click()
    expect(book.get_by_text('标题请写成动词开头。', exact=True)).to_be_visible()
    book.get_by_role('button', name='关闭帮助').click()

    tool.click()
    book.get_by_role('button', name='选择界面控件').click()
    button.click()
    expect(dialog.locator('#task-title')).to_have_text('填写标题')
    expect(dialog.get_by_text('标题请写成动词开头。', exact=True)).to_be_visible()
    dialog.get_by_role('button', name='关闭帮助').click()

    title = pane.get_by_role("textbox", name="新增任务标题", exact=True)
    title.fill("写周报")
    result = call(page, "task.create", lambda: title.press("Enter"))
    assert result["value"]["item"]["title"] == "写周报", result
    row = pane.locator(".study-task-row").filter(has_text="写周报")
    row.wait_for()
    page.reload()
    row.wait_for()
    assert not failures, failures


def check_handbook_drop(page, base, *, touch=False):
    def leaf(id, plugin=None):
        return {'kind': 'leaf', 'id': id, 'pluginId': plugin, 'instanceId': id if plugin else None}

    def split(id, first, second):
        return {'kind': 'split', 'id': id, 'orientation': 'vertical', 'ratio': .5, 'first': first, 'second': second}

    layout = split('workspace', leaf('tasks', 'study.tasks'), split('empties', leaf('empty-first'), leaf('empty-second')))
    if not touch:
        layout['first'] = split('tools', leaf('tasks', 'study.tasks'), leaf('manager', 'official.plugin-manager'))
    page.add_init_script(f"localStorage.setItem('platplus.official.layout.v1', {json.dumps(json.dumps(layout))})")
    page.goto(base)
    tool = page.locator('#system-tools [data-system-tool="system.help"]')
    target = page.locator('[data-leaf-id="empty-second"]')
    tool.wait_for()
    if touch:
        cdp = page.context.new_cdp_session(page)

        def send(event, location=None):
            cdp.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': (
                [{'x': location[0], 'y': location[1]}] if location else [])})

        send('touchStart', point(tool, .5, .5))
        page.wait_for_timeout(350)
        send('touchMove', point(target, .5, .5))
    else:
        start_drag(page, tool, *point(target, .5, .5))
    expect(target).to_have_attribute('data-system-drop', 'action')
    expect(target).to_have_attribute('data-plugin-id', '')
    if touch:
        send('touchEnd')
    else:
        page.mouse.up()
    expect(target).to_have_attribute('data-plugin-id', 'system.help')
    expect(page.locator('[data-leaf-id="empty-first"]')).to_have_attribute('data-plugin-id', '')
    expect(page.locator('[data-leaf-id="tasks"]')).to_have_attribute('data-plugin-id', 'study.tasks')
    expect(page.get_by_role('dialog', name='操作帮助')).to_have_count(0)
    nav = target.get_by_role('navigation', name='手册目录')
    for heading in ['平台使用', '插件开发', '当前应用', '插件手册']:
        expect(nav.get_by_role('heading', name=heading, exact=True)).to_be_visible()
    article = target.get_by_role('article')
    expect(article.get_by_role('heading', name='工作台帮助', exact=True)).to_be_visible()
    expect(page.locator('.wb-bsp-leaf[data-plugin-id="study.metrics"]')).to_have_count(0)
    nav.get_by_role('button', name='使用指标栏', exact=True).click()
    expect(article.get_by_role('heading', name='使用指标栏', exact=True)).to_be_visible()
    if not touch:
        manager = page.locator('[data-leaf-id="manager"]')
        addon = manager.get_by_role('article').filter(has_text='official.component-lab')
        chapter = nav.get_by_role('button', name='公共组件实验室', exact=True)
        expect(chapter).to_be_visible()
        page.once('dialog', lambda confirmation: confirmation.accept())
        addon.get_by_role('button', name='卸载', exact=True).click()
        expect(chapter).to_have_count(0)
        addon.get_by_role('button', name='安装', exact=True).click()
        expect(chapter).to_be_visible()


def main():
    parser = argparse.ArgumentParser(description="从新增任务的帮助锚点生成截图，再按说明创建任务")
    parser.add_argument("--output", type=Path, default=ROOT / "build/browser/task-create-help.png")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="platplus-task-help-") as directory:
        with create_server(0, data_dir=Path(directory), seed=True) as server:
            service = Thread(target=server.serve_forever, daemon=True)
            service.start()
            try:
                with sync_playwright() as browser_tools:
                    edge = browser_tools.chromium.launch(channel="msedge")
                    try:
                        page = edge.new_page(viewport={"width": 1750, "height": 1050})
                        base = f"http://127.0.0.1:{server.server_port}"
                        check_help_and_create(page, base, args.output)
                        for touch in [False, True]:
                            handbook = edge.new_page(viewport={"width": 1750, "height": 1050}, has_touch=touch)
                            try:
                                check_handbook_drop(handbook, base, touch=touch)
                            finally:
                                handbook.close()
                    finally:
                        edge.close()
            finally:
                server.shutdown()
                service.join()
    print(f"Edge: 控件帮助定位、鼠标和触屏拖放手册、已安装插件目录及新增任务通过。截图 {args.output}")


if __name__ == "__main__":
    main()
