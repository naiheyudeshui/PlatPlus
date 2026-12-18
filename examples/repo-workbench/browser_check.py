"""Exercise repository help, requirements and transfers in disposable Edge workspaces."""

import json
import tempfile
from contextlib import contextmanager
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from run import start_server


@contextmanager
def example(directory, *, empty=False):
    server = start_server(0, directory, empty=empty)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f'http://127.0.0.1:{server.server_port}/'
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def transfer_pane(page):
    page.locator('.app-launcher-button').click()
    page.locator('.wb-launcher-result[data-plugin-id="study.repository-bundles"]').click()
    return page.locator('[data-plugin-id="study.repository-bundles"]')


def outline(pane):
    pane.get_by_label('切换到大纲').click()


def check(page, seeded_url, empty_url, directory):
    page.goto(seeded_url)
    source = transfer_pane(page)
    source.get_by_role('button', name='导出 JSON').wait_for()
    with page.expect_download() as transfer:
        source.get_by_role('button', name='导出 JSON').click()
    path = directory / 'example.json'
    transfer.value.save_as(path)
    bundle = json.loads(path.read_text(encoding='utf-8'))
    bundle['configuration']['interaction']['enabled'] = False
    path.write_text(json.dumps(bundle, ensure_ascii=False), encoding='utf-8')

    page.goto(empty_url)
    target = transfer_pane(page)
    target.get_by_label('选择要导入的 JSON 文件').set_input_files(path)
    target.get_by_role('button', name='预览合并').click()
    target.get_by_text('预览完成，可以确认合并。').wait_for()
    target.get_by_text('新增 7 条记录，已有 0 条相同记录，附带 1 条引用。').wait_for()
    target.get_by_role('button', name='确认合并').click()
    target.get_by_text('合并完成。').wait_for()
    assert page.request.get(f'{empty_url}api/repository-bundles/export').json()['configuration']['interaction']['enabled']

    requirement = page.locator('[data-plugin-id="study.requirements"]')
    outline(requirement)
    requirement.get_by_text('统一仓库入口', exact=False).first.wait_for()
    requirement.get_by_text('会议记录', exact=False).first.wait_for()

    page.reload()
    outline(requirement)
    requirement.get_by_text('会议记录', exact=False).first.wait_for()
    target.get_by_label('选择要导入的 JSON 文件').set_input_files(path)
    target.get_by_role('button', name='预览合并').click()
    target.get_by_text('预览完成，可以确认合并。').wait_for()
    target.get_by_label('同时应用包内的导图拖放连接设置').check()
    assert target.get_by_role('button', name='确认合并').is_disabled()
    target.get_by_role('button', name='预览合并').click()
    target.get_by_text('预览完成，可以确认合并。').wait_for()
    target.get_by_role('button', name='确认合并').click()
    target.get_by_text('合并完成。').wait_for()
    exported = page.request.get(f'{empty_url}api/repository-bundles/export').json()
    assert not exported['configuration']['interaction']['enabled']
    assert len(exported['references']) == 1
    requirement.get_by_text('会议记录', exact=True).wait_for()

    # Select a whole requirement node from the incoming version.
    changed = next(row for row in bundle['plugins']['study.requirements']['nodes'] if row['req_id'] == 'REQ-DEMO-001')
    changed['title'] = '从包内更新的需求标题'
    path.write_text(json.dumps(bundle, ensure_ascii=False), encoding='utf-8')
    target.get_by_label('同时应用包内的导图拖放连接设置').uncheck()
    target.get_by_label('选择要导入的 JSON 文件').set_input_files(path)
    target.get_by_role('button', name='预览合并').click()
    node = target.get_by_role('group', name='REQ-DEMO-001', exact=True)
    node.get_by_text('本地版本', exact=True).wait_for()
    node.get_by_text('从包内更新的需求标题', exact=True).wait_for()
    node.get_by_role('combobox').select_option('incoming')
    target.get_by_role('button', name='预览合并').click()
    target.get_by_text('预览完成，可以确认合并。').wait_for()
    target.get_by_role('button', name='确认合并').click()
    target.get_by_text('合并完成。').wait_for()
    requirement.get_by_role('button', name='REQ-DEMO-001 [待验证] 从包内更新的需求标题', exact=True).wait_for()


