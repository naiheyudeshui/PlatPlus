"""Exercise real plugin gestures in Edge against an isolated database (ADR 0016)."""
from contextlib import closing
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import TimeoutError, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
# Refusals the checks provoke on purpose; any other 4xx/5xx response fails the run.
EXPECTED = {"409 POST /api/leases"}


def query(database, sql, *args):
    with closing(sqlite3.connect(database)) as con:
        return con.execute(sql, args).fetchall()


def gesture(page, action):
    """Run `action` and return the JSON of the /api/v2/gesture response it caused."""
    with page.expect_response(lambda response: response.url.endswith("/api/v2/gesture")) as answer:
        action()
    assert answer.value.ok, answer.value.text()
    return answer.value.json()


def call(page, function, action):
    """Run `action` and return the JSON of the /api/v2/call naming `function`."""
    with page.expect_response(lambda response: response.url.endswith("/api/v2/call")
                              and f'"{function}"' in (response.request.post_data or "")) as answer:
        action()
    assert answer.value.ok, answer.value.text()
    return answer.value.json()


def press(page, function, button, tries=4):
    """Click a timer control until it sends `function`: a timer drops clicks while it syncs."""
    for attempt in range(tries):
        try:
            with page.expect_response(lambda response: response.url.endswith("/api/v2/call")
                                      and f'"{function}"' in (response.request.post_data or ""),
                                      timeout=2500) as answer:
                button.click()
            assert answer.value.ok, answer.value.text()
            return answer.value.json()
        except TimeoutError:
            if attempt == tries - 1:
                raise


def drag_onto(page, source, target):
    target.wait_for()
    box = target.bounding_box()
    pointer_drag(page, source.bounding_box(), box["x"]+box["width"]/2, box["y"]+box["height"]/2)


def pointer_drag(page, source, x, y):
    page.mouse.move(source["x"]+source["width"]/2, source["y"]+source["height"]/2)
    page.mouse.down()
    page.mouse.move(x, y, steps=15)
    page.mouse.move(x, y+2)
    page.mouse.up()


def check(page, base, database):
    page.goto(base)
    task = page.locator(".study-task-row").filter(has_text="验证跨插件拖放")
    task.wait_for()
    tasks_table = query(database, "SELECT concrete FROM platplus_table_binding WHERE plugin_id='study.tasks' AND table_name='tasks'")[0][0]
    task_id, = query(database, f"SELECT id FROM {tasks_table} WHERE title='验证跨插件拖放'")[0]
    drag = task.locator(".study-task-drag-handle")
    tasks = page.locator('[data-plugin-id="study.tasks"]')
    tasks.get_by_role("button", name="打开任务搜索").click()
    search = tasks.get_by_role("combobox", name="搜索任务")
    search.fill("跨插")
    page.get_by_role("option", name="验证跨插件拖放").first.click()
    assert search.input_value() == "验证跨插件拖放"
    search.press("Escape")
    task.wait_for()
    check_calendar(page, database, tasks_table, task_id, drag)
    check_pomodoro(page, database, task_id, drag)
    check_stopwatch(page, database, task_id, drag)
    check_mindmap(page, database, task_id, drag)
    check_help(page)
    check_table(page, base, database, tasks_table, task_id)
    check_tools(page, base, database, tasks_table)
    check_connections(page, base, database)
    check_catalog_approval(page, base, database)


def reset(page):
    """Back to the initial layout, so the next panes are wide enough to use."""
    page.wait_for_load_state("networkidle")
    page.evaluate("localStorage.removeItem('platplus.official.layout.v1')")
    page.reload()
    page.locator(".study-task-row").first.wait_for()


