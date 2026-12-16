"""Bridge managed files into the host resource graph, in the caller's transaction.

Logical file names encode exact UTF-8 identities: SQL's NOCASE names must not
merge case-sensitive workspace/owner identities. No filesystem path is exposed.
Bindings are trusted host operations, never SQL inputs supplied by a plugin.
"""
from __future__ import annotations

import plugin_units as units


def _exists(con, name):
    return con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def _name(kind, *identity):
    return "file-" + kind + ":" + "/".join(str(value).encode("utf-8").hex() for value in identity)


def asset_resource_id(workspace_id, asset_id):
    return units._key("file-asset", workspace_id, asset_id)


def owner_resource_id(workspace_id, owner_kind, owner_id):
    return units._key("file-owner", workspace_id, owner_kind, owner_id)


def ensure_schema(con):
    units.ensure_schema(con)
    con.execute("""CREATE TABLE IF NOT EXISTS wb_file_resource_asset(
        resource_id TEXT PRIMARY KEY REFERENCES wb_data_resource(id),
        workspace_id TEXT NOT NULL,asset_id TEXT NOT NULL REFERENCES wb_file_asset(asset_id),
        UNIQUE(workspace_id,asset_id))""")
    con.execute("""CREATE TABLE IF NOT EXISTS wb_file_unit_owner(
        workspace_id TEXT NOT NULL,owner_kind TEXT NOT NULL,owner_id TEXT NOT NULL,
        unit_id TEXT NOT NULL REFERENCES wb_plugin_unit(id),
        PRIMARY KEY(workspace_id,owner_kind,owner_id,unit_id))""")
    con.execute("""CREATE TABLE IF NOT EXISTS wb_file_source_owner(
        workspace_id TEXT NOT NULL,owner_kind TEXT NOT NULL,owner_id TEXT NOT NULL,
        resource_id TEXT NOT NULL REFERENCES wb_data_resource(id),
        PRIMARY KEY(workspace_id,owner_kind,owner_id,resource_id))""")


def _resource(con, identity, name, kind, revision):
    con.execute("""INSERT INTO wb_data_resource(id,name,kind,protected,revision)
        VALUES (?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET
        status='active',revision=excluded.revision
        WHERE status<>'active' OR revision<>excluded.revision""", (identity, name, kind, revision))


def synchronize_owner(con, workspace_id, owner_kind, owner_id, *, _prepared=False):
    """Materialize only this owner's registered references, without committing."""
    if not _prepared:
        ensure_schema(con)
    owner = (workspace_id, owner_kind, owner_id)
    revision = con.execute("SELECT revision FROM wb_file_reference_owner WHERE workspace_id=? AND owner_kind=? AND owner_id=?", owner).fetchone()
    if not revision:
        raise ValueError("Register file references before binding their owner")
    identity = owner_resource_id(*owner)
    _resource(con, identity, _name("owner", *owner), "file-owner", revision[0])
    rows = con.execute("""SELECT r.asset_id,a.workspace_id,a.revision,a.state
        FROM wb_file_reference r LEFT JOIN wb_file_asset a USING(asset_id)
        WHERE r.workspace_id=? AND r.owner_kind=? AND r.owner_id=?""", owner).fetchall()
    # Validate before replacing edges; fail closed for corrupt/foreign metadata.
    if any(row[1] != workspace_id or row[3] != "active" for row in rows):
        raise ValueError("File owner contains a missing or foreign attachment")
    previous = {row[0] for row in con.execute("SELECT target_id FROM wb_resource_dependency WHERE source_id=? AND reason='file-reference'", (identity,))}
    desired = set()
    for asset_id, _, asset_revision, _ in rows:
        target = asset_resource_id(workspace_id, asset_id)
        desired.add(target)
        _resource(con, target, _name("asset", workspace_id, asset_id), "file-asset", asset_revision)
        con.execute("INSERT OR IGNORE INTO wb_file_resource_asset VALUES (?,?,?)", (target, workspace_id, asset_id))
        if target not in previous:
            con.execute("INSERT INTO wb_resource_dependency VALUES (?,?,?)", (identity, target, "file-reference"))
    for target in previous - desired:
        con.execute("DELETE FROM wb_resource_dependency WHERE source_id=? AND target_id=? AND reason='file-reference'", (identity, target))
    # A system theme uses the same plugin/unit representation as ordinary data.
    if owner_kind == "setting" and owner_id.startswith("official.system-theme."):
        unit = units.ensure_unit(con, "official.system-theme", "theme-preset", owner_id,
                                 owner_id, workspace_id=workspace_id)
        con.execute("INSERT OR IGNORE INTO wb_file_unit_owner VALUES (?,?,?,?)", (*owner, unit["id"]))
    _owner_bindings(con, owner, identity)
    return identity