def check_drag(page, seeded_url):
    page.goto(seeded_url)
    map_pane = page.locator('[data-plugin-id="study.mindmap"]')
    map_pane.get_by_text('知识导图', exact=True).first.dblclick()
    map_pane.get_by_label('切换到大纲').click()
    source = map_pane.locator('button.wb-tree-outline-title').filter(has_text='把验收步骤补到仓库')
    requirements = page.locator('[data-plugin-id="study.requirements"]')
    outline(requirements)
    target = requirements.get_by_role('button', name='[待定] REQ-DEMO-002 追踪验收步骤的来源', exact=True)
    with page.expect_response(lambda response: response.url.endswith('/api/v2/gesture')) as response:
        source.drag_to(target)
    assert response.value.ok, response.value.text()
    assert response.value.json()['kept'] == [{'attachable': 'evidence', 'owner': 'REQ-DEMO-002',
                                              'source': 'demo-source-followup'}]
    evidence = requirements.get_by_role('list', name='REQ-DEMO-002 的来源')
    evidence.get_by_text('把验收步骤补到仓库', exact=True).wait_for()
    requirements.get_by_label('显示联动').click()
    requirements.locator('.wb-tree-outline .pp-rel-badge').first.click()
    page.get_by_role('dialog',name='节点联动').get_by_text('导图 1').wait_for()
    page.get_by_role('dialog',name='节点联动').get_by_label('关闭').click()
    requirements.get_by_label('显示联动').click()
    page.wait_for_load_state('networkidle')
    page.reload()
    outline(requirements)
    evidence.get_by_text('把验收步骤补到仓库', exact=True).wait_for()


def check_scoped_export(page, seeded_url, directory):
    page.goto(seeded_url)
    transfer = transfer_pane(page)
    scope = transfer.get_by_label('导出范围')
    scope.select_option('demo-requirements')
    with page.expect_download() as download:
        transfer.get_by_role('button', name='导出 JSON').click()
    path = directory / 'selected-tree.json'
    download.value.save_as(path)
    bundle = json.loads(path.read_text(encoding='utf-8'))
    requirements = bundle['plugins']['study.requirements']
    assert [tree['id'] for tree in requirements['trees']] == ['demo-requirements']
    assert requirements['nodes'] and bundle['references']
    assert [rule['id'] for rule in bundle['configuration']['interactions']] == ['mindmap>requirements']
    transfer.get_by_text('已导出所选需求树', exact=False).wait_for()


def check_discussion(page, seeded_url):
    page.goto(seeded_url)
    pane = page.locator('[data-plugin-id="study.requirements"]')
    pane.get_by_role('button', name='新建需求', exact=True).click()
    pane.get_by_label('需求编号').fill('Q-DEMO-003')
    pane.get_by_label('父需求').fill('REQ-DEMO-002')
    page.get_by_role('option').filter(has_text='REQ-DEMO-002').click()
    pane.get_by_label('需求标题').fill('表怎么选？')
    pane.get_by_label('正文 Markdown').fill('如何选到团队导图的表？')
    pane.get_by_role('button', name='保存需求').click()
    discussion = pane.get_by_role('region', name='讨论记录')
    discussion.get_by_role('heading', name='第 1 轮').wait_for()

    def save(section, text):
        discussion.get_by_label('讨论操作').select_option(section)
        discussion.get_by_label('本轮内容').fill(text)
        discussion.get_by_role('button', name='保存本轮内容').click()
        discussion.get_by_text(text, exact=True).wait_for()

    save('reply', '两个来源会有相同编号吗？')
    save('response', '会。调用时带来源编号。')
    save('next', '是否按落点窗格选择来源？')
    save('reply', '确认按落点窗格选。')
    save('response', '将落点来源纳入调用参数。')
    save('conclusion', '以落点窗格选中的来源为准。')
    page.reload()
    outline(pane)
    pane.get_by_role('button', name='Q-DEMO-003 [已答] 表怎么选？', exact=True).click()
    for heading in ('第 1 轮', '第 2 轮', '结论'):
        discussion.get_by_role('heading', name=heading).wait_for()
    assert discussion.get_by_role('button', name='保存本轮内容').is_hidden()


