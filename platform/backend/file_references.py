"""Conservative server-side references for declared Markdown content fields.

The UI uses the Markdown AST. This storage guard deliberately over-approximates
URI occurrences outside code, so unrecognized link syntax can never make a file
look unreferenced. Physical garbage collection remains disabled until every
legacy consumer has a registered extractor.
"""
from __future__ import annotations

import re

_ASSET = re.compile(r"wb-asset://([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-z/-])", re.I)


def _markdown_reference_mask(text):
    text = str(text or "")
    visible = []
    fence = None
    for line in text.splitlines(keepends=True):
        opening = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if fence:
            if re.match(r"^ {0,3}" + re.escape(fence[0]) + "{" + str(fence[1]) + r",}\s*$", line):
                fence = None
            visible.append(" " * len(line))
            continue
        if opening:
            fence = (opening[1][0], len(opening[1]))
            visible.append(" " * len(line))
            continue
        if line.startswith(("    ", "\t")):
            visible.append(" " * len(line))
            continue
        visible.append(line)
    text = "".join(visible)
    # Match paired backtick runs; an unmatched run is literal Markdown text.
    result, cursor = [], 0
    while cursor < len(text):
        if text[cursor] == "\\":
            result.append(text[cursor:cursor + 2]); cursor += 2
        elif text[cursor] == "`":
            stop = cursor
            while stop < len(text) and text[stop] == "`":
                stop += 1
            run = text[cursor:stop]
            closer = re.search(r"(?<!`)" + re.escape(run) + r"(?!`)", text[stop:])
            if closer:
                next_cursor = stop + closer.end()
                result.append(" " * (next_cursor - cursor)); cursor = next_cursor
            else:
                result.append(run); cursor = stop
        else:
            result.append(text[cursor]); cursor += 1
    return "".join(result)


def markdown_asset_ids(text):
    return sorted({match[1].lower() for match in _ASSET.finditer(_markdown_reference_mask(text))})


def study_item_asset_ids(row):
    """Declared knowledge fields; source_ref is a plain source string, not Markdown."""
    return sorted(set(markdown_asset_ids(row.get("content_md"))) |
                  set(markdown_asset_ids(row.get("hint"))) |
                  {match[1].lower() for match in _ASSET.finditer(str(row.get("source_ref") or ""))})


def rewrite_markdown_assets(text, mapping):
    """Rewrite declared visible references without editing literal code examples.

    This is deliberately conservative, not a full CommonMark parser. Keep it in
    agreement with reference extraction; unknown legacy dependencies still block
    physical GC. Replacement uses source spans so all other bytes remain intact.
    """
    text = str(text or "")
    result, cursor = [], 0
    for match in _ASSET.finditer(_markdown_reference_mask(text)):
        identity = match[1].lower()
        if identity not in mapping:
            raise ValueError("Missing declared attachment mapping: " + identity)
        result.extend((text[cursor:match.start(1)], mapping[identity]))
        cursor = match.end(1)
    result.append(text[cursor:])
    return "".join(result)


def synchronize_study_edit(connection, db_path, request_id):
    """Content, undo-history and file references share the caller's transaction."""
    import json
    from file_assets import FileAssets, FileAssetError

    row = connection.execute("SELECT before_json FROM study_knowledge_edit WHERE request_id=?", (request_id,)).fetchone()
    if not row:
        return
    delta = json.loads(row[0]).get("history_delta", [])
    if not delta:
        return
    records, history_ids = set(), set()
    for item in delta:
        for version in (item.get("before"), item.get("after")):
            if version:
                history_ids.update(study_item_asset_ids(version))
                records.add(version["id"])
    # A replayed receipt is historical; it must never roll current references
    # back to its old `after` snapshot. Read today's complete declared fields.
    current = {}
    for key in records:
        record = connection.execute("SELECT content_md,hint,source_ref FROM study_knowledge_item WHERE id=?", (key,)).fetchone()
        current[key] = study_item_asset_ids(dict(record)) if record else []
    initialized = connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wb_file_reference'").fetchone()
    if not initialized:
        if history_ids or any(current.values()):
            raise FileAssetError("请先启用文件存储并导入附件，再保存此引用", 409, "storage_not_initialized")
        return
    import os
    files = FileAssets(db_path, root=os.environ.get("WORKBENCH_DATA_ROOT") or None, workspace_id="study")
    files._require_initialized()
    for key, ids in current.items():
        files.replace_references(connection, "study-item", key, ids)
        bind_study_owner(connection, "study-item", key)
    files.replace_references(connection, "study-history", request_id, sorted(history_ids))
    bind_study_owner(connection, "study-history", request_id)


