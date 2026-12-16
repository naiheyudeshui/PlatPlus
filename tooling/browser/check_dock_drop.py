"""Exercise the real Dock-to-workspace gesture in Edge on an isolated workbench."""
import json
import re
import struct
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import zlib

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
LAYOUT_KEY = "platplus.official.layout.v1"
DOCK_KEY = "platplus.page-templates:dock-bars"
CALENDAR = 'data-plugin-id="study.calendar"'


def wallpaper_png():
    def chunk(name, data):
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 16, 16, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress((b"\0" + bytes((100, 36, 160)) * 16) * 16)) + chunk(b"IEND", b""))


def choose_dark(page):
    page.locator('#system-tools [data-system-tool="system.theme"]').click()
    page.locator('[data-appearance-action="dark"]').click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")


def layout(page):
    return page.evaluate("key => JSON.parse(localStorage.getItem(key))", LAYOUT_KEY)


def leaves(node):
    if node["kind"] == "leaf":
        return [node]
    return leaves(node["first"]) + leaves(node["second"])


def start_drag(page, source, x, y):
    source.scroll_into_view_if_needed()
    box = source.bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.down()
    page.mouse.move(x, y, steps=20)
    page.mouse.move(x - 4, y + 4, steps=4)
    page.mouse.move(x, y)


def point(pane, x_fraction, y_fraction):
    box = pane.bounding_box()
    return (round(box["x"] + box["width"] * x_fraction),
            round(box["y"] + box["height"] * y_fraction))


def drop(page, expected_zone, expected_plugin):
    marker = page.locator(".wb-bsp-result-preview")
    expect(marker).to_have_attribute("data-zone", expected_zone)
    instance = marker.get_attribute("data-instance-id")
    page.mouse.up()
    inserted = [leaf for leaf in leaves(layout(page)) if leaf["instanceId"] == instance]
    assert [leaf["pluginId"] for leaf in inserted] == [expected_plugin], (instance, layout(page))
    expect(page.locator(f'.wb-bsp-leaf[data-instance-id="{instance}"]')).to_be_visible()
    wait_for_layout(page)
    return instance


def wait_for_layout(page):
    expect(page.locator(".wb-bsp-host")).not_to_have_class(re.compile("is-live-pane-preview"))


def open_workbench(page, base, edge="top", system_edge="top"):
    position = {"apps": edge, "system": system_edge}
    prefs = json.dumps({"schema": "workbench.docks/v1", "positions": {"landscape": position, "portrait": position}})
    page.add_init_script(f"localStorage.setItem({json.dumps(DOCK_KEY)}, {json.dumps(prefs)})")
    page.goto(base, wait_until="networkidle")
    panes = page.locator(".wb-bsp-leaf")
    expect(panes).to_have_count(1, timeout=15000)
    expect(page.locator('[data-dock-group="apps"]')).to_have_attribute("data-dock-edge", edge)
    return panes


def check_edges(page, base, edge):
    panes = open_workbench(page, base, edge)
    calendar = page.locator(f".wb-launcher-shortcut[{CALENDAR}]")
    target = panes.first
    original = target.get_attribute("data-instance-id")

    start_drag(page, calendar, *point(target, .93, .5))
    first = drop(page, "right", "study.calendar")
    assert [leaf["instanceId"] for leaf in leaves(layout(page))] == [original, first]

    start_drag(page, calendar, *point(panes.last, .5, .92))
    second = drop(page, "bottom", "study.calendar")
    assert [leaf["instanceId"] for leaf in leaves(layout(page))] == [original, first, second]
    page.reload(wait_until="networkidle")
    expect(panes).to_have_count(3, timeout=15000)
    expect(panes.last).to_have_attribute("data-instance-id", second)


