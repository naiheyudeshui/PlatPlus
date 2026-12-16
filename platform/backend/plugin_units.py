"""Persistent host registry of plugin installations, units and data consumers.

All mutations use the caller's SQLite transaction. SQL dependency inspection
compiles statements with SQLite's authorizer; it never executes user queries.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import re
import sqlite3
import time
import uuid

RECONCILERS = {}
METRIC_PLUGIN_ID = "host.metrics"


def set_metric_plugin(plugin_id):
    global METRIC_PLUGIN_ID
    METRIC_PLUGIN_ID=plugin_id


def register_reconciler(name, callback):
    RECONCILERS[name]=callback


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def _key(*values):
    return uuid.uuid5(uuid.NAMESPACE_URL, "workbench/" + _json(values)).hex


def quote(value):
    return '"' + str(value).replace('"', '""') + '"'


def resource_identity(name,kind="table"):
    # SQLite identifiers/NOCASE fold ASCII only. Unicode casefold would merge
    # distinct legal tables such as Straße and STRASSE.
    canonical=name.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz"))
    return _key("main",kind,canonical)


@dataclass(frozen=True)
class PluginInstallation:
    id: str
    plugin_id: str
    workspace_id: str


@dataclass(frozen=True)
class PluginUnit:
    id: str
    installation_id: str
    unit_type: str
    legacy_ref: str


@dataclass(frozen=True)
class DataResource:
    id: str
    name: str
    kind: str


@dataclass(frozen=True)
class DataBinding:
    unit_id: str
    input_slot: str
    resource_id: str
    access: str


@dataclass(frozen=True)
class ResourceDependency:
    source_id: str
    target_id: str


@dataclass(frozen=True)
class UnitLease:
    unit_id: str
    instance_id: str
    expires_at: float


def ensure_schema(con):
    statements = [
        """CREATE TABLE IF NOT EXISTS wb_unit_installation(id TEXT PRIMARY KEY,
            plugin_id TEXT NOT NULL,workspace_id TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active',
            UNIQUE(plugin_id,workspace_id))""",
        """CREATE TABLE IF NOT EXISTS wb_plugin_unit(id TEXT PRIMARY KEY,
            installation_id TEXT NOT NULL REFERENCES wb_unit_installation(id),
            parent_unit_id TEXT REFERENCES wb_plugin_unit(id),unit_type TEXT NOT NULL,
            legacy_ref TEXT NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active',
            revision INTEGER NOT NULL DEFAULT 1,UNIQUE(installation_id,unit_type,legacy_ref))""",
        """CREATE TABLE IF NOT EXISTS wb_data_resource(id TEXT PRIMARY KEY,
            name TEXT NOT NULL COLLATE NOCASE,kind TEXT NOT NULL,owner_plugin_id TEXT,
            protected INTEGER NOT NULL DEFAULT 1,status TEXT NOT NULL DEFAULT 'active',
            revision INTEGER NOT NULL DEFAULT 1,UNIQUE(name,kind))""",
        """CREATE TABLE IF NOT EXISTS wb_unit_binding(unit_id TEXT NOT NULL REFERENCES wb_plugin_unit(id),
            input_slot TEXT NOT NULL,resource_id TEXT NOT NULL REFERENCES wb_data_resource(id),
            access TEXT NOT NULL,query_hash TEXT,contract TEXT,
            PRIMARY KEY(unit_id,input_slot,resource_id))""",
        """CREATE TABLE IF NOT EXISTS wb_resource_dependency(source_id TEXT NOT NULL REFERENCES wb_data_resource(id),
            target_id TEXT NOT NULL REFERENCES wb_data_resource(id),reason TEXT NOT NULL,
            PRIMARY KEY(source_id,target_id))""",
        """CREATE TABLE IF NOT EXISTS wb_unit_lease(unit_id TEXT NOT NULL REFERENCES wb_plugin_unit(id),
            instance_id TEXT NOT NULL,expires_at REAL NOT NULL,PRIMARY KEY(unit_id,instance_id))""",
        "CREATE TABLE IF NOT EXISTS wb_dependency_issue(owner TEXT PRIMARY KEY,reason TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS wb_registry_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS wb_config_workspace(config_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL)",
        """CREATE TABLE IF NOT EXISTS wb_resource_delete_token(token TEXT PRIMARY KEY,
            plugin_id TEXT NOT NULL,config_id TEXT NOT NULL,collection_id TEXT NOT NULL,
            digest TEXT NOT NULL,expires_at REAL NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS wb_resource_delete_receipt(request_id TEXT PRIMARY KEY,
            request_hash TEXT NOT NULL,result TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS wb_binding_resource_idx ON wb_unit_binding(resource_id,unit_id)",
        "CREATE INDEX IF NOT EXISTS wb_dependency_target_idx ON wb_resource_dependency(target_id,source_id)",
        "CREATE INDEX IF NOT EXISTS wb_unit_parent_idx ON wb_plugin_unit(parent_unit_id)",
        "CREATE INDEX IF NOT EXISTS wb_unit_installation_idx ON wb_plugin_unit(installation_id,status)",
    ]
    for statement in statements:
        con.execute(statement)


def ensure_installation(con, plugin_id, workspace_id="default"):
    if not isinstance(plugin_id, str) or not plugin_id or len(plugin_id) > 160:
        raise ValueError("无效的插件身份")
    if not isinstance(workspace_id, str) or not workspace_id:
        raise ValueError("无效的工作空间身份")
    ensure_schema(con)
    key = _key(workspace_id, plugin_id)
    con.execute("INSERT OR IGNORE INTO wb_unit_installation(id,plugin_id,workspace_id) VALUES (?,?,?)", (key, plugin_id, workspace_id))
    return {"id": key, "installation_id": key, "plugin_id": plugin_id, "workspace_id": workspace_id}


def ensure_unit(con, plugin_id, unit_type, legacy_ref, name, parent_unit_id=None, workspace_id="default"):
    installation = ensure_installation(con, plugin_id, workspace_id)
    if not all(isinstance(value, str) and value for value in (unit_type, legacy_ref, name)):
        raise ValueError("子单元类型、标识和名称必填")
    key = _key(installation["id"], unit_type, legacy_ref)
    if parent_unit_id:
        row = con.execute("SELECT installation_id FROM wb_plugin_unit WHERE id=? AND status='active'", (parent_unit_id,)).fetchone()
        if not row or row[0] != installation["id"]:
            raise ValueError("父子单元必须属于同一插件安装")
        ancestors = con.execute("""WITH RECURSIVE parents(id,parent) AS (
            SELECT id,parent_unit_id FROM wb_plugin_unit WHERE id=? UNION
            SELECT u.id,u.parent_unit_id FROM wb_plugin_unit u JOIN parents p ON u.id=p.parent)
            SELECT id FROM parents""", (parent_unit_id,)).fetchall()
        if key in {r[0] for r in ancestors}:
            raise ValueError("子单元关系不能成环")
    con.execute("""INSERT INTO wb_plugin_unit(id,installation_id,parent_unit_id,unit_type,legacy_ref,name)
        VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
        parent_unit_id=excluded.parent_unit_id,status='active',revision=revision+1
        WHERE name<>excluded.name OR parent_unit_id IS NOT excluded.parent_unit_id OR status<>'active'""",
        (key, installation["id"], parent_unit_id, unit_type, legacy_ref, name))
    return {**dict(con.execute("SELECT * FROM wb_plugin_unit WHERE id=?", (key,)).fetchone()), "unit_id": key}


def register_resource(con, name, kind="table", owner_plugin_id=None, protected=None):
    ensure_schema(con)
    row = con.execute("SELECT name,type FROM sqlite_master WHERE name=? COLLATE NOCASE AND type=?", (name, kind)).fetchone()
    if not row:
        raise ValueError("数据资源不存在：" + str(name))
    name = row[0]
    key = resource_identity(name,kind)
    protected = bool(protected) if protected is not None else not bool(owner_plugin_id)
    con.execute("""INSERT INTO wb_data_resource(id,name,kind,owner_plugin_id,protected) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status='active',owner_plugin_id=COALESCE(owner_plugin_id,excluded.owner_plugin_id),
        protected=CASE WHEN excluded.owner_plugin_id IS NULL THEN protected ELSE excluded.protected END""",
        (key, name, kind, owner_plugin_id, int(protected)))
    return {**dict(con.execute("SELECT * FROM wb_data_resource WHERE id=?", (key,)).fetchone()), "resource_id": key}


def query_dependencies(con, sql, parameters=None):
    """Return direct AND transitive objects reported while SQLite compiles SQL."""
    if not isinstance(sql, str) or not sql.strip():
        return []
    objects = set()
    allowed = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE}
    def authorize(action, first, second, database, origin):
        if action == sqlite3.SQLITE_READ and database in (None, "main") and first:
            if not first.lower().startswith("sqlite_"):
                objects.add(first)
        return sqlite3.SQLITE_OK if action in allowed else sqlite3.SQLITE_DENY
    # Missing parameters are rejected by saved config validation; during legacy
    # dependency discovery NULL is sufficient to compile all branches.
    values = {name: None for name in re.findall(r"[:@$]([A-Za-z_][A-Za-z_0-9]*)", sql)}
    values.update(parameters or {})
    con.set_authorizer(authorize)
    try:
        con.execute("EXPLAIN " + sql, values).fetchall()
    finally:
        con.set_authorizer(None)
    return sorted(objects)