def check_plugin_tools(page, seeded_url, empty_url, directory):
    page.goto(seeded_url)
    req = page.locator('[data-plugin-id="study.requirements"]')
    outline(req)
    req.get_by_role('button', name='[待定] REQ-DEMO-002 追踪验收步骤的来源', exact=True).click()
    req.get_by_text('REQ-DEMO-002 · 待定', exact=True).wait_for()
    req.get_by_role('button',name='返回',exact=True).click()
    req.get_by_label('切换到树图').click()
    node = req.locator('.wb-tree-graph-node[data-pp-key="REQ-DEMO-002"]')
    node.wait_for()
    assert node.get_attribute('data-requirement-status') == 'OPEN'
    assert node.locator('.wb-tree-node-background').evaluate('(el) => getComputedStyle(el).fill').startswith('url(')
    node.locator('.wb-tree-node-background').click(position={'x':8,'y':16})
    with page.expect_download() as download:
        req.get_by_role('button', name='导出所选节点').click()
    requirements_path = directory / 'branch.json'
    download.value.save_as(requirements_path)
    bundle = json.loads(requirements_path.read_text(encoding='utf-8'))
    ids = {row['req_id'] for row in bundle['plugins']['study.requirements']['nodes']}
    assert 'Q-DEMO-002' in ids and 'Q-DEMO-001' not in ids
    mindmap = page.locator('[data-plugin-id="study.mindmap"]')
    mindmap.get_by_label('设置：知识导图').click()
    with page.expect_download() as download:
        mindmap.get_by_role('button', name='导出导图').click()
    mindmap_path = directory / 'map.json'
    download.value.save_as(mindmap_path)
    transfer_pane(page)
    page.get_by_role('button', name='页面组合', exact=True).click()
    dialog = page.get_by_role('dialog', name='页面组合与复用')
    dialog.get_by_label('页面组合名称').fill('图标验证')
    dialog.get_by_role('button', name='保存当前布局').click()
    dialog.get_by_text('图标验证', exact=True).wait_for()
    verify_icons = """els => els.map(el => el.style.maskImage || el.style.webkitMaskImage)"""
    masks = dialog.locator('.wb-layout-tile .wb-icon-tint').evaluate_all(verify_icons)
    for plugin in ('study.mindmap', 'study.requirements', 'study.repository-bundles'):
        assert any(f'/plugins/{plugin}/assets/icon.svg' in mask for mask in masks), masks
    page.reload()
    page.get_by_role('button', name='页面组合', exact=True).click()
    dialog.get_by_text('图标验证', exact=True).wait_for()
    assert dialog.locator('.wb-layout-tile .wb-icon-tint').evaluate_all(verify_icons) == masks

    page.goto(empty_url)
    for pane, title, path in ((mindmap, '导入导图', mindmap_path), (req, '导入需求', requirements_path)):
        pane.get_by_role('button', name=title, exact=True).click()
        importer = page.get_by_role('dialog', name=title, exact=True)
        importer.get_by_label('选择要导入的 JSON 文件').set_input_files(path)
        importer.get_by_role('button', name='预览合并').click()
        importer.get_by_text('预览完成，可以确认合并。').wait_for()
        importer.get_by_role('button', name='确认合并').click()
        importer.get_by_text('合并完成。').wait_for()
        importer.get_by_role('button', name='关闭').click()
    req.get_by_role('button', name='[待定] REQ-DEMO-002 追踪验收步骤的来源', exact=True).wait_for()


