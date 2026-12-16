"""Load Markdown chapters from the bundled plugin manuals; any plugin format, the caller names its targets."""
import json
import re
import sqlite3
from contextlib import closing
from urllib.parse import parse_qs, unquote, urlencode, urlsplit

from contracts import validator
from workbench_plugins import ConflictError


def markdown_lines(body):
    """Return line numbers and text outside fenced examples."""
    fence = None
    for number, line in enumerate(body.splitlines(keepends=True)):
        match = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if match and fence is None:
            fence = match[1]
        elif match and match[1].startswith(fence or '') and not match[2].strip():
            fence = None
        elif fence is None:
            yield number, line


def heading_anchors(body):
    return [match[1] for _, line in markdown_lines(body)
            if (match := re.match(r'^ {0,3}#{1,6} .+ \{#([A-Za-z][A-Za-z0-9_-]*)\}\s*$', line))]


def read_manual(folder, plugin_id):
    index = folder / 'docs/manual.json'
    if index.is_file():
        manifest = json.loads(index.read_text(encoding='utf-8'))
        validator('plugin-manual-v2.schema.json').validate(manifest)
        return manifest
    plugin = json.loads((folder / 'plugin.json').read_text(encoding='utf-8'))
    return {'documentId': f'plugin:{plugin_id}', 'entryPageId': 'home', 'defaultLocale': 'zh-CN',
            'version': plugin['version'], 'help': {}, 'pages': [
                {'pageId': 'home', 'source': 'docs/help.md', 'locale': 'zh-CN', 'audience': 'user', 'sections': {}}]}


def validate_plugin_manual(plugin):
    if not any((plugin.dir / name).is_file() for name in ('docs/manual.json', 'docs/help.md')):
        return
    with closing(sqlite3.connect(':memory:')) as con:
        install_manuals(con, {plugin.id: plugin.dir}, lambda _: {*plugin.modules, *plugin.functions},
                        allow_missing_documents=True)