def check_calendar(page, database, tasks_table, task_id, drag):
    """A task dropped on the time grid is placed by the calendar on the shared table; undo,
    stretch and the calendar's own edits are calls of calendar functions."""
    page.get_by_role("button", name="日历", exact=True).click()
    page.locator(".study-calendar-day-body").first.wait_for()
    calendar = page.locator('[data-plugin-id="study.calendar"]')
    calendar.get_by_role("button", name="搜索日程").click()
    search = calendar.get_by_role("combobox", name="搜索日程名称")
    search.fill("验证跨插件")
    assert "未安排" in page.get_by_role("option", name="验证跨插件拖放").first.inner_text()
    search.press("Escape")
    day_index = page.locator(".study-calendar-day-body").evaluate_all("""els => els.findIndex(el => {
      const r = el.getBoundingClientRect(), x = (r.left+r.right)/2;
      for (let y=200; y<950; y+=12) if (el.contains(document.elementFromPoint(x,y))) return true;
      return false;
    })""")
    assert day_index >= 0
    timed = page.locator(".study-calendar-day-body").nth(day_index)
    box = timed.bounding_box()
    x = box["x"] + box["width"]/2
    y = next(y for y in range(200, 950, 12) if timed.evaluate(
        "(el, point) => el.contains(document.elementFromPoint(...point))", [x, y]))
    result = gesture(page, lambda: pointer_drag(page, drag.bounding_box(), x, y))
    assert result["interaction"].endswith(":drop:event.place"), result
    start, duration = query(database, f"SELECT start_at,duration_min FROM {tasks_table} WHERE id=?", task_id)[0]
    assert start and duration == 40
    # The drop came from the page and its cells are recorded under the drop (ADR 0011).
    request, channel = query(database, """SELECT request_id,channel FROM platplus_operation_log
        WHERE operation='study.calendar:event.place'""")[0]
    assert channel == "page", channel
    assert query(database, "SELECT count(*) FROM platplus_cell_change WHERE request_id=? AND column_name='start_at'", request)[0][0] == 1
    # A resize from the keyboard is the stretch the host registered.
    calendar.locator(".study-calendar-event").filter(has_text="验证跨插件拖放").focus()
    handle = calendar.get_by_role("button", name="调整结束时间 验证跨插件拖放")
    handle.focus()
    page.keyboard.press("ArrowDown")
    stretched = gesture(page, lambda: page.keyboard.press("Enter"))
    assert stretched["interaction"].endswith(":stretch:event.resize"), stretched
    assert query(database, f"SELECT duration_min FROM {tasks_table} WHERE id=?", task_id)[0][0] > 40
    calendar.get_by_text("已保存计划", exact=True).wait_for()
    today = calendar.get_by_role("button", name="今天", exact=True)
    undone = gesture(page, lambda: today.press("Control+z"))
    assert undone["interaction"].endswith(":stretch:event.resize"), undone
    assert query(database, f"SELECT start_at,duration_min FROM {tasks_table} WHERE id=?", task_id)[0] == (start, 40)


def check_pomodoro(page, database, task_id, drag):
    """A task dropped on the timer prefills it; the session started from it keeps the task."""
    page.get_by_role("button", name="番茄钟", exact=True).click()
    timer = page.locator(".study-time-panel")
    event = timer.get_by_label("所做事宜")
    event.wait_for()
    # In a compact pane the category dropdown must not cover the task field.
    timer.get_by_role("button", name="计时类别").click()
    page.get_by_role("option", name="未分类").click()
    event.hover(trial=True)
    prefill = gesture(page, lambda: drag_onto(page, drag, event))
    assert prefill["function"] == "study.pomodoro:timer.start" and prefill["board"], prefill
    page.wait_for_function("document.querySelector('.study-time-panel input[aria-label=所做事宜]').value === '验证跨插件拖放'")
    started = call(page, "timer.start", lambda: timer.get_by_role("button", name="开始", exact=True).click())
    assert started["value"], started
    timer.get_by_text("任务：验证跨插件拖放", exact=True).wait_for()
    sessions = query(database, "SELECT subject__plugin,subject__key,status FROM ppv_study_pomodoro__sessions")
    assert sessions == [("study.tasks", task_id, "running")], sessions
    assert query(database, "SELECT channel FROM platplus_operation_log WHERE operation='study.pomodoro:timer.start'")[0][0] == "page"
    press(page, "timer.abandon", timer.get_by_role("button", name="放弃", exact=True))
    # The post-abandon timer.state refresh must finish before the next reload.
    timer.get_by_role("button", name="开始", exact=True).wait_for()