def check_directory_and_cancel(page, base):
    panes = open_workbench(page, base)
    page.locator(".app-launcher-button").click()
    page.locator(".wb-launcher-search-toggle").click()
    page.locator(".wb-launcher-panel-search").fill("日历")
    calendar = page.locator(f".wb-launcher-result[{CALENDAR}]")
    start_drag(page, calendar, *point(panes.first, .93, .5))
    drop(page, "right", "study.calendar")
    expect(page.locator(".wb-launcher-panel")).to_be_hidden()

    saved = layout(page)
    marker = page.locator(".wb-bsp-result-preview")
    calendar = page.locator(f".wb-launcher-shortcut[{CALENDAR}]")
    start_drag(page, calendar, *point(panes.last, .5, .5))
    expect(marker).to_have_attribute("data-zone", "replace")
    page.keyboard.press("Escape")
    page.mouse.up()
    wait_for_layout(page)
    assert layout(page) == saved

    # The splitter is a gap between panes, including while the preview hides it.
    gap = point(page.locator(".wb-bsp-splitter"), .5, .5)
    start_drag(page, calendar, *gap)
    page.mouse.up()
    wait_for_layout(page)
    assert layout(page) == saved

    # A splitter resize must be the starting geometry for the next preview.
    splitter = page.locator(".wb-bsp-splitter")
    x, y = point(splitter, .5, .12)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 180, y, steps=8)
    page.mouse.up()
    assert layout(page)["ratio"] < saved["ratio"]
    resized = layout(page)
    resized_splitter_x = point(splitter, .5, .12)[0]
    start_drag(page, calendar, *point(panes.last, .5, .5))
    replacement = drop(page, "replace", "study.calendar")
    assert leaves(layout(page))[-1]["instanceId"] == replacement
    assert layout(page)["ratio"] == resized["ratio"]
    assert point(splitter, .5, .12)[0] == resized_splitter_x

    target = panes.last
    target.locator(".wb-layout-drag-handle").click()
    target.get_by_role("button", name="清空窗格").click()
    expect(target).to_have_attribute("data-plugin-id", "")
    start_drag(page, calendar, *point(target, .5, .95))
    drop(page, "replace", "study.calendar")
    expect(panes).to_have_count(2)


def check_v2_tools(page, base):
    panes = open_workbench(page, base)
    page.locator(".app-launcher-button").click()
    page.locator(".wb-launcher-search-toggle").click()
    search = page.locator(".wb-launcher-panel-search")
    search.fill("公共组件实验室")
    source = page.locator('.wb-launcher-result[data-plugin-id="official.component-lab"]')
    start_drag(page, source, *point(panes.first, .93, .5))
    instance = drop(page, "right", "official.component-lab")
    page.reload(wait_until="networkidle")
    expect(panes.locator('.wb-component-lab[data-component-lab]')).to_be_visible()
    expect(panes.last).to_have_attribute("data-instance-id", instance)

    page.locator(".app-launcher-button").click()
    page.locator(".wb-launcher-search-toggle").click()
    search.fill("表目录")
    page.locator('.wb-launcher-result[data-plugin-id="study.table-catalog"]').click()
    catalog = page.locator('[data-plugin-id="study.table-catalog"] nav')
    catalog.locator('[data-item-id="pp_study_tasks__tasks"]').click()
    grids = panes.filter(has=page.locator(".platplus-table-grid"))
    expect(grids.get_by_text("验证跨插件拖放")).to_be_visible()
    catalog.locator('[data-item-id="pp_study_tasks__categories"]').click()
    expect(grids).to_have_count(2)
    expect(grids.get_by_role("status").filter(has_text="共")).to_have_count(2)
    expected = {"pp_study_tasks__tasks", "pp_study_tasks__categories"}
    page.reload(wait_until="networkidle")
    page.wait_for_function("""expected => {
      const values = [...document.querySelectorAll('.platplus-table-grid select[aria-label="选择表或视图"]')]
        .map(picker => picker.value).sort();
      return JSON.stringify(values) === JSON.stringify(expected);
    }""", arg=sorted(expected))


def check_no_room(page, base):
    panes = open_workbench(page, base)
    assert panes.first.bounding_box()["height"] < 326
    saved = layout(page)
    calendar = page.locator(f".wb-launcher-shortcut[{CALENDAR}]")
    start_drag(page, calendar, *point(panes.first, .5, .94))
    page.mouse.up()
    expect(page.locator(".pp-notices")).to_contain_text("当前空间不足，无法放置窗格")
    wait_for_layout(page)
    expect(panes).to_have_count(1)
    assert layout(page) == saved


