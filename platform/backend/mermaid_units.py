"""Materialize Mermaid document subunits in the caller's settings transaction."""
import hashlib
import json
import plugin_units as units

SETTING = "plugin.official.mermaid-designer.documents"
PLUGIN = "official.mermaid-designer"


def synchronize(con, workspace_id, value):
    if not isinstance(value, dict) or value.get("schema") != "workbench.mermaid-documents/v1" or not isinstance(value.get("documents"), list):
        raise ValueError("Invalid Mermaid document collection")
    documents = value["documents"]
    seen = set()
    for document in documents:
        if not isinstance(document, dict):
            raise ValueError("Invalid Mermaid document")
        identity, title, source = (document.get(key) for key in ("id", "title", "source"))
        if not isinstance(identity, str) or not identity or len(identity) > 200 or identity in seen or not isinstance(title, str) or not title.strip() or len(title) > 150 or not isinstance(source, str) or len(source) > 100000:
            raise ValueError("Invalid or duplicate Mermaid document")
        seen.add(identity)
    units.ensure_schema(con)
    con.execute("""CREATE TABLE IF NOT EXISTS wb_mermaid_document_registration(
        workspace_id TEXT NOT NULL, document_id TEXT NOT NULL, unit_id TEXT NOT NULL,
        resource_id TEXT NOT NULL, digest TEXT NOT NULL,
        PRIMARY KEY(workspace_id,document_id))""")
    previous = {row["document_id"]: dict(row) for row in con.execute("SELECT * FROM wb_mermaid_document_registration WHERE workspace_id=?", (workspace_id,))}
    for document in documents:
        identity = document["id"]
        digest = hashlib.sha256(json.dumps(document, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        unit = units.ensure_unit(con, PLUGIN, "diagram", identity, document["title"], workspace_id=workspace_id)
        resource_id = units._key("mermaid-document", workspace_id, identity)
        old = previous.get(identity)
        changed = not old or old["digest"] != digest
        # The registration cache can outlive a rebuilt resource directory.
        # Recreate missing resources even when their source digest is unchanged.
        con.execute("""INSERT INTO wb_data_resource(id,name,kind,owner_plugin_id,protected)
            VALUES (?,?, 'mermaid-document',?,1) ON CONFLICT(id) DO UPDATE SET
            status='active',revision=revision+1 WHERE status<>'active' OR ?""",
            (resource_id, "mermaid:" + resource_id, PLUGIN, changed))
        con.execute("INSERT OR IGNORE INTO wb_unit_binding VALUES (?, 'source', ?, 'read-write',NULL,'mermaid-source/v1')", (unit["id"], resource_id))
        con.execute("INSERT OR REPLACE INTO wb_mermaid_document_registration VALUES (?,?,?,?,?)", (workspace_id, identity, unit["id"], resource_id, digest))
    for identity, old in previous.items():
        if identity not in seen:
            if con.execute("SELECT 1 FROM wb_plugin_unit WHERE id=? AND status='active'", (old["unit_id"],)).fetchone():
                units.deactivate_unit(con, old["unit_id"])
            con.execute("UPDATE wb_data_resource SET status='inactive' WHERE id=?", (old["resource_id"],))


def reconcile(con):
    if not con.execute("SELECT 1 FROM sqlite_master WHERE name='wb_file_setting'").fetchone():
        return
    for row in con.execute("SELECT workspace_id,value_json FROM wb_file_setting WHERE key=?", (SETTING,)).fetchall():
        synchronize(con, row["workspace_id"], json.loads(row["value_json"]))