def bind_objects(con, unit_id, input_slot, objects, access="read", query=None, contract=None):
    ensure_schema(con)
    if access not in {"read", "write", "schema", "read-write"}:
        raise ValueError("无效的数据访问模式")
    if not con.execute("SELECT 1 FROM wb_plugin_unit WHERE id=? AND status='active'", (unit_id,)).fetchone():
        raise ValueError("子单元不存在或已删除")
    resources = []
    for value in objects:
        name = value["name"] if isinstance(value, dict) else value
        kind = value.get("kind") if isinstance(value, dict) else None
        row = con.execute("SELECT type FROM sqlite_master WHERE name=? COLLATE NOCASE AND type IN ('table','view','trigger')", (name,)).fetchone()
        if not row:
            raise ValueError("绑定来源不存在：" + str(name))
        resources.append(register_resource(con, name, kind or row[0]))
    signature = hashlib.sha256(query.encode()).hexdigest() if query else None
    previous = [tuple(r) for r in con.execute("SELECT resource_id,access,query_hash,contract FROM wb_unit_binding WHERE unit_id=? AND input_slot=? ORDER BY resource_id", (unit_id,input_slot))]
    desired = sorted((r["id"], access, signature, contract) for r in resources)
    if previous != desired:
        con.execute("DELETE FROM wb_unit_binding WHERE unit_id=? AND input_slot=?", (unit_id,input_slot))
        con.executemany("INSERT INTO wb_unit_binding(unit_id,input_slot,resource_id,access,query_hash,contract) VALUES (?,?,?,?,?,?)",
            [(unit_id,input_slot,*entry) for entry in desired])
        con.execute("UPDATE wb_plugin_unit SET revision=revision+1 WHERE id=?", (unit_id,))
    return [dict(r) for r in con.execute("SELECT * FROM wb_unit_binding WHERE unit_id=? AND input_slot=?", (unit_id,input_slot))]