def _owner_bindings(con, owner, identity):
    slot = "files:" + identity
    desired = {row[0] for row in con.execute("""SELECT o.unit_id FROM wb_file_unit_owner o
        JOIN wb_plugin_unit u ON u.id=o.unit_id JOIN wb_unit_installation i ON i.id=u.installation_id
        WHERE o.workspace_id=? AND o.owner_kind=? AND o.owner_id=?
        AND i.workspace_id=o.workspace_id AND u.status='active' AND i.status='active'""", owner)}
    previous = {row[0] for row in con.execute("SELECT unit_id FROM wb_unit_binding WHERE input_slot=?", (slot,))}
    for unit_id in previous - desired:
        con.execute("DELETE FROM wb_unit_binding WHERE unit_id=? AND input_slot=?", (unit_id, slot))
    for unit_id in desired - previous:
        con.execute("INSERT INTO wb_unit_binding VALUES (?,?,?,'read',NULL,'file-reference/v1')", (unit_id, slot, identity))
    for unit_id in desired ^ previous:
        con.execute("UPDATE wb_plugin_unit SET revision=revision+1 WHERE id=?", (unit_id,))
    previous_sources = {row[0] for row in con.execute("SELECT source_id FROM wb_resource_dependency WHERE target_id=? AND reason='file-source'", (identity,))}
    desired_sources = {row[0] for row in con.execute("""SELECT o.resource_id FROM wb_file_source_owner o
        JOIN wb_data_resource r ON r.id=o.resource_id WHERE o.workspace_id=? AND o.owner_kind=?
        AND o.owner_id=? AND r.status='active'""", owner)}
    for source in desired_sources - previous_sources:
        con.execute("INSERT INTO wb_resource_dependency VALUES (?,?,'file-source')", (source, identity))
    for source in previous_sources - desired_sources:
        con.execute("DELETE FROM wb_resource_dependency WHERE source_id=? AND target_id=? AND reason='file-source'", (source, identity))


def bind_owner_to_unit(con, workspace_id, owner_kind, owner_id, unit_id):
    """Associate a persistent consumer; closing its pane does not release files."""
    ensure_schema(con)
    row = con.execute("""SELECT i.workspace_id FROM wb_plugin_unit u
        JOIN wb_unit_installation i ON i.id=u.installation_id
        WHERE u.id=? AND u.status='active' AND i.status='active'""", (unit_id,)).fetchone()
    if not row or row[0] != workspace_id:
        raise ValueError("File owner and plugin unit must belong to the same workspace")
    synchronize_owner(con, workspace_id, owner_kind, owner_id)
    con.execute("INSERT OR IGNORE INTO wb_file_unit_owner VALUES (?,?,?,?)", (workspace_id, owner_kind, owner_id, unit_id))
    _owner_bindings(con, (workspace_id, owner_kind, owner_id), owner_resource_id(workspace_id, owner_kind, owner_id))


def bind_owner_to_resource(con, workspace_id, owner_kind, owner_id, resource_id):
    """Trusted adapter associates record/history with its registered source table.

    SQL resources predate workspace support. The adapter must validate ownership
    and explicitly supply the file workspace; this grants no file read access.
    """
    ensure_schema(con)
    if not con.execute("SELECT 1 FROM wb_data_resource WHERE id=? AND status='active' AND kind IN ('table','view')", (resource_id,)).fetchone():
        raise ValueError("Registered active SQL source required")
    synchronize_owner(con, workspace_id, owner_kind, owner_id)
    con.execute("INSERT OR IGNORE INTO wb_file_source_owner VALUES (?,?,?,?)", (workspace_id, owner_kind, owner_id, resource_id))
    _owner_bindings(con, (workspace_id, owner_kind, owner_id), owner_resource_id(workspace_id, owner_kind, owner_id))