def check_binding_profiles(page, url):
    page.goto(url)
    page.locator('[data-plugin-id="study.requirements"] .pp-requirements').wait_for()
    page.locator('.app-launcher-button').click()
    page.locator('.wb-launcher-search-toggle').click()
    page.locator('.wb-launcher-panel-search').fill('插件管理')
    page.locator('.wb-launcher-result[data-plugin-id="official.plugin-manager"]').click()
    pane = page.locator('[data-plugin-id="official.plugin-manager"]')
    card = pane.locator('article').filter(has_text='study.requirements')
    card.get_by_role('button', name='数据与连接').click()
    dialog = page.get_by_role('dialog', name='需求管理 · 数据与连接')
    dialog.get_by_role('textbox', name='配置名称').fill('单独演示')
    dialog.get_by_label('trees', exact=True).select_option('')
    dialog.get_by_label('nodes', exact=True).select_option('')
    dialog.get_by_role('button', name='预览新配置').click()
    dialog.get_by_role('button', name='保存配置').click()
    dialog.get_by_role('button', name='预览切换').click()
    dialog.get_by_role('button', name='确认切换').click()
    dialog.locator('p').filter(has_text='单独演示').filter(has_text='当前使用').wait_for()
    dialog.get_by_role('tab', name='授权').click()
    dialog.get_by_text('该插件还没有登记的授权申请。').wait_for()


def check_local_requirement_edits(page, url):
    page.goto(url)
    pane = page.locator('[data-plugin-id="study.requirements"]')
    pane.get_by_role('button', name='[待验证] REQ-DEMO-001 统一仓库入口', exact=True).wait_for()
    pane.get_by_role('button', name='新建需求', exact=True).click()
    pane.get_by_label('需求编号').fill('REQ-DEMO-909')
    pane.get_by_label('需求标题').fill('移动测试')
    pane.get_by_role('button', name='保存需求').click()
    row = pane.get_by_role('button', name='REQ-DEMO-909 移动测试', exact=True)
    pane.get_by_label('移动需求', exact=True).click()
    pane.get_by_label('移动到').fill('REQ-DEMO-001')
    page.get_by_role('option').filter(has_text='REQ-DEMO-001').click()
    pane.get_by_role('button', name='移动需求').click()
    pane.get_by_text('位置已更新').wait_for()
    page.reload()
    outline(pane)
    row.click()
    pane.get_by_label('移动需求', exact=True).click()
    assert pane.get_by_label('移动到').input_value() == 'REQ-DEMO-001'
    pane.get_by_role('button', name='返回',exact=True).click()
    pane.get_by_role('button', name='删除需求').click()
    page.get_by_role('dialog', name='删除需求').get_by_role('button', name='删除', exact=True).click()
    pane.get_by_text('需求已删除').wait_for()
    row.wait_for(state='detached')


def check_requirement_search(page, url):
    page.goto(url)
    pane = page.locator('[data-plugin-id="study.requirements"]')
    outline(pane)
    parent = pane.get_by_role('button', name='展开或收起 [待验证] REQ-DEMO-001 统一仓库入口', exact=True)
    title = '[待定] REQ-DEMO-002 追踪验收步骤的来源'
    node = pane.get_by_role('button', name=title, exact=True)
    parent.click()
    expect(node).to_be_hidden()

    # Search text that occurs only in the body of the collapsed child.
    pane.get_by_role('button', name='查找', exact=True).click()
    query = pane.get_by_role('combobox', name='查找标题或节点内容')
    query.fill('检查来源是否仍在')
    options = page.get_by_role('listbox', name='查找标题或节点内容').get_by_role('option')
    expect(options).to_have_count(1)
    expect(options).to_contain_text(title)
    expect(options).to_contain_text('统一仓库入口')
    options.click()
    expect(parent).to_have_attribute('aria-expanded', 'true')
    expect(node).to_have_attribute('aria-current', 'true')
    pane.locator('.wb-tree-find-panel').get_by_role('button', name='关闭').click()

    node.click()
    article = pane.get_by_role('article')
    article.get_by_text('检查来源是否仍在', exact=False).first.wait_for()
    raw = article.locator('details pre')
    expect(raw).to_be_hidden()
    article.get_by_text('查看正文 Markdown', exact=True).click()
    expect(raw).to_be_visible()
    expect(raw).to_contain_text('req_id: REQ-DEMO-002')
    pane.get_by_role('button', name='返回', exact=True).click()
    expect(node).to_be_visible()
    expect(node).to_have_attribute('aria-current', 'true')
    expect(node).to_be_focused()