def end_leases(con, unit_id, instance_id=None):
    ensure_schema(con)
    if instance_id is None:
        con.execute("DELETE FROM wb_unit_lease WHERE unit_id=?", (unit_id,))
    else:
        con.execute("DELETE FROM wb_unit_lease WHERE unit_id=? AND instance_id=?", (unit_id,instance_id))


def lease(con, unit_id, instance_id, seconds=90):
    if not isinstance(instance_id,str) or not instance_id or len(instance_id)>200:
        raise ValueError("无效的窗格身份")
    con.execute("INSERT INTO wb_unit_lease VALUES (?,?,?) ON CONFLICT(unit_id,instance_id) DO UPDATE SET expires_at=excluded.expires_at", (unit_id,instance_id,time.time()+min(300,max(10,seconds))))


def deactivate_unit(con, unit_id):
    ensure_schema(con)
    if con.execute("SELECT 1 FROM wb_plugin_unit WHERE parent_unit_id=? AND status='active'", (unit_id,)).fetchone():
        raise ValueError("请先关闭或移除该单元的子单元")
    con.execute("UPDATE wb_plugin_unit SET status='deleted',revision=revision+1 WHERE id=?", (unit_id,))
    con.execute("DELETE FROM wb_unit_binding WHERE unit_id=?", (unit_id,))
    end_leases(con, unit_id)