def check_stopwatch(page, database, task_id, drag):
    """A task dropped on an idle stopwatch starts it with the task kept as its subject;
    finishing it runs the chained call that writes the task's worklog (redesign 6.4)."""
    reset(page)
    page.get_by_role("button", name="秒表", exact=True).click()
    pane = page.locator('[data-plugin-id="study.stopwatch"]')
    watch = pane.locator('[data-pp-module="stopwatch"]')
    started = gesture(page, lambda: drag_onto(page, drag, watch))
    assert [item["function"] for item in started["results"]] == ["study.stopwatch:watch.start"], started
    assert [item["source"] for item in started["kept"]] == [task_id], started
    pane.get_by_text("验证跨插件拖放", exact=False).first.wait_for()
    call(page, "watch.finish", lambda: pane.get_by_role("button", name="结束并记录", exact=True).click())
    worklog = query(database, "SELECT seconds,source FROM pp_study_tasks__worklog WHERE task_id=?", task_id)
    assert len(worklog) == 1 and worklog[0][1] == "stopwatch", worklog


def check_mindmap(page, database, task_id, drag):
    """Nodes move inside the tree with the mindmap's own function; a task dropped on a node is
    attached to it and the node shows it."""
    reset(page)
    page.get_by_role("button", name="思维导图", exact=True).click()
    pane = page.locator('[data-plugin-id="study.mindmap"]')
    pane.get_by_text("知识导图", exact=True).first.dblclick()
    pane.get_by_text("来源节点", exact=True).first.wait_for()
    ids = dict(query(database, "SELECT title,id FROM ppv_study_mindmap__nodes WHERE title IN ('交互演示','来源节点','接收节点')"))
    node = lambda title: pane.locator(f'.wb-tree-graph-node[data-node-id="{ids[title]}"]')
    node("来源节点").wait_for()
    node("接收节点").wait_for()

    def drag_node(fraction):
        boxes = page.wait_for_function("""ids => {
          const box = id => document.querySelector(`.wb-tree-graph-node[data-node-id="${id}"] .wb-tree-node-background`)?.getBoundingClientRect().toJSON();
          const found = ids.map(box);
          return found.every(item => item && item.width) && !document.querySelector('.wb-tree-drop-shift') && found;
        }""", arg=[ids["来源节点"], ids["接收节点"]])
        source_box, target_box = boxes.json_value()
        def drag_to_target():
            start = (source_box["x"] + source_box["width"] / 5, source_box["y"] + source_box["height"] / 2)
            end = (target_box["x"] + target_box["width"] / 5, target_box["y"] + target_box["height"] * fraction)
            page.mouse.move(*start)
            page.mouse.down()
            page.mouse.move(*end, steps=20)
            preview = "is-drop-before" if fraction < .28 else "is-drop-parent"
            pane.locator(f'.wb-tree-graph-node[data-node-id="{ids["接收节点"]}"].{preview}').wait_for(timeout=2000)
            page.mouse.up()

        moved = gesture(page, drag_to_target)
        assert any(item["function"] == "study.mindmap:node.move" for item in moved["results"]), moved
        page.wait_for_load_state("networkidle")
    parent = lambda: query(database, "SELECT parent_id FROM ppv_study_mindmap__nodes WHERE id=?", ids["来源节点"])[0][0]
    drag_node(.17)
    assert parent() == ids["交互演示"]
    page.wait_for_function("""ids => {
      const node = id => document.querySelector(`.wb-tree-graph-node[data-node-id="${id}"]`);
      const source = node(ids[0]), target = node(ids[1]);
      return source && target && source.getBoundingClientRect().top < target.getBoundingClientRect().top &&
        !document.querySelector('.wb-tree-drop-shift');
    }""", arg=[ids["来源节点"], ids["接收节点"]])
    drag_node(.5)
    assert parent() == ids["接收节点"]
    target = node("交互演示")
    # Wait for the moved tree to redraw and settle before measuring its root.
    target.hover(trial=True)
    attached = gesture(page, lambda: drag_onto(page, drag, target))
    assert attached["kept"] == [{"attachable": "tasks", "owner": ids["交互演示"], "source": task_id}], attached
    refs = query(database, "SELECT tasks FROM ppv_study_mindmap__nodes WHERE id=?", ids["交互演示"])[0][0]
    assert task_id in refs, refs
    # The gesture refreshes the target immediately. The host's change feed can
    # independently refresh it again. Let that notification arrive first.
    with page.expect_response(lambda response: urlsplit(response.url).path == "/api/changes"):
        pass
    relations = pane.get_by_role("button", name="显示联动")
    relations.click()
    target.locator(".pp-rel-link").wait_for()
    assert relations.get_attribute("aria-pressed") == "true"
    assert "pp-rel-quiet" in node("来源节点").get_attribute("class")
    target.locator(".pp-rel-link").click()
    details = page.get_by_role("dialog", name="节点联动")
    details.get_by_text("验证跨插件拖放", exact=False).wait_for()
    details.get_by_role("button", name="关闭").click()
    relations.click()
    target.locator(".pp-rel-link").wait_for(state="detached")
    # Graph nodes carry the module annotation the gesture layer reads.
    assert pane.locator(f'.wb-tree-graph-node[data-pp-key="{ids["来源节点"]}"]').count() == 1