def check_help_catalog(page, url):
    page.goto(url)
    page.locator('#system-tools [data-system-tool="system.help"]').click()
    manual = page.get_by_role('dialog', name='完整帮助手册')
    manual.get_by_role('button', name='仓库管理平台帮助').click()
    for title in ('插件开发帮助规范', '仓库需求开发管理', '仓库文件结构及规范说明', '应用帮助文档'):
        manual.get_by_role('button', name=title, exact=True).click()
        manual.get_by_role('article').get_by_role('heading', name=title).wait_for()
    manual.get_by_role('button', name='仓库需求开发管理').click()
    manual.get_by_role('link', name='需求管理手册', exact=True).click()
    manual.get_by_role('article').get_by_role('heading', name='在仓库管理平台讨论需求').wait_for()
    manual.get_by_role('article').get_by_role('heading', name='Agent 查询和续办').wait_for()
    manual.get_by_role('combobox', name='查找手册章节').fill('公共组件')
    manual.get_by_role('option', name='公共组件使用手册').click()
    for title in ('公共组件使用手册', '主题与窗格', '如何验证前后端'):
        manual.get_by_role('article').get_by_role('heading', name=title, exact=True).wait_for()
    manual.get_by_role('button', name='关闭帮助').click()
    expect(manual).to_be_hidden()


def main():
    with tempfile.TemporaryDirectory(prefix='platplus-repository-browser-') as directory:
        directory = Path(directory)
        with (example(directory / 'seeded') as seeded_url, example(directory / 'empty', empty=True) as empty_url,
              example(directory / 'profiles', empty=True) as profiles_url,
              example(directory / 'plugin-imports', empty=True) as plugin_imports_url):
            with sync_playwright() as playwright:
                edge = playwright.chromium.launch(channel='msedge')
                try:
                    errors = []
                    for case, args in [(check_help_catalog, (seeded_url,)), (check_requirement_search, (seeded_url,)),
                                       (check, (seeded_url, empty_url, directory)),
                                       (check_discussion, (seeded_url,)), (check_drag, (seeded_url,)),
                                       (check_scoped_export, (seeded_url, directory)),
                                       (check_plugin_tools, (seeded_url, plugin_imports_url, directory)),
                                       (check_local_requirement_edits, (seeded_url,)),
                                       (check_binding_profiles, (profiles_url,))]:
                        page = edge.new_page(viewport={'width': 1600, 'height': 1000})
                        page.on('pageerror', lambda error: errors.append(str(error)))
                        page.on('response', lambda response: errors.append(f'{response.status} {response.url}')
                                if response.status >= 400 else None)
                        page.on('requestfailed', lambda request: errors.append(f'{request.url}: {request.failure}'))
                        page.on('console', lambda event: errors.append(event.text) if event.type == 'error' else None)
                        try:
                            case(page, *args)
                        except Exception as error:
                            summary = page.locator('body').inner_text(timeout=2000)[-800:]
                            raise AssertionError(f'{case.__name__} at {page.url}: {errors}\n{summary}') from error
                        finally:
                            page.close()
                    assert not errors, errors
                finally:
                    edge.close()
    print('Edge: 组件手册、需求正文查找与返回、导图拖放、空库合并、连接设置、单树导出、需求移动删除和多轮讨论通过')


if __name__ == '__main__':
    main()