def bind_study_owner(connection, owner_kind, owner_id):
    """Product-specific knowledge ownership, explicitly in the Study workspace.

    This adapter is used by Study saves/imports; the generic file graph does not
    infer Study identity from a legacy default-workspace SQL plan.
    """
    from plugin_units import ensure_unit, register_resource
    from file_unit_resources import bind_owner_to_unit, bind_owner_to_resource
    unit = ensure_unit(connection, "study.node-tree", "knowledge-library", "builtin",
                       "内置知识库及保留历史", workspace_id="study")
    source = register_resource(connection, "study_knowledge_item")["id"]
    bind_owner_to_unit(connection, "study", owner_kind, owner_id, unit["id"])
    bind_owner_to_resource(connection, "study", owner_kind, owner_id, source)


def reconcile_study_references(connection):
    """Backfill already registered owners only; legacy unindexed text is unknown."""
    if not connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wb_file_reference_owner'").fetchone():
        return
    from file_unit_resources import ensure_schema
    ensure_schema(connection)
    rows = connection.execute("""SELECT o.owner_kind,o.owner_id FROM wb_file_reference_owner o
        WHERE o.workspace_id='study' AND o.owner_kind IN ('study-item','study-history')
        AND (NOT EXISTS(SELECT 1 FROM wb_file_unit_owner u WHERE u.workspace_id=o.workspace_id AND u.owner_kind=o.owner_kind AND u.owner_id=o.owner_id)
        OR NOT EXISTS(SELECT 1 FROM wb_file_source_owner s WHERE s.workspace_id=o.workspace_id AND s.owner_kind=o.owner_kind AND s.owner_id=o.owner_id))""").fetchall()
    for row in rows:
        bind_study_owner(connection, row[0], row[1])


def ensure_collection_reference_schema(connection):
    connection.execute("""CREATE TABLE IF NOT EXISTS wb_file_collection_record(
        workspace_id TEXT NOT NULL,collection_id TEXT NOT NULL,record_id TEXT NOT NULL,owner_id TEXT NOT NULL,
        PRIMARY KEY(workspace_id,collection_id,record_id))""")


def synchronize_collection(connection, collection_id, workspace_id):
    """Complete declared content, not the preview, joins the business transaction."""
    import hashlib
    import json
    import os
    from file_assets import FileAssets, FileAssetError
    from plugin_data_authoring import CONTENT_FIELDS, quote
    from plugin_units import register_resource, register_config, config_workspace
    from file_unit_resources import bind_owner_to_resource, bind_owner_to_unit
    if not connection.in_transaction:
        raise ValueError("File reference synchronization requires the content transaction")
    collection = connection.execute("SELECT * FROM workbench_plugin_collection WHERE id=?", (collection_id,)).fetchone()
    if not collection:
        raise ValueError("Unknown owned collection")
    table = collection["table_name"]
    # The file adapter handles the current host-owned physical schema only.
    if not set(CONTENT_FIELDS) <= {r[1] for r in connection.execute("PRAGMA table_info(" + quote(table) + ")")}:
        return
    records = []
    for row in connection.execute("SELECT id,title,content_md,hint FROM " + quote(table)):
        refs = sorted({identity for field in row[1:] for identity in markdown_asset_ids(field)})
        identity = hashlib.sha256(json.dumps([collection_id, row[0]], separators=(",", ":")).encode()).hexdigest()
        records.append((str(row[0]), identity, refs))
    if not connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wb_file_reference'").fetchone():
        if any(row[2] for row in records):
            raise FileAssetError("请先启用文件存储并导入附件，再保存此引用", 409, "storage_not_initialized")
        return
    path = next(row[2] for row in connection.execute("PRAGMA database_list") if row[1] == "main")
    files = FileAssets(path, root=os.environ.get("WORKBENCH_DATA_ROOT") or None, workspace_id=workspace_id)
    files._require_initialized()
    ensure_collection_reference_schema(connection)
    config = dict(connection.execute("SELECT * FROM workbench_plugin_config WHERE id=?", (collection["config_id"],)).fetchone())
    unit = register_config(connection, config)
    resource = register_resource(connection, table)
    previous = {row[0]: row[1] for row in connection.execute("SELECT record_id,owner_id FROM wb_file_collection_record WHERE workspace_id=? AND collection_id=?", (workspace_id, collection_id))}
    for record_id, identity, refs in records:
        existing = {r[0] for r in connection.execute("SELECT asset_id FROM wb_file_reference WHERE workspace_id=? AND owner_kind='collection-record' AND owner_id=?", (workspace_id, identity))}
        if existing != set(refs) or record_id not in previous:
            files.replace_references(connection, "collection-record", identity, refs)
        bind_owner_to_resource(connection, workspace_id, "collection-record", identity, resource["id"])
        if config_workspace(connection, config["id"]) == workspace_id:
            bind_owner_to_unit(connection, workspace_id, "collection-record", identity, unit["id"])
        connection.execute("INSERT OR IGNORE INTO wb_file_collection_record VALUES (?,?,?,?)", (workspace_id, collection_id, record_id, identity))
    active = {row[0] for row in records}
    for record_id in previous.keys() - active:
        files.replace_references(connection, "collection-record", previous[record_id], [])
        connection.execute("DELETE FROM wb_file_collection_record WHERE workspace_id=? AND collection_id=? AND record_id=?", (workspace_id, collection_id, record_id))