def check_dock_sort(page, base):
    open_workbench(page, base)
    shortcuts = page.locator(".wb-launcher-shortcut")
    before = shortcuts.evaluate_all("buttons => buttons.map(button => button.dataset.pluginId)")
    calendar = page.locator(f".wb-launcher-shortcut[{CALENDAR}]")
    start_drag(page, calendar, *point(shortcuts.first, .25, .5))
    page.mouse.up()
    expect(shortcuts.first).to_have_attribute("data-plugin-id", "study.calendar")
    after = shortcuts.evaluate_all("buttons => buttons.map(button => button.dataset.pluginId)")
    assert after == ["study.calendar"] + [app for app in before if app != "study.calendar"]
    assert layout(page) is None


def check_keyboard_and_touch(page, base):
    panes = open_workbench(page, base)
    calendar = page.locator(f".wb-launcher-shortcut[{CALENDAR}]")
    marker = page.locator(".wb-bsp-result-preview")
    calendar.press("Space")
    calendar.press("ArrowRight")
    expect(marker).to_have_attribute("data-zone", "right")
    first = marker.get_attribute("data-instance-id")
    calendar.press("Enter")
    wait_for_layout(page)
    assert leaves(layout(page))[-1]["instanceId"] == first

    session = page.context.new_cdp_session(page)
    def touch(event, points):
        session.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": points})

    from_x, from_y = point(calendar, .5, .5)
    to_x, to_y = point(panes.last, .5, .92)
    touch("touchStart", [{"x": from_x, "y": from_y}])
    page.wait_for_function("document.documentElement.dataset.wbDrag === 'layout'")
    touch("touchMove", [{"x": to_x, "y": to_y}])
    expect(marker).to_have_attribute("data-zone", "bottom")
    second = marker.get_attribute("data-instance-id")
    touch("touchEnd", [])
    wait_for_layout(page)
    assert [leaf["instanceId"] for leaf in leaves(layout(page))][-2:] == [first, second]