def check_help(page):
    tasks = page.locator('[data-plugin-id="study.tasks"]')
    page.locator('#system-tools [data-system-tool="system.help"]').drag_to(
        tasks.get_by_role("button", name="新增任务", exact=True))
    help_dialog = page.get_by_role("dialog", name="操作帮助")
    help_dialog.get_by_role("heading", name="新增任务", exact=True).wait_for()
    assert help_dialog.locator("#task-title").inner_text() == "填写标题"
    help_dialog.get_by_role("button", name="编辑补充说明").click()
    help_dialog.get_by_label("工作区 Markdown").fill("**本地验证说明**")
    help_dialog.get_by_role("button", name="保存补充说明").click()
    help_dialog.get_by_text("本地验证说明", exact=True).wait_for()
    help_dialog.get_by_role("button", name="关闭帮助").click()
    page.locator('#system-tools [data-system-tool="system.help"]').click()
    manual = page.get_by_role("dialog", name="完整帮助手册")
    manual.get_by_role("combobox", name="查找手册章节").fill("图标")
    manual.get_by_role("option").first.click()
    manual.get_by_role("article").get_by_role("heading", name="插件图标与主题配色").wait_for()
    manual.get_by_role("button", name="关闭帮助").click()


def check_table(page, base, database, tasks_table, task_id):
    """The catalog opens a general table on the task table; an inline edit is a recorded
    binding write (ADR 0011, 0012). A row another pane is editing cannot be edited, and the
    table reloads when another caller changes it (ADR 0014)."""
    reset(page)
    page.get_by_role("button", name="表目录", exact=True).click()
    page.locator(f'[data-plugin-id="study.table-catalog"] .nav-item[data-item-id="{tasks_table}"]').first.click()
    grid = page.locator('.wb-bsp-leaf[data-plugin-id="study.table-grid"]').last
    grid.locator("tbody tr").first.wait_for()
    assert grid.get_by_label("选择表或视图").input_value() == tasks_table
    headers = grid.locator("thead th").all_inner_texts()
    row = grid.locator("tbody tr").filter(has=page.locator("td", has_text=task_id))
    def edit(column, value):
        cell = row.locator("td").nth(headers.index(column))
        cell.dblclick()
        cell.locator("input").fill(value)
        cell.locator("input").press("Enter")
    row.locator("td").nth(headers.index("note")).dblclick()
    grid.get_by_text("编辑已锁定", exact=False).wait_for()
    grid.locator(".wb-grid-lock").click()
    edit("note", "表格里写的备注")
    grid.get_by_text("已保存 note。", exact=True).wait_for()
    assert query(database, f"SELECT note FROM {tasks_table} WHERE id=?", task_id)[0][0] == "表格里写的备注"
    entry, channel = query(database, """SELECT entry,channel FROM platplus_operation_log
        WHERE operation='records.update' ORDER BY rowid DESC LIMIT 1""")[0]
    assert (entry, channel) == ("binding", "page")
    other = {"X-PlatPlus-Plugin": "study.calendar", "X-PlatPlus-Instance": "calendar-elsewhere"}
    held = page.request.post(base + "/api/leases", headers=other, data={
        "op": "acquire", "label": "计划", "items": [{"table": tasks_table, "key": task_id}]}).json()
    row.locator("td").nth(headers.index("title")).dblclick()
    page.locator('.pp-notice[data-level="lock"]').filter(has_text="calendar-elsewhere").wait_for()
    assert row.locator("td input").count() == 0
    page.locator('.pp-notice[data-level="lock"] .pp-notice-close').first.click()
    page.request.post(base + "/api/leases", headers=other, data={"op": "release", "group": held["group"]})
    renamed = page.request.post(base + "/api/v2/call", data={
        "plugin": "study.tasks", "function": "task.update", "this": task_id, "args": {"values": {"title": "外部改名"}},
        "requestId": "browser-feed"})
    assert renamed.ok, renamed.text()
    row = grid.locator("tbody tr").filter(has=page.locator("td", has_text=task_id))
    row.locator("td", has_text="外部改名").wait_for()
    grid.get_by_text("已刷新", exact=False).wait_for()
    row.locator("td").nth(headers.index("id")).dblclick()
    grid.get_by_text("id 是主键，不能修改。", exact=True).wait_for()