def _exists(con, name):
    return con.execute("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'", (name,)).fetchone() is not None


def config_workspace(con, config_id):
    # Legacy rows are explicitly default; never infer ownership from whichever
    # browser/product happens to ask for reconciliation.
    row=con.execute("SELECT workspace_id FROM wb_config_workspace WHERE config_id=?",(config_id,)).fetchone()
    return row[0] if row else "default"


def register_config(con, item):
    ensure_schema(con)
    unit = ensure_unit(con,item["plugin_id"],item["module_id"]+"-plan",item["id"],item["name"],
                       workspace_id=config_workspace(con,item["id"]))
    con.execute("DELETE FROM wb_dependency_issue WHERE owner=?", (unit["id"],))
    try:
        if item.get("contract_version") == "sqlite-trigger/v1" or item["module_id"]=="triggers":
            # Draft DDL is conservatively compiled in an isolated in-memory
            # schema snapshot below, without applying a trigger to the live DB.
            objects = trigger_dependencies(con,item["sql"])
        else:
            objects=query_dependencies(con,item["sql"],json.loads(item["parameters"]) if isinstance(item.get("parameters"),str) else item.get("parameters"))
        settings=json.loads(item["settings"]) if isinstance(item.get("settings"),str) else item.get("settings",{})
        scheduler=settings.get("scheduler",{})
        if scheduler.get("table"):
            objects=list(set(objects)|{scheduler["table"]})
        if scheduler.get("state_table"):
            objects=list(set(objects)|{scheduler["state_table"]})
        bind_objects(con,unit["id"],"source",objects,query=item["sql"],contract=item.get("contract_version"))
    except (ValueError,sqlite3.Error) as error:
        con.execute("INSERT OR REPLACE INTO wb_dependency_issue VALUES (?,?)",(unit["id"],str(error)))
    return unit


def trigger_dependencies(con, sql):
    """Compile trigger body on an empty schema clone; no business rows copied."""
    clone=sqlite3.connect(":memory:")
    objects=set()
    try:
        for row in con.execute("SELECT sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"):
            clone.execute(row[0])
        for row in con.execute("SELECT sql FROM sqlite_master WHERE type='view' AND sql IS NOT NULL"):
            clone.execute(row[0])
        clone.execute(sql)
        trigger=clone.execute("SELECT tbl_name FROM sqlite_master WHERE type='trigger'").fetchone()
        if not trigger:
            raise ValueError("无法识别触发器")
        table=trigger[0]
        columns=[row[1] for row in clone.execute("PRAGMA table_xinfo("+quote(table)+")") if row[6]==0]
        def authorize(action, first, second, database, origin):
            if action in {sqlite3.SQLITE_READ,sqlite3.SQLITE_INSERT,sqlite3.SQLITE_UPDATE,sqlite3.SQLITE_DELETE} and first and not first.startswith("sqlite_"):
                objects.add(first)
            return sqlite3.SQLITE_OK
        clone.set_authorizer(authorize)
        clone.execute("EXPLAIN INSERT INTO "+quote(table)+" DEFAULT VALUES").fetchall()
        clone.execute("EXPLAIN DELETE FROM "+quote(table)).fetchall()
        if columns:
            clone.execute("EXPLAIN UPDATE "+quote(table)+" SET "+",".join(quote(c)+"="+quote(c) for c in columns)).fetchall()
        return sorted(objects|{table})
    finally:
        clone.close()