def reconcile(con):
    """Always run after legacy SQL reconciliation, including its cached path."""
    from mermaid_units import reconcile as reconcile_mermaid
    reconcile_mermaid(con)
    if not _exists(con, "wb_file_reference_owner"):
        return
    ensure_schema(con)
    for row in con.execute("SELECT workspace_id,owner_kind,owner_id FROM wb_file_reference_owner").fetchall():
        key = "file:" + owner_resource_id(*row)
        try:
            synchronize_owner(con, *row, _prepared=True)
            con.execute("DELETE FROM wb_dependency_issue WHERE owner=?", (key,))
        except ValueError as error:
            con.execute("INSERT OR REPLACE INTO wb_dependency_issue VALUES (?,?)", (key, str(error)))


def usage(con, workspace_id, asset_id):
    """Read-only, workspace-scoped report. Unknown consumers still block GC."""
    owners = []
    rows = con.execute("""SELECT r.owner_kind,r.owner_id,o.revision FROM wb_file_reference r
        LEFT JOIN wb_file_reference_owner o USING(workspace_id,owner_kind,owner_id)
        WHERE r.workspace_id=? AND r.asset_id=? ORDER BY r.owner_kind,r.owner_id LIMIT 1001""", (workspace_id, asset_id)).fetchall()
    for row in rows[:1000]:
        owners.append({"kind": row[0], "id": row[1], "revision": row[2]})
    consumers = []
    if _exists(con, "wb_file_unit_owner"):
        # Follow table -> record -> attachment edges too, without leaking units
        # belonging to another workspace through legacy SQL's global identity.
        consumers = [dict(row) for row in con.execute("""WITH RECURSIVE upstream(id) AS (
            SELECT ? UNION SELECT d.source_id FROM wb_resource_dependency d JOIN upstream p ON d.target_id=p.id)
            SELECT DISTINCT u.id AS unitId,u.name,u.status,u.unit_type AS unitType,i.plugin_id AS pluginId
            FROM upstream p JOIN wb_unit_binding b ON b.resource_id=p.id
            JOIN wb_plugin_unit u ON u.id=b.unit_id JOIN wb_unit_installation i ON i.id=u.installation_id
            WHERE i.workspace_id=? ORDER BY u.id LIMIT 1001""", (asset_resource_id(workspace_id, asset_id), workspace_id))]
    return {"owners": owners, "consumers": consumers[:1000],
            "truncated": len(rows) > 1000 or len(consumers) > 1000,
            "dependencyCoverage": "registered-references-only", "safeToDelete": False,
            "blockedReasons": ["legacy-dependency-reconciliation-required", "physical-gc-disabled"]}


def resource_attachments(con, resource_id, workspace_id):
    """Deletion impact only: attached files are retained, never cascade-deleted."""
    if not _exists(con, "wb_file_source_owner"):
        return []
    return [dict(row) for row in con.execute("""WITH RECURSIVE downstream(id) AS (
        SELECT ? UNION SELECT d.target_id FROM wb_resource_dependency d JOIN downstream p ON d.source_id=p.id)
        SELECT DISTINCT a.asset_id AS assetId,a.name,a.workspace_id AS workspaceId,
        (SELECT count(*) FROM wb_file_reference r WHERE r.asset_id=a.asset_id) AS referenceCount,
        'retained' AS action FROM downstream d JOIN wb_file_resource_asset f ON f.resource_id=d.id
        JOIN wb_file_asset a ON a.asset_id=f.asset_id
        WHERE f.workspace_id=? AND a.workspace_id=? ORDER BY a.asset_id""", (resource_id,workspace_id,workspace_id))]