def check_system_tools(page, base):
    panes = open_workbench(page, base)
    group = page.locator('[data-dock-group="system"]')
    trigger = group.locator('[data-dock-trigger="system"]')
    dock = group.locator("#system-tools")
    pin = page.locator('[data-system-choice="system.help"]')
    picker = page.get_by_role("dialog", name="系统工具", exact=True)
    help_tool = '[data-system-tool="system.help"]'
    trash = '[data-system-tool="system.delete"]'
    add = page.get_by_role("button", name="新增任务", exact=True)
    help_dialog = page.get_by_role("dialog", name="操作帮助")
    expect(group.locator('button')).to_have_count(8)
    assert dock.evaluate("node => getComputedStyle(node).borderTopWidth") == "0px"
    trigger.click()
    expect(picker.locator('[data-system-choice]')).to_have_count(6)
    expect(pin).to_have_attribute("aria-pressed", "true")
    pin.click()
    expect(picker).to_be_visible()
    expect(pin).to_have_attribute("aria-pressed", "false")
    expect(dock.locator(help_tool)).to_be_hidden()
    page.reload(wait_until="networkidle")
    expect(dock.locator(help_tool)).to_be_hidden()
    trigger.click()
    expect(pin).to_have_attribute("aria-pressed", "false")
    # An unpinned tool can still be used from its card.
    picker.locator(help_tool).click()
    page.get_by_role('dialog', name='完整帮助手册').get_by_role('button', name='选择界面控件').click()
    add.click()
    expect(help_dialog.get_by_role("heading", name="新增任务", exact=True)).to_be_visible()
    help_dialog.get_by_role("button", name="关闭帮助").click()
    trigger.click()
    start_drag(page, picker.locator(help_tool), *point(add, .5, .5))
    page.mouse.up()
    expect(help_dialog.get_by_role("heading", name="新增任务", exact=True)).to_be_visible()
    expect(picker).to_have_count(0)
    help_dialog.get_by_role("button", name="关闭帮助").click()
    trigger.click()
    pin.click()
    expect(dock.locator(help_tool)).to_be_visible()
    page.keyboard.press("Escape")
    expect(trigger).to_be_focused()
    dock.locator(help_tool).drag_to(add)
    expect(help_dialog.get_by_role("heading", name="新增任务", exact=True)).to_be_visible()
    help_dialog.get_by_role("button", name="关闭帮助").click()

    # The last pane is protected, and closing uses the drop target.
    dock.locator(trash).drag_to(panes.first)
    expect(page.locator(".pp-notices")).to_contain_text("请至少保留一个窗格")
    expect(panes).to_have_count(1)
    calendar = page.locator(f".wb-launcher-shortcut[{CALENDAR}]")
    start_drag(page, calendar, *point(panes.first, .93, .5))
    drop(page, "right", "study.calendar")
    dock.locator(trash).drag_to(panes.last)
    expect(panes).to_have_count(1)
    expect(panes.first).to_have_attribute("data-plugin-id", "study.tasks")
    start_drag(page, calendar, *point(panes.first, .93, .5))
    drop(page, "right", "study.calendar")
    panes.last.locator(".wb-layout-drag-handle").drag_to(dock.locator(trash))
    expect(panes).to_have_count(1)
    expect(panes.first).to_have_attribute("data-plugin-id", "study.tasks")

    choose_dark(page)
    dock.locator('[data-system-tool="system.language"]').click()
    page.get_by_role("button", name="English", exact=True).click()
    dock.locator('[data-system-tool="system.feedback"]').click()
    expect(page.get_by_role("dialog", name="问题反馈")).to_be_visible()
    page.keyboard.press("Escape")
    with page.expect_navigation():
        dock.locator('[data-system-tool="system.refresh"]').drag_to(panes.first)
    expect(panes).to_have_count(1, timeout=15000)
    expect(page.locator("html")).to_have_attribute("lang", "en")
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")


def check_system_tool_panes(page, base):
    panes = open_workbench(page, base)
    page.locator(".app-launcher-button").click()
    directory = page.get_by_role("dialog", name="全部应用")
    for plugin in ("official.system-theme", "system.help", "official.bug-feedback"):
        expect(directory.locator(f'[data-plugin-id="{plugin}"]')).to_have_count(0)
        expect(page.locator(f'.wb-launcher-shortcut[data-plugin-id="{plugin}"]')).to_have_count(0)
    expect(directory.locator('[data-plugin-id="official.plugin-manager"]')).to_be_visible()
    page.keyboard.press("Escape")
    theme_tool = page.locator('#system-tools [data-system-tool="system.theme"]')
    feedback_tool = page.locator('#system-tools [data-system-tool="system.feedback"]')
    tasks_id = panes.first.get_attribute("data-instance-id")
    start_drag(page, theme_tool, *point(panes.first, .93, .5))
    theme_id = drop(page, "right", "official.system-theme")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    theme = page.locator(f'.wb-bsp-leaf[data-instance-id="{theme_id}"]')
    theme.get_by_role("heading", name="外观", exact=True).wait_for()
    choose_dark(page)

    start_drag(page, feedback_tool, *point(panes.first, .5, .92))
    feedback_id = drop(page, "bottom", "official.bug-feedback")
    feedback = page.locator(f'.wb-bsp-leaf[data-instance-id="{feedback_id}"]')
    expect(page.get_by_role("dialog", name="问题反馈")).to_have_count(0)
    feedback.get_by_label("反馈标题").fill("验证独立窗格")
    feedback.get_by_label("反馈内容").fill("这条测试反馈来自窗格。")
    with page.expect_response(lambda response: response.url.endswith("/api/v2/service/feedback.submit")) as response:
        feedback.get_by_role("button", name="提交").click()
    assert response.value.ok
    assert response.value.request.post_data_json["payload"]["context"] == {"pluginId": "study.tasks", "instanceId": tasks_id}
    expect(feedback.get_by_text("已提交", exact=True)).to_be_visible()
    page.reload(wait_until="networkidle")
    expect(theme.get_by_role("heading", name="外观", exact=True)).to_be_visible(timeout=15000)
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    expect(feedback.get_by_label("反馈标题")).to_be_visible()
    expect(panes).to_have_count(3)