def _schema_edges(con):
    # SQL owns these edge kinds only. Files and other adapters retain theirs.
    con.execute("DELETE FROM wb_resource_dependency WHERE reason IN ('table','view','trigger')")
    con.execute("DELETE FROM wb_dependency_issue WHERE owner LIKE 'schema:%'")
    rows=list(con.execute("SELECT name,type,sql FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'"))
    for row in rows:
        register_resource(con,row[0],row[1])
    triggers={row[0] for row in rows if row[1]=="trigger"}
    for unit in con.execute("SELECT id,legacy_ref FROM wb_plugin_unit WHERE unit_type='trigger-definition' AND status='active'").fetchall():
        if unit[1] not in triggers:
            deactivate_unit(con,unit[0])
    for row in rows:
        source=register_resource(con,row[0],row[1])
        if row[0].startswith(("wb_","workbench_")):
            continue
        try:
            if row[1]=="view":
                targets=query_dependencies(con,"SELECT * FROM "+quote(row[0]))
            elif row[1]=="trigger":
                targets=trigger_dependencies(con,row[2])
            else:
                targets=[r[2] for r in con.execute("PRAGMA foreign_key_list("+quote(row[0])+")")]
            for name in set(targets)-{row[0]}:
                target=con.execute("SELECT id FROM wb_data_resource WHERE name=? COLLATE NOCASE AND kind IN ('table','view') AND status='active'",(name,)).fetchone()
                if target:
                    con.execute("INSERT OR IGNORE INTO wb_resource_dependency VALUES (?,?,?)",(source["id"],target[0],row[1]))
            if row[1]=="trigger":
                unit=ensure_unit(con,"official.sqlite-triggers","trigger-definition",row[0],row[0])
                bind_objects(con,unit["id"],"objects",targets,access="read-write",query=row[2])
        except (sqlite3.Error,ValueError) as error:
            con.execute("INSERT OR REPLACE INTO wb_dependency_issue VALUES (?,?)",("schema:"+row[0],str(error)))