def check_tools(page, base, database, tasks_table):
    """Metrics add a custom SQL metric as a recorded page write; the trigger panel lists
    the triggers the host compiled; table print reads through its binding."""
    reset(page)
    page.get_by_role("button", name="指标栏", exact=True).click()
    metrics = page.locator('.wb-bsp-leaf[data-plugin-id="study.metrics"]').last
    metrics.locator(".wb-metric-card").first.wait_for()
    metrics.locator(".wb-metrics-settings-toggle").click()
    metrics.locator(".wb-metric-add-card").click()
    dialog = page.locator("dialog.wb-metric-dialog[open]")
    dialog.locator("select[name=source]").select_option("custom")
    dialog.locator("input[name=label]").fill("全部任务")
    dialog.locator("input[name=id]").fill("tasks_all")
    dialog.locator("textarea[name=sql]").fill(f"SELECT COUNT(*) FROM {tasks_table}")
    dialog.locator("button[value=submit]").click()
    approval = page.get_by_role("dialog", name="申请指标读取权限")
    approval.get_by_text(tasks_table, exact=False).wait_for()
    with page.expect_response(lambda response: response.url.endswith("/api/metric/access/request")) as submitted:
        approval.get_by_role("button", name="提交申请").click()
    assert submitted.value.ok, submitted.value.text()
    grant = submitted.value.json()
    assert grant["state"] == "pending"
    assert metrics.locator('.wb-metric-card[data-metric-id="tasks_all"]').count() == 0
    dialog.get_by_text("已提交读取申请", exact=False).wait_for()
    response = page.request.post(base + "/api/v2/access/decide",
                                 data={"requestId": grant["requestId"], "state": "approved"})
    assert response.ok, response.text()
    dialog.locator("button[value=submit]").click()
    metrics.locator('.wb-metric-card[data-metric-id="tasks_all"] .wb-metric-value').wait_for()
    count = query(database, f"SELECT COUNT(*) FROM {tasks_table}")[0][0]
    assert query(database, """SELECT channel FROM platplus_operation_log WHERE operation='study.metrics:metrics.saveDashboard'
                              ORDER BY rowid DESC LIMIT 1""")[0][0] == "page"
    assert metrics.locator('.wb-metric-card[data-metric-id="tasks_all"] .wb-metric-value').inner_text() == str(count)
    metrics.locator(".wb-metrics-settings-toggle").click()

    page.get_by_role("button", name="SQLite 触发器", exact=True).click()
    triggers = page.locator('.wb-bsp-leaf[data-plugin-id="official.sqlite-triggers"]').last
    triggers.locator(".trigger-card").first.wait_for()
    triggers.get_by_role("button", name="显示写入记录触发器").click()
    triggers.locator('.trigger-card[data-kind="audit"]').first.wait_for()
    triggers.get_by_role("button", name="新建触发器").click()
    triggers.get_by_label("触发器 SQL").fill(
        f"CREATE TRIGGER browser_note AFTER UPDATE OF status ON {tasks_table} BEGIN "
        f"UPDATE {tasks_table} SET note = 'status ' || NEW.status WHERE id = NEW.id; END")
    triggers.get_by_role("button", name="预览影响").click()
    triggers.locator(".trigger-preview").get_by_text(f"{tasks_table}.note", exact=True).wait_for()
    triggers.get_by_role("button", name="创建", exact=True).click()
    created = triggers.locator('.trigger-card[data-kind="user"]').filter(has_text="browser_note")
    created.get_by_text("用户", exact=False).first.wait_for()
    assert query(database, "SELECT origin_kind FROM platplus_module WHERE name='browser_note'")[0][0] == "user"
    remove = created.get_by_role("button", name="删除")
    check_cancel(page, remove, "删除触发器", "browser_note", "/api/triggers/delete")
    assert query(database, "SELECT name FROM sqlite_schema WHERE type='trigger' AND name='browser_note'")
    remove.click()
    page.get_by_role("dialog", name="删除触发器").get_by_role("button", name="删除").click()
    triggers.get_by_text("已删除 browser_note", exact=True).wait_for()

    page.get_by_role("button", name="打印表格", exact=True).click()
    printer = page.locator('.wb-bsp-leaf[data-plugin-id="official.table-print"]').last
    printer.get_by_label("选择要打印的表或视图").select_option(tasks_table)
    printer.get_by_text(f"{tasks_table} · {count} 行", exact=False).wait_for()
    assert printer.get_by_role("button", name="打印", exact=True).is_enabled()