def install_manuals(con, packages, targets_of, *, allow_missing_documents=False):
    """`packages` maps plugin id -> folder; `targets_of(plugin_id)` names what its help index may point at."""
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_manual_section (
        plugin_id TEXT NOT NULL, page_id TEXT NOT NULL, locale TEXT NOT NULL,
        version TEXT NOT NULL, parent_id TEXT, position INTEGER NOT NULL,
        title TEXT NOT NULL, body_md TEXT NOT NULL, audience TEXT NOT NULL DEFAULT 'user',
        PRIMARY KEY (plugin_id,page_id,locale)
    )""")
    if 'audience' not in {column[1] for column in con.execute('PRAGMA table_info(platplus_manual_section)')}:
        con.execute("ALTER TABLE platplus_manual_section ADD COLUMN audience TEXT NOT NULL DEFAULT 'user'")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_manual_topic (
        plugin_id TEXT NOT NULL, target_id TEXT NOT NULL, page_id TEXT NOT NULL, anchor TEXT,
        PRIMARY KEY (plugin_id,target_id)
    )""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_manual_language (
        plugin_id TEXT PRIMARY KEY, default_locale TEXT NOT NULL
    )""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_manual_document (
        plugin_id TEXT PRIMARY KEY, document_id TEXT NOT NULL UNIQUE, entry_page_id TEXT NOT NULL
    )""")
    con.execute("""CREATE TABLE IF NOT EXISTS platplus_workspace_help (
        plugin_id TEXT NOT NULL, page_id TEXT NOT NULL, locale TEXT NOT NULL,
        body_md TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY (plugin_id,page_id,locale)
    )""")
    documents, links = {}, []
    for plugin_id, folder in packages.items():
        manifest = read_manual(folder, plugin_id)
        con.execute("""INSERT INTO platplus_manual_document VALUES (?,?,?)
            ON CONFLICT(plugin_id) DO UPDATE SET document_id=excluded.document_id,entry_page_id=excluded.entry_page_id""",
                    (plugin_id, manifest['documentId'], manifest['entryPageId']))
        con.execute("INSERT OR REPLACE INTO platplus_manual_language VALUES (?,?)",
                    (plugin_id,manifest["defaultLocale"]))
        pages, anchors, parents = set(), {}, {}
        sources = {(folder / page['source']).resolve(): page['pageId'] for page in manifest['pages']}
        for table in ("platplus_manual_topic", "platplus_manual_section"):
            con.execute(f"DELETE FROM {table} WHERE plugin_id=?", (plugin_id,))
        for position, page in enumerate(manifest["pages"]):
            page_id = page["pageId"]
            source = (folder / page["source"]).resolve()
            if not source.is_relative_to((folder / "docs").resolve()):
                raise ValueError("手册正文必须位于插件 docs 目录中")
            body = source.read_text(encoding="utf-8")
            actual = heading_anchors(body)
            if len(actual) != len(set(actual)):
                raise ValueError(f'{source.name} 的 Markdown 正文含重复锚点')
            title_line = next((line.strip() for line in body.splitlines() if line.strip()), '')
            title = re.sub(r' \{#[A-Za-z][A-Za-z0-9_-]*\}$', '', title_line.removeprefix('# ')).strip()
            if not title_line.startswith('# ') or not title:
                raise ValueError(f'{source.name} 的手册正文需要一级标题')

            def check_link(match):
                value = match[2].strip('<>')
                url = urlsplit(value)
                if url.scheme or url.netloc:
                    return match[0]
                if url.path == '/help':
                    links.append((source, url.query, unquote(url.fragment)))
                if not url.path and url.fragment and unquote(url.fragment) not in actual:
                    raise ValueError(f'{source.name} 的帮助链接找不到锚点 {value}')
                if url.path and not url.path.startswith('/') and url.path.lower().endswith('.md'):
                    destination = (source.parent / unquote(url.path)).resolve()
                    if destination not in sources:
                        raise ValueError(f'{source.name} 的帮助链接找不到已登记的页面 {value}')
                    query = urlencode({'document': manifest['documentId'], 'page': sources[destination]})
                    fragment = unquote(url.fragment)
                    links.append((source, query, fragment))
                    if fragment:
                        query += '&' + urlencode({'anchor': fragment})
                    return match[1] + '/help?' + query
                return match[0]

            lines = body.splitlines(keepends=True)
            for number, line in markdown_lines(body):
                lines[number] = re.sub(r'(?<!!)(\[[^\]\n]+\]\(\s*)(<[^>\n]+>|[^\s)]+)', check_link, line)
            body = ''.join(lines)
            pages.add(page_id)
            if page["locale"] == manifest["defaultLocale"]:
                parents[page_id] = page.get("parentId")
                anchors[page_id] = set(actual)
            if not set(page['sections'].values()) <= set(actual):
                raise ValueError("Markdown 正文缺少声明的章节锚点")
            con.execute("INSERT INTO platplus_manual_section VALUES (?,?,?,?,?,?,?,?,?)",
                        (plugin_id,page_id,page["locale"],manifest["version"],
                         page.get("parentId"),position,title,body,page['audience']))
        targets = set(targets_of(plugin_id))
        if manifest["entryPageId"] not in pages or any(page.get("parentId",manifest["entryPageId"]) not in pages for page in manifest["pages"]):
            raise ValueError("手册目录引用不存在的章节")
        if set(parents) != pages or parents[manifest["entryPageId"]] is not None:
            raise ValueError("手册所有章节都需要默认语言，入口页应是根章节")
        for page_id in pages:
            seen, cursor = set(), page_id
            while cursor is not None:
                if cursor in seen or cursor not in parents:
                    raise ValueError("手册目录层级存在循环或缺失")
                seen.add(cursor)
                cursor = parents[cursor]
        for target, link in manifest["help"].items():
            if target not in targets or link["pageId"] not in pages or ("anchor" in link and link["anchor"] not in anchors[link["pageId"]]):
                raise ValueError("帮助索引引用不存在的目标或章节")
            con.execute("INSERT INTO platplus_manual_topic VALUES (?,?,?,?)",
                        (plugin_id,target,link["pageId"],link.get("anchor")))
        for target in sorted(targets - manifest['help'].keys()):
            anchor = target.replace('.', '-')
            matches = [page for page, ids in anchors.items() if anchor in ids]
            if len(matches) > 1:
                raise ValueError(f'{plugin_id}:{target} 匹配到多个章节，请显式指定帮助索引')
            if matches:
                con.execute('INSERT INTO platplus_manual_topic VALUES (?,?,?,?)', (plugin_id, target, matches[0], anchor))
        documents[manifest['documentId']] = (manifest['entryPageId'], anchors)
    for source, query, fragment in links:
        link = parse_qs(query)
        document = link.get('document', [''])[0]
        if allow_missing_documents and document not in documents:
            continue
        entry, pages = documents.get(document, ('', {}))
        page = link.get('page', [entry])[0]
        anchor = link.get('anchor', [fragment or None])[0]
        if page not in pages or (anchor is not None and anchor not in pages[page]):
            raise ValueError(f'{source.name} 的帮助链接找不到文档、页面或锚点：{query}')