def reconcile(con):
    """Rebuild indexed legacy consumers when configuration/schema changes.

    Invalid legacy SQL remains an explicit unresolved dependency, so deletion
    fails closed instead of silently forgetting its consumer.
    """
    ensure_schema(con)
    if _exists(con,"workbench_plugin_collection"):
        from plugin_data_authoring import upgrade_collections
        upgrade_collections(con)
        for collection in con.execute("SELECT * FROM workbench_plugin_collection").fetchall():
            if con.execute("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'",(collection["table_name"],)).fetchone():
                register_resource(con,collection["table_name"],owner_plugin_id=collection["plugin_id"],protected=False)
    if _exists(con,"wb_declared_unit_input"):
        # A fresh server must rebuild generic inputs even before an API call
        # imports the declared-unit adapter in this process.
        import plugin_unit_api
    for callback in list(RECONCILERS.values()):
        callback(con)
    if _exists(con,"wb_plugin_binding"):
        from plugin_units_platform import reconcile as reconcile_v2
        reconcile_v2(con)
    config_rows=[dict(r) for r in con.execute("SELECT * FROM workbench_plugin_config")] if _exists(con,"workbench_plugin_config") else []
    settings=[tuple(r) for r in con.execute("SELECT key,value FROM app_setting WHERE key IN ('workbench.dashboard.v1','workbench.metric_definitions.v1') ORDER BY key")] if _exists(con,"app_setting") else []
    schema=[tuple(r) for r in con.execute("SELECT name,type,sql FROM sqlite_master WHERE type IN ('table','view','trigger') ORDER BY name")]
    workspaces=[tuple(r) for r in con.execute("SELECT * FROM wb_config_workspace ORDER BY config_id")]
    fingerprint=hashlib.sha256(_json([config_rows,settings,schema,workspaces]).encode()).hexdigest()
    previous=con.execute("SELECT value FROM wb_registry_state WHERE key='fingerprint'").fetchone()
    if previous and previous[0]==fingerprint:
        from file_unit_resources import reconcile as reconcile_files
        reconcile_files(con)
        return
    # Remove stale configuration units only; runtime/installed units are owned
    # by their explicit bind/unbind lifecycle.
    active=set()
    for item in config_rows:
        key=_key(_key(config_workspace(con,item["id"]),item["plugin_id"]),item["module_id"]+"-plan",item["id"])
        active.add(key)
        if item["deleted"]:
            con.execute("UPDATE wb_plugin_unit SET status='deleted' WHERE id=?",(key,))
            con.execute("DELETE FROM wb_unit_binding WHERE unit_id=?",(key,))
            con.execute("DELETE FROM wb_dependency_issue WHERE owner=?",(key,))
        else:
            register_config(con,item)
    for unit in con.execute("SELECT id FROM wb_plugin_unit WHERE unit_type IN ('trees-plan','reviews-plan','metrics-plan','triggers-plan') AND status='active'").fetchall():
        if unit[0] not in active:
            con.execute("UPDATE wb_plugin_unit SET status='deleted',revision=revision+1 WHERE id=?",(unit[0],))
            con.execute("DELETE FROM wb_unit_binding WHERE unit_id=?",(unit[0],))
            con.execute("DELETE FROM wb_dependency_issue WHERE owner=?",(unit[0],))
    if settings:
        from workbench_api import _metric_definition_catalog
        metrics=_metric_definition_catalog(con)
        # Validation catalogs may omit broken definitions, but an invalid SQL
        # consumer must continue blocking deletion until repaired or removed.
        for key,raw in settings:
            value=json.loads(raw)
            entries=value if key=="workbench.metric_definitions.v1" else value.get("custom_metrics",[])
            for item in entries:
                if isinstance(item,dict) and item.get("id") and item.get("sql"):
                    metrics[item["id"]]=item
        metric_units=[]
        for name,item in metrics.items():
            unit=ensure_unit(con,METRIC_PLUGIN_ID,"metric-definition",name,item.get("label") or name)
            metric_units.append(unit["id"])
            try:
                bind_objects(con,unit["id"],"source",query_dependencies(con,item["sql"]),query=item["sql"])
                con.execute("DELETE FROM wb_dependency_issue WHERE owner=?",(unit["id"],))
            except (ValueError,sqlite3.Error) as error:
                con.execute("INSERT OR REPLACE INTO wb_dependency_issue VALUES (?,?)",(unit["id"],str(error)))
        for row in con.execute("SELECT id FROM wb_plugin_unit WHERE unit_type='metric-definition'"):
            if row[0] not in metric_units:
                con.execute("DELETE FROM wb_unit_binding WHERE unit_id=?",(row[0],))
                con.execute("UPDATE wb_plugin_unit SET status='deleted' WHERE id=?",(row[0],))
                con.execute("DELETE FROM wb_dependency_issue WHERE owner=?",(row[0],))
    _schema_edges(con)
    from file_unit_resources import reconcile as reconcile_files
    reconcile_files(con)
    con.execute("INSERT OR REPLACE INTO wb_registry_state VALUES ('fingerprint',?)",(fingerprint,))