def check_connections(page, base, database):
    """数据与连接: the shared task table, a preset interaction stopped and restored, references."""
    rule = "study.tasks.taskCard>study.calendar.timeGrid:drop:event.place"
    effective = lambda: {item["id"] for item in page.request.get(base + "/api/v2/interactions").json()["interactions"]
                         if item["effective"]}
    assert rule in effective()
    page_group = page.locator('[data-dock-group="pages"]')
    assert page_group.locator('.wb-page-templates-button').count() == 1
    assert page_group.get_by_role('button', name='数据与连接', exact=True).count() == 0
    open_plugin_manager(page).get_by_role('button', name='工作区数据与连接', exact=True).click()
    panel = page.get_by_role("dialog", name="数据与连接")
    shared = panel.locator('[data-binding="study.calendar:events"]')
    shared.get_by_text("同表插件：任务列表", exact=False).wait_for()
    panel.get_by_role("tab", name="交互").click()
    entry = panel.locator(f'[data-interaction="{rule}"]')
    entry.get_by_text("已确认 · 工作台预设", exact=True).wait_for()
    entry.get_by_role("button", name="停用", exact=True).click()
    panel.locator(f'[data-interaction="{rule}"][data-status="rejected"]').wait_for()
    assert rule not in effective()
    panel.locator(f'[data-interaction="{rule}"]').get_by_role("button", name="恢复", exact=True).click()
    panel.locator(f'[data-interaction="{rule}"][data-status="confirmed"]').wait_for()
    assert rule in effective()
    assert query(database, "SELECT decided_by FROM platplus_interaction WHERE id=?", rule)[0][0] == "user"
    panel.get_by_role("tab", name="引用").click()
    reference = panel.locator("[data-reference]").filter(has_text="思维导图 · nodes.tasks")
    reference.get_by_role("button", name="查看引用").click()
    reference.locator("li").filter(has_text="任务列表:").first.wait_for()
    panel.get_by_role("button", name="关闭", exact=True).click()


def check_cancel(page, button, title, item, path):
    """Cancellation must not submit a write and should restore keyboard focus."""
    writes = []
    def observe(request):
        if request.method == "POST" and urlsplit(request.url).path == path:
            writes.append(path)
    page.on("request", observe)
    try:
        button.click()
        prompt = page.get_by_role("dialog", name=title)
        prompt.get_by_text(item, exact=False).wait_for()
        prompt.get_by_role("button", name="取消").click()
        prompt.wait_for(state="detached")
        assert button.evaluate("(el) => document.activeElement === el")
        assert not writes, writes
    finally:
        page.remove_listener("request", observe)


def open_plugin_manager(page):
    page.locator(".app-launcher-button").click()
    page.locator(".wb-launcher-search-toggle").click()
    page.locator(".wb-launcher-panel-search").fill("插件管理")
    page.locator('.wb-launcher-result[data-plugin-id="official.plugin-manager"]').click()
    return page.locator('.wb-plugin-manager')