def check_appearance(page, base):
    panes = open_workbench(page, base)
    task_icon = page.locator('.wb-launcher-shortcut[data-plugin-id="study.tasks"] .wb-icon-tint')
    pomodoro = page.locator('.wb-launcher-shortcut[data-plugin-id="study.pomodoro"] .wb-plugin-icon')
    expect(pomodoro).to_have_attribute("data-icon-mode", "layered")
    leaf = pomodoro.locator(".wb-icon-accent-tint")
    assert 'study.pomodoro/assets/icon-accent.svg' in leaf.evaluate("el => getComputedStyle(el).maskImage")
    review = page.locator('.wb-launcher-shortcut[data-plugin-id="study.review"] .wb-plugin-icon')
    expect(review).to_have_attribute("data-icon-mode", "template")
    assert 'study.review/assets/icon.svg' in review.locator('.wb-icon-tint').evaluate("el => getComputedStyle(el).maskImage")
    def leaf_color():
        rgb = leaf.evaluate("el => getComputedStyle(el).backgroundColor")
        red, green, blue = map(int, re.findall(r'\d+', rgb))
        assert green > red and green > blue
        return rgb

    light_leaf = leaf_color()
    light = task_icon.evaluate("el => getComputedStyle(el).backgroundColor")
    choose_dark(page)
    dark = task_icon.evaluate("el => getComputedStyle(el).backgroundColor")
    assert dark != light
    assert leaf_color() != light_leaf
    theme_tool = page.locator('#system-tools [data-system-tool="system.theme"]')
    start_drag(page, theme_tool, *point(panes.first, .93, .5))
    drop(page, "right", "official.system-theme")
    pane = panes.last
    root = page.locator("html")
    pane.get_by_role("button", name="启用或迁移主题库").click()
    pane.locator('[data-theme-id="graphite"]').wait_for()
    pane.get_by_role("button", name="新增主题").click()
    pane.locator('[data-field="themeName"]').fill("迁移验收主题")
    pane.locator('[data-field="style"]').select_option("neumorphic")
    expect(root).to_have_attribute("data-wb-style", "neumorphic")
    pane.locator('.wb-theme-editor input[type="file"]').set_input_files(
        {"name": "test-wallpaper.png", "mimeType": "image/png", "buffer": wallpaper_png()})
    expect(root).to_have_attribute("data-wb-theme-image", "true")
    expect(page.locator(".wb-theme-background")).to_have_css("background-image", re.compile(r"data:image/jpeg"))
    pane.get_by_role("button", name="保存并设为默认").click()
    card = pane.locator(".wb-theme-card").filter(has_text="迁移验收主题")
    expect(card.get_by_text("默认主题", exact=True)).to_be_visible()
    expect(page.locator(".wb-theme-background")).to_have_css("background-image", re.compile(r"blob:"))
    card.get_by_role("button", name="设置：迁移验收主题").click()
    with page.expect_download() as response:
        card.get_by_role("button", name="导出主题 ZIP").click()
    pane.locator('[data-field="galleryBundle"]').set_input_files({
        "name": "appearance.zip", "mimeType": "application/zip", "buffer": response.value.path().read_bytes(),
    })
    expect(pane.locator(".wb-theme-card").filter(has_text="迁移验收主题")).to_have_count(2)
    zoom = pane.locator('[data-zoom-action="in"]')
    zoom.click()
    expect(root).to_have_attribute("data-wb-page-zoom", "110")
    page.reload(wait_until="networkidle")
    expect(root).to_have_attribute("data-wb-page-zoom", "110", timeout=15000)
    expect(root).to_have_attribute("data-wb-style", "neumorphic")
    expect(page.locator(".wb-theme-background")).to_have_css("background-image", re.compile(r"blob:"))