def dependents(con, resource_id, exclude_unit_id=None, instance_id=None):
    rows=con.execute("""WITH RECURSIVE upstream(id,path) AS (
        SELECT id,name FROM wb_data_resource WHERE id=? UNION
        SELECT d.source_id,r.name || ' → ' || u.path FROM wb_resource_dependency d
        JOIN upstream u ON u.id=d.target_id JOIN wb_data_resource r ON r.id=d.source_id
        WHERE instr(u.path,r.name || ' → ')=0)
        SELECT DISTINCT b.unit_id,u.name,u.unit_type,u.parent_unit_id,i.plugin_id,b.input_slot,b.access,p.path
        FROM upstream p JOIN wb_unit_binding b ON b.resource_id=p.id
        JOIN wb_plugin_unit u ON u.id=b.unit_id JOIN wb_unit_installation i ON i.id=u.installation_id
        WHERE u.status='active'""",(resource_id,)).fetchall()
    result=[dict(r) for r in rows if r["unit_id"]!=exclude_unit_id]
    # Database objects themselves are consumers, even without a plugin unit.
    for row in con.execute("""WITH RECURSIVE upstream(id) AS (SELECT ? UNION
        SELECT source_id FROM wb_resource_dependency JOIN upstream ON target_id=upstream.id)
        SELECT name,kind FROM wb_data_resource WHERE id IN (SELECT id FROM upstream) AND id<>?""",(resource_id,resource_id)):
        result.append({"name":row[0],"unit_type":row[1],"plugin_id":"database","path":row[0]})
    if exclude_unit_id:
        for row in con.execute("SELECT instance_id FROM wb_unit_lease WHERE unit_id=? AND expires_at>?",(exclude_unit_id,time.time())):
            if not instance_id or row[0]!=instance_id:
                result.append({"name":row[0],"unit_id":exclude_unit_id,"unit_type":"pane","plugin_id":"runtime"})
    for row in con.execute("SELECT owner,reason FROM wb_dependency_issue"):
        result.append({"name":row[0],"unit_type":"unresolved","reason":row[1],"plugin_id":"host"})
    return result


def snapshot(con):
    reconcile(con)
    return {"schema":"workbench.units/v1", "installations":[dict(r) for r in con.execute("SELECT * FROM wb_unit_installation")],
        "units":[dict(r) for r in con.execute("SELECT * FROM wb_plugin_unit WHERE status='active'")],
        "bindings":[dict(r) for r in con.execute("SELECT * FROM wb_unit_binding")],
        "resources":[dict(r) for r in con.execute("SELECT * FROM wb_data_resource WHERE status='active'")],
        "dependencies":[dict(r) for r in con.execute("SELECT * FROM wb_resource_dependency")],
        "issues":[dict(r) for r in con.execute("SELECT * FROM wb_dependency_issue")]}