def check_catalog_approval(page, base, database):
    """A newly added table is visible to the catalog only while its specific grant is active."""
    table = "browser_catalog_scope"
    with closing(sqlite3.connect(database)) as con, con:
        con.execute(f"CREATE TABLE {table} (id TEXT PRIMARY KEY, private_label TEXT)")
    listing = base + "/api/v2/service/schema.list?plugin=study.table-catalog"

    def listed():
        response = page.request.get(listing)
        assert response.ok, response.text()
        return next((item for item in response.json()["objects"] if item["name"] == table), None)

    assert listed() is None
    manager = open_plugin_manager(page)
    card = manager.get_by_role("article", name="表目录", exact=True)
    card.wait_for()
    search = manager.get_by_role("combobox", name="搜索插件")
    search.fill("表目录")
    option = page.get_by_role("option").filter(has_text="study.table-catalog")
    assert "已安装" in option.inner_text()
    assert manager.get_by_role("article").count() == 1
    search.fill("STUDY.TABLE-CATALOG")
    option.wait_for()
    search.press("ArrowDown")
    search.press("Enter")
    assert card.evaluate("(el) => document.activeElement === el")
    check_cancel(page, card.get_by_role("button", name="卸载"), "卸载插件", "study.table-catalog",
                 "/api/v2/service/plugins.manage")
    card.get_by_role("button", name="数据与连接").click()
    dialog = page.get_by_role("dialog", name="表目录 · 数据与连接")
    dialog.get_by_role("tab", name="授权").click()
    dialog.get_by_label("实际表或视图").select_option(table)
    dialog.get_by_role("checkbox", name="id", exact=True).check()
    dialog.get_by_label("用途", exact=True).fill("验收新增表只开放 ID")
    dialog.get_by_role("button", name="提交申请").click()
    approval = dialog.get_by_role("region", name="验收新增表只开放 ID")
    approval.get_by_text("待批准", exact=True).wait_for()
    assert listed() is None
    approval.get_by_role("button", name="批准", exact=True).click()
    approval.get_by_text("已批准", exact=True).wait_for()
    assert [column["name"] for column in listed()["columns"]] == ["id"]
    approval.get_by_role("button", name="撤销授权").click()
    approval.get_by_text("已撤销", exact=True).wait_for()
    assert listed() is None
    dialog.get_by_role("button", name="关闭", exact=True).click()


def main():
    with tempfile.TemporaryDirectory(prefix="platplus-official-") as directory:
        temp = Path(directory)
        relocated = temp / "source"
        shutil.copytree(ROOT, relocated, ignore=shutil.ignore_patterns(
            ".git", ".venv", "node_modules", "build", "data", "__pycache__", "*.sqlite", "*.sqlite-*"))
        database_dir = temp / "data"
        process = subprocess.Popen([
            sys.executable, "-X", "utf8", "-B", str(relocated/"apps/workbench/serve.py"), "--port", "0",
            "--seed", "--data-dir", str(database_dir),
        ], cwd=temp, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
        try:
            line = process.stdout.readline().strip()
            base = line.split("PlatPlus: ", 1)[-1]
            if urlsplit(base).hostname != "127.0.0.1":
                raise RuntimeError(line+" "+process.stderr.read())
            with sync_playwright() as browser_tools:
                edge = browser_tools.chromium.launch(channel="msedge")
                page = edge.new_page(viewport={"width": 1750, "height": 1050})
                page.set_default_timeout(8000)
                try:
                    errors = []
                    page.on("pageerror", lambda error: errors.append(str(error)))
                    # Background requests count too: a missing icon or a failing lease
                    # leaves the main flow working but is still a delivery defect.
                    page.on("response", lambda response: response.status >= 400 and errors.append(
                        f"{response.status} {response.request.method} {urlsplit(response.url).path}"))
                    page.on("requestfailed", lambda request: errors.append(
                        f"failed {request.method} {urlsplit(request.url).path}: {request.failure} {(request.post_data or '')[:160]}"))
                    trace = []
                    if "--shot" in sys.argv:
                        page.on("request", lambda request: "/api/v2" in request.url and trace.append(
                            f"{urlsplit(request.url).path} {(request.post_data or '')[:160]}"))
                        page.on("console", lambda message: trace.append(f"console {message.type}: {message.text}"))
                    try:
                        check(page, base, database_dir / "platplus-workbench.sqlite")
                    except Exception:
                        if "--shot" in sys.argv:
                            page.screenshot(path=str(ROOT / "build/official-browser-failure.png"))
                            print("\n".join(trace[-15:]), "\n", "\n".join(errors))
                        raise
                    unexpected = [error for error in errors if error not in EXPECTED]
                    assert not unexpected, unexpected
                finally:
                    if "--keep" not in sys.argv:
                        edge.close()
            print("Edge: task, calendar and manual search, calendar drop, stretch and undo, timer prefill and linked session, stopwatch drop and chained worklog, mindmap moves and relation details, "
                  "Markdown help, table catalog and grid edits, metrics, triggers, table print, 数据与连接 and scoped approval passed")
        finally:
            process.terminate()
            _, diagnostics = process.communicate(timeout=10)
            if diagnostics:
                print(diagnostics, file=sys.stderr)


if __name__ == "__main__":
    main()