def manual_help(con, plugin_id, target_id, locale):
    link = con.execute("SELECT page_id,anchor FROM platplus_manual_topic WHERE plugin_id=? AND target_id=?",
                       (plugin_id,target_id)).fetchone()
    if link is None:
        return None
    return manual_page(con, plugin_id, link['page_id'], locale, anchor=link['anchor'])


def context_help(con, plugin_id, target, module, locale):
    document = con.execute('SELECT * FROM platplus_manual_document WHERE plugin_id=?', (plugin_id,)).fetchone()
    if document is None:
        return None
    exact = manual_help(con, plugin_id, target, locale)
    page = exact or manual_help(con, plugin_id, module, locale) or manual_page(
        con, plugin_id, document['entry_page_id'], locale)
    return {**page, 'documentId': document['document_id'], 'fallback': exact is None}


def manual_catalog(con, visible, locale=None):
    rows = con.execute("""SELECT d.plugin_id, d.document_id, d.entry_page_id,
        s.page_id AS id, s.title, s.parent_id, s.audience
        FROM platplus_manual_document d JOIN platplus_manual_language l USING(plugin_id)
        JOIN platplus_manual_section s USING(plugin_id)
        WHERE s.locale=l.default_locale OR s.locale=?
        ORDER BY s.locale<>?, s.position, s.page_id""", (locale, locale))
    documents = {}
    for row in rows:
        if row['plugin_id'] not in visible:
            continue
        entry = documents.setdefault(row['document_id'], {
            'id': row['document_id'], 'plugin_id': row['plugin_id'], 'pageId': row['entry_page_id'], 'chapters': {}})
        entry['chapters'].setdefault(row['id'], {name: row[name] for name in ('id', 'title', 'parent_id', 'audience')})
    for entry in documents.values():
        entry['title'] = entry['chapters'][entry['pageId']]['title']
        entry['chapters'] = list(entry['chapters'].values())
    return sorted(documents.values(), key=lambda entry: (entry['id'].split(':', 1)[0], entry['title'], entry['id']))


def manual_page(con, plugin_id, page_id, locale, *, anchor=None):
    default = con.execute("SELECT default_locale FROM platplus_manual_language WHERE plugin_id=?",(plugin_id,)).fetchone()[0]
    chapters = {}
    rows = con.execute("""SELECT page_id AS id, parent_id, title, locale, body_md
        FROM platplus_manual_section WHERE plugin_id=?
        ORDER BY locale<>?, locale<>?, position, locale""", (plugin_id,locale,default))
    for row in rows:
        chapters.setdefault(row["id"], dict(row))
    for row in con.execute("SELECT * FROM platplus_workspace_help WHERE plugin_id=? AND locale=?",(plugin_id,locale)):
        if row["page_id"] in chapters:
            chapters[row["page_id"]].update(workspaceBody=row["body_md"],workspaceRevision=row["revision"])
    if page_id not in chapters:
        return None
    if anchor and anchor not in heading_anchors(chapters[page_id]['body_md']):
        anchor = None
    return {"pageId":page_id,"anchor":anchor,"chapters":list(chapters.values())}


def save_workspace_help(con, payload):
    plugin,page,locale = (payload.get(field) for field in ("pluginId","pageId","locale"))
    body = payload.get("body_md")
    if not isinstance(body,str) or len(body)>200000 or not isinstance(locale,str) or not re.fullmatch(r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*",locale):
        raise ValueError("无效的帮助正文或语言")
    if not con.execute("SELECT 1 FROM platplus_manual_section WHERE plugin_id=? AND page_id=?",(plugin,page)).fetchone():
        raise ValueError("该章节不存在")
    key = (plugin,page,locale)
    old = con.execute("SELECT revision FROM platplus_workspace_help WHERE plugin_id=? AND page_id=? AND locale=?",key).fetchone()
    revision = old[0] if old else 0
    if payload.get("expectedRevision") != revision:
        raise ConflictError("工作区说明已更改，请重新打开帮助")
    con.execute("""INSERT INTO platplus_workspace_help VALUES(?,?,?,?,?)
        ON CONFLICT(plugin_id,page_id,locale) DO UPDATE SET body_md=excluded.body_md,revision=excluded.revision""",
                (*key,body,revision+1))
    return {"revision":revision+1,"body_md":body}