def collection_delete(con, plugin_id, module_id, payload, *, apply=False):
    """Preview or atomically apply owner-only deletion. Caller holds IMMEDIATE."""
    ensure_schema(con)
    request_hash=hashlib.sha256(_json({**payload,"plugin":plugin_id,"module":module_id}).encode()).hexdigest()
    request_id=payload.get("request_id")
    if apply:
        if not isinstance(request_id,str) or not 8<=len(request_id)<=200:
            raise ValueError("删除需要独立的request_id")
        receipt=con.execute("SELECT request_hash,result FROM wb_resource_delete_receipt WHERE request_id=?",(request_id,)).fetchone()
        if receipt:
            if receipt[0]!=request_hash:
                raise ValueError("删除请求ID不能用于不同操作")
            return json.loads(receipt[1])
    reconcile(con)
    if not _exists(con,"workbench_plugin_collection"):
        raise ValueError("此方案没有自有基础表")
    item=con.execute("SELECT * FROM workbench_plugin_collection WHERE config_id=? AND plugin_id=? AND module_id=?",(payload.get("id"),plugin_id,module_id)).fetchone()
    config=con.execute("SELECT * FROM workbench_plugin_config WHERE id=? AND plugin_id=? AND module_id=? AND deleted=0",(payload.get("id"),plugin_id,module_id)).fetchone()
    if not item or not config:
        raise ValueError("仅创建者的原始方案可以删除自有基础表；借用来源请解绑")
    item,config=dict(item),dict(config)
    resource=register_resource(con,item["table_name"])
    if resource["protected"] or resource["owner_plugin_id"]!=plugin_id:
        raise ValueError("系统或外部基础表不可通过此入口删除")
    unit=register_config(con,config)
    conflicts=dependents(con,resource["id"],unit["id"],payload.get("instance_id"))
    from file_unit_resources import resource_attachments
    attachments=resource_attachments(con,resource["id"],config_workspace(con,config["id"]))
    # Product session backfill and v2 input adapters run through reconcile's
    # hooks. The host knows resources/units, never product business tables.
    digest=hashlib.sha256(_json({"collection":item,"config":config,"conflicts":conflicts,"attachments":attachments,
        "fileReferences":[tuple(r) for r in con.execute("SELECT * FROM wb_file_reference ORDER BY workspace_id,owner_kind,owner_id,asset_id")] if _exists(con,"wb_file_reference") else [],
        "schema":con.execute("PRAGMA schema_version").fetchone()[0],
        "bindings":[tuple(r) for r in con.execute("SELECT * FROM wb_unit_binding ORDER BY unit_id,input_slot,resource_id")],
        "units":[tuple(r) for r in con.execute("SELECT id,revision,status FROM wb_plugin_unit ORDER BY id")]}).encode()).hexdigest()
    if not apply:
        token=uuid.uuid4().hex
        con.execute("DELETE FROM wb_resource_delete_token WHERE expires_at<?",(time.time(),))
        con.execute("INSERT INTO wb_resource_delete_token VALUES (?,?,?,?,?,?)",(token,plugin_id,config["id"],item["id"],digest,time.time()+120))
        return {"allowed":not conflicts,"conflicts":conflicts,"token":token,
            "attachments":attachments,"filesDeleted":0,
            "collection_id":item["id"],"table":item["table_name"],"name":item.get("dataset_name") or config["name"],
            "rows":con.execute("SELECT count(*) FROM "+quote(item["table_name"])).fetchone()[0]}
    from workbench_plugins import ConflictError
    token=con.execute("SELECT * FROM wb_resource_delete_token WHERE token=?",(payload.get("token"),)).fetchone()
    if not token or token["expires_at"]<time.time() or token["plugin_id"]!=plugin_id or token["config_id"]!=config["id"] or token["digest"]!=digest:
        raise ConflictError("资源或引用已变更，请重新预检后删除")
    if conflicts:
        raise ConflictError("基础表仍被其他单元使用，不能删除")
    if config["revision"]!=payload.get("revision"):
        raise ConflictError("方案版本已变更，请重新载入")
    con.execute("DROP TABLE "+quote(item["table_name"]))
    con.execute("UPDATE workbench_plugin_config SET deleted=1,revision=revision+1 WHERE id=?",(config["id"],))
    deactivate_unit(con,unit["id"])
    con.execute("UPDATE wb_data_resource SET status='deleted',revision=revision+1 WHERE id=?",(resource["id"],))
    con.execute("DELETE FROM wb_managed_object WHERE name=?",(item["table_name"],))
    # Keep collection identity/receipts as a tombstone. Create replay must not
    # recreate the table, and old requests retain a traceable identity.
    con.execute("UPDATE workbench_plugin_collection SET revision=revision+1 WHERE id=?",(item["id"],))
    if _exists(con,"workbench_content_learning"):
        columns={r[1] for r in con.execute("PRAGMA table_info(workbench_content_learning)")}
        if "collection_id" in columns:
            con.execute("DELETE FROM workbench_content_learning WHERE collection_id IN (?,?)",(item["id"],"legacy:"+item["table_name"]))
    result={"deleted":True,"collection_id":item["id"],"table":item["table_name"],"filesDeleted":0,"attachments":attachments}
    con.execute("INSERT INTO wb_resource_delete_receipt VALUES (?,?,?)",(request_id,request_hash,_json(result)))
    con.execute("DELETE FROM wb_resource_delete_token WHERE token=?",(payload["token"],))
    return result


def _references_value(value, references):
    if isinstance(value,dict):
        return any(_references_value(item,references) for item in value.values())
    if isinstance(value,(tuple,list)):
        return any(_references_value(item,references) for item in value)
    if isinstance(value,str):
        if value in references:
            return True
        try:
            decoded=json.loads(value)
        except (ValueError,TypeError):
            return False
        return decoded!=value and _references_value(decoded,references)
    return False