def check_system_tools_narrow(page, base):
    open_workbench(page, base, system_edge="bottom")
    page.locator('[data-dock-trigger="system"]').click()
    picker = page.get_by_role("dialog", name="系统工具", exact=True)
    expect(picker).to_have_attribute("data-placement", "above")
    box = picker.bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= page.viewport_size["width"]
    page.keyboard.press("Escape")
    to_x, to_y = point(page.get_by_role("button", name="新增任务", exact=True), .5, .5)
    help_tool = page.locator('#system-tools [data-system-tool="system.help"]')
    from_x, from_y = point(help_tool, .5, .5)
    touch = page.context.new_cdp_session(page)
    touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": from_x, "y": from_y}]})
    page.wait_for_function("document.documentElement.dataset.wbTransferType === 'application/x-platplus-system-tool'")
    touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": to_x, "y": to_y}]})
    touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    expect(page.get_by_role("dialog", name="操作帮助")).to_be_visible()


def run(browser, check, viewport, *, has_touch=False):
    page = browser.new_page(viewport=viewport, has_touch=has_touch)
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("response", lambda response: errors.append(f"{response.status} {response.url}")
            if response.status >= 400 else None)
    try:
        check(page)
        assert not errors, errors
    except Exception:
        print(f"Workbench status: {page.locator('#status').text_content()!r}; browser errors: {errors}", file=sys.stderr)
        raise
    finally:
        page.close()


def main():
    with TemporaryDirectory(prefix="platplus-dock-drop-") as temporary:
        with (Path(temporary) / "server.log").open("w+", encoding="utf-8", errors="replace") as log:
            process = subprocess.Popen(
                [sys.executable, "-B", str(ROOT / "apps/workbench/serve.py"), "--port", "0",
                 "--seed", "--data-dir", temporary],
                stdout=subprocess.PIPE, stderr=log, text=True, encoding="utf-8",
            )
            try:
                prefix = "PlatPlus: "
                ready = process.stdout.readline().strip()
                if not ready.startswith(prefix):
                    raise RuntimeError(ready or "PlatPlus did not start")
                base = ready.removeprefix(prefix)
                desktop = {"width": 1440, "height": 960}
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    for edge in ("top", "right", "bottom", "left"):
                        run(browser, lambda page: check_edges(page, base, edge), desktop)
                        print(f"Edge: Dock on {edge} preserves preview and both instances")
                    run(browser, lambda page: check_directory_and_cancel(page, base), desktop)
                    print("Edge: app directory, Escape, splitter gap, resize, replacement and empty pane passed")
                    run(browser, lambda page: check_v2_tools(page, base), desktop)
                    print("Edge: v2 Component Lab Dock placement and restored instance; table catalog opens the selected table")
                    run(browser, lambda page: check_dock_sort(page, base), desktop)
                    print("Edge: Dock reorder saves the app order separately from the pane layout")
                    run(browser, lambda page: check_no_room(page, base), {"width": 1440, "height": 360})
                    print("Edge: insufficient space leaves the layout unchanged")
                    run(browser, lambda page: check_keyboard_and_touch(page, base), desktop, has_touch=True)
                    print("Edge: keyboard and emulated touch placement passed")
                    run(browser, lambda page: check_system_tools(page, base), desktop)
                    print("Edge: system tool pinning, help, pane closing and host commands passed")
                    run(browser, lambda page: check_system_tool_panes(page, base), desktop)
                    print("Edge: appearance and feedback can be dropped, used and restored as panes")
                    run(browser, lambda page: check_appearance(page, base), desktop)
                    print("Edge: theme editor, wallpaper, ZIP round trip, zoom and layered icons passed")
                    run(browser, lambda page: check_system_tools_narrow(page, base), {"width": 390, "height": 844}, has_touch=True)
                    print("Edge: system tool picker and touch help passed at phone width")
                    browser.close()
            except Exception:
                log.seek(0)
                print(log.read()[-4000:], file=sys.stderr)
                raise
            finally:
                process.terminate()
                process.communicate(timeout=10)


if __name__ == "__main__":
    main()
