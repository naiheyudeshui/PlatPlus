"""platplus/2 manifests: load, check, and measure what the host needs from them (ADR 0016).

A plugin declares five kinds of things; this module checks the four it owns (abstract
tables, interaction modules, functions with their judgments) and derives the candidates
of the fifth (persistent references and the interactions that produce them). Nothing
here touches a database: concrete tables arrive as a binding {table, mapping} per
abstract table, and SQL placeholders are expanded through that mapping.
"""
import json
import re
from pathlib import Path

from contracts import validator
from jsonschema import ValidationError

SCHEMA = "platplus-plugin-v2.schema.json"
PLACEHOLDER = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)(?:\.([A-Za-z_][A-Za-z0-9_]*))?\}")
PATH = re.compile(r"^(?:([a-z][a-z0-9.-]*):)?([A-Za-z_][A-Za-z0-9_]*)(?:\.(\*|[A-Za-z_][A-Za-z0-9_]*)|:(insert|delete))$")
AFFINITY = {"string": "TEXT", "date": "TEXT", "datetime": "TEXT", "integer": "INTEGER", "boolean": "INTEGER", "number": "REAL"}
JSON_TYPES = {"string": {"type": "string"}, "date": {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
              "datetime": {"type": "string"}, "integer": {"type": "integer"}, "boolean": {"type": "boolean"},
              "number": {"type": "number"}}
GESTURES = ("drop", "click", "stretch", "attach")


class ManifestError(ValueError):
    """A declaration that cannot be resolved; the message names the manifest path."""


def quote(name):
    return '"' + str(name).replace('"', '""') + '"'


def slug(text):
    return re.sub(r"[^a-z0-9]+", "_", str(text).lower()).strip("_")


def compatible(left, right):
    """Two declared types share a column: same affinity (dates are text, booleans integers)."""
    return AFFINITY[left] == AFFINITY[right] or {left, right} <= {"integer", "number"}


def _plain_args(manifest):
    """Args declare shapes only; naming where a value comes from is the host's interaction registry."""
    for name, function in (manifest.get("functions") or {}).items():
        for arg, spec in (function.get("args") or {}).items() if isinstance(function, dict) else ():
            if isinstance(spec, dict) and ("from" in spec or "plugin" in spec):
                raise ManifestError(f"$.functions['{name}'].args.{arg}: args 只声明形状，不声明来自哪个插件（'from' was unexpected）")


def _validate_manifest(manifest):
    if not isinstance(manifest, dict) or manifest.get("format") != "platplus/2":
        raise ManifestError('清单需要 format: "platplus/2"')
    _plain_args(manifest)
    try:
        validator(SCHEMA).validate(manifest)
    except ValidationError as error:
        raise ManifestError(f"{error.json_path}: {error.message}") from error
    from contracts import _check_views
    _check_views(manifest)


def check_manifest(manifest):
    """Check the format and the references inside one plugin."""
    _validate_manifest(manifest)
    Plugin({"manifest": manifest, "dir": None, "backend": True, "entry": bool(manifest.get("views"))})
    return manifest


def load_plugin(directory):
    directory = Path(directory).resolve()
    manifest_path = directory / "plugin.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    try:
        _validate_manifest(manifest)
    except ValueError as error:
        raise ManifestError(f"{manifest_path}: {error}") from error
    entry = directory / "web/main.mjs"
    if manifest.get("views") and not entry.is_file():
        raise ManifestError(f"{manifest['id']}: 有视图的插件需要约定入口 web/main.mjs")
    locales = {}
    for path in sorted((directory / "locales").glob("*.json")):
        locales[path.stem] = json.loads(path.read_text(encoding="utf-8"))
    return Plugin({"dir": directory, "manifest": manifest, "locales": locales,
                   "backend": (directory / "backend").is_dir(), "entry": entry.is_file(),
                   "icon": (directory / "assets/icon.svg").is_file(),
                   "iconAccent": (directory / "assets/icon-accent.svg").is_file()})


def describe_browser(plugin):
    """Transport metadata for an installed pane."""
    return {
        "id": plugin.id, "version": plugin.manifest["version"], "format": "platplus/2",
        "name": plugin.text("plugin.name", plugin.id), "description": plugin.text("plugin.description", ""),
        "entry": "web/main.mjs", "icon": "assets/icon.svg" if plugin.data["icon"] else None,
        **({"iconAccent": "assets/icon-accent.svg"} if plugin.data["icon"] and plugin.data.get("iconAccent") else {}),
        "views": plugin.manifest.get("views", []),
        "targets": [{"id": module, "kind": "module"} for module in plugin.modules],
        "manifest": plugin.manifest,
    }


class Plugin:
    """One checked platplus/2 plugin. Construction fails on any dangling reference."""

    def __init__(self, data):
        self.data = data
        self.manifest = data["manifest"]
        self.id = self.manifest["id"]
        self.dir = data.get("dir")
        self.tables = self.manifest.get("tables", {})
        self.modules = self.manifest.get("modules", {})
        self.functions = self.manifest.get("functions", {})
        self.checks = self.manifest.get("checks", {})
        self._check()

    # ------------------------------------------------------------------ lookups
    def fields(self, table):
        return {field["name"]: field for field in self.tables[table]["fields"]}

    def text(self, key, default=None, locale="zh-CN"):
        texts = self.data.get("locales", {}).get(locale) or {}
        return texts.get(key, default)

    def module_fields(self, module):
        """Fields a module may read (its declared read list, '*' meaning all)."""
        declaration = self.modules[module]
        if "over" not in declaration:
            return {}
        fields = self.fields(declaration["over"])
        read = declaration.get("read", ["*"])
        return dict(fields) if "*" in read else {name: fields[name] for name in read}

    def attachables(self, table):
        """{name: declaration} of the attachables declared by modules over `table`."""
        found = {}
        for module in self.modules.values():
            if module.get("over") == table:
                found.update(module.get("attachable", {}))
        return found

    def paths(self, paths, where):
        """[(table, field|*|insert|delete)] for declared access paths of this plugin."""
        result = []
        for path in paths:
            match = PATH.match(path)
            owner, table, field, row = match.groups()
            if owner is not None and owner != self.id:
                raise ManifestError(f"{where}: {path} 函数只能读写本插件的抽象表")
            if table not in self.tables:
                raise ManifestError(f"{where}: {path} 指向未声明的抽象表（函数只能读写本插件的抽象表）")
            if field not in (None, "*") and field not in self.fields(table):
                raise ManifestError(f"{where}: {path} 不是该抽象表的字段")
            result.append((table, field or row))
        return result

    def args_schema(self, function):
        """JSON Schema of a function's args: values only, shapes are objects of typed fields."""
        properties, required = {}, []
        for name, arg in self.functions[function].get("args", {}).items():
            if "shape" in arg:
                schema = {"type": "object", "additionalProperties": False,
                          "properties": {field: {"anyOf": [JSON_TYPES[kind], {"type": "null"}]}
                                         for field, kind in arg["shape"].items()}}
            else:
                schema = dict(JSON_TYPES[arg["type"]])
                if "enum" in arg:
                    schema["enum"] = arg["enum"]
            if arg.get("optional"):
                schema = {"anyOf": [schema, {"type": "null"}]}
            else:
                required.append(name)
            properties[name] = schema
        return {"type": "object", "additionalProperties": False, "required": required, "properties": properties}

    # ------------------------------------------------------------------ checks
    def _check(self):
        plugin = self.id
        if self.manifest.get("additionalSources") and not self.tables:
            raise ManifestError(f"{plugin}.additionalSources: 需要声明业务表")
        for name, function in self.functions.items():
            if function.get("requestsSources") and (not self.manifest.get("additionalSources") or function.get("clock")):
                raise ManifestError(f"{plugin}.functions.{name}.requestsSources: 需要 additionalSources，并由普通函数发起")
            if function.get("savedQueries") and ("query.read" not in self.manifest.get("capabilities", ())
                                                  or function.get("clock")):
                raise ManifestError(f"{plugin}.functions.{name}.savedQueries: 需要 query.read 能力，并由普通函数调用")
        for name, table in self.tables.items():
            where = f"{plugin}.tables.{name}"
            fields = self.fields(table=name)
            if len(fields) != len(table["fields"]):
                raise ManifestError(f"{where}: 字段名重复")
            for key in table["key"]:
                if key not in fields:
                    raise ManifestError(f"{where}.key: 没有字段 {key}")
            version = table.get("version")
            if version and (version["field"] not in fields or version["field"] in table["key"]):
                raise ManifestError(f"{where}.version: {version['field']} 必须是非主键字段")
            parent = table.get("parent")
            if parent:
                if parent not in fields or len(table["key"]) != 1:
                    raise ManifestError(f"{where}.parent: 需要单列主键和存在的字段")
                if not compatible(fields[parent]["type"], fields[table["key"][0]]["type"]):
                    raise ManifestError(f"{where}.parent: 类型与主键不一致")
            for index, reference in enumerate(table.get("references", [])):
                target = reference["table"]
                if target not in self.tables:
                    raise ManifestError(f"{where}.references[{index}]: 只能指向本插件的抽象表，{target} 未声明")
                if any(field not in fields for field in reference["fields"]) or \
                        len(reference["fields"]) != len(self.tables[target]["key"]):
                    raise ManifestError(f"{where}.references[{index}]: 字段与 {target} 的主键不对应")
            for kind in ("guards", "reactions"):
                for rule in table.get(kind, []):
                    rule_where = f"{where}.{kind}.{rule['id']}"
                    if "columns" in rule and ("update" not in rule["events"] or set(rule["columns"]) - set(fields)):
                        raise ManifestError(f"{rule_where}.columns: 只用于 update 事件，且必须是本表字段")
                    for check in rule.get("checks", []):
                        self.expand(check["when"], name, rule_where)
                    for statement in self.statements(rule):
                        self.expand(statement, name, rule_where)
                    if kind == "reactions":
                        self.paths(rule["writes"], rule_where + ".writes")
                        if isinstance(rule["sql"], dict) and set(rule["sql"]) != set(rule["events"]):
                            raise ManifestError(f"{rule_where}.sql: 按事件分开的语句需要与 events 一一对应")
        attachables = {}
        for name, module in self.modules.items():
            where = f"{plugin}.modules.{name}"
            over = module.get("over")
            if over is None:
                if any(key in module for key in ("read", "write", "attachable")):
                    raise ManifestError(f"{where}: 不建在表上的模块不能声明 read、write 或 attachable")
                continue
            if over not in self.tables:
                raise ManifestError(f"{where}.over: 未声明抽象表 {over}")
            fields = self.fields(over)
            for field in [*module.get("read", []), *module.get("write", [])]:
                if field != "*" and field not in fields:
                    raise ManifestError(f"{where}: {over} 没有字段 {field}")
            for attach_name, attachable in module.get("attachable", {}).items():
                along = attachable.get("exclusive", {}).get("along")
                if along is not None and along != self.tables[over].get("parent"):
                    raise ManifestError(f"{where}.attachable.{attach_name}.exclusive: 只能沿 {over} 的 parent 字段")
                previous = attachables.setdefault((over, attach_name), attachable)
                if previous != attachable:
                    raise ManifestError(f"{where}.attachable.{attach_name}: 同一张表上的同名附加引用必须一致")
        for name, function in self.functions.items():
            where = f"{plugin}.functions.{name}"
            this = function.get("this")
            if this is not None:
                owner, _, module = this.rpartition(":")
                if (owner and owner != plugin) or module not in self.modules:
                    raise ManifestError(f"{where}.this: {this} this 必须是本插件的模块")
                if "over" not in self.modules[module]:
                    raise ManifestError(f"{where}.this: 模块 {module} 不建在表上，不能做 this")
            self.paths(function.get("reads", []), where + ".reads")
            self.paths(function.get("writes", []), where + ".writes")
            if "returns" in function and function["returns"] not in self.tables:
                raise ManifestError(f"{where}.returns: 未声明抽象表 {function['returns']}")
            for step in function.get("calls", []):
                if step not in self.functions or step == name:
                    raise ManifestError(f"{where}.calls: {step} 不是本插件的其他函数")
            if "clock" in function:
                if this is None:
                    raise ManifestError(f"{where}.clock: 定时函数需要 this")
                table = self.modules[this.rpartition(':')[2]]["over"]
                if len(self.tables[table]["key"]) != 1:
                    raise ManifestError(f"{where}.clock: 定时函数的表需要单列主键")
                self.expand(function["clock"]["due"], table, where + ".clock")
            if self.dir is not None and not self.data["backend"]:
                raise ManifestError(f"{where}.handler: 函数需要插件后端 backend/")
        for name, check in self.checks.items():
            where = f"{plugin}.checks.{name}"
            if check["table"] not in self.tables:
                raise ManifestError(f"{where}.table: 未声明抽象表 {check['table']}")
            missing = set(check["fields"]) - set(self.fields(check["table"]))
            if missing:
                raise ManifestError(f"{where}.fields: 没有字段 {', '.join(sorted(missing))}")

    @staticmethod
    def statements(rule):
        sql = rule.get("sql", [])
        return [item for group in sql.values() for item in group] if isinstance(sql, dict) else list(sql)

    # ------------------------------------------------------------------ SQL through a binding
    def expand(self, sql, table, where, bindings=None):
        """Replace {table}, {table.field} and {field} (of `table`) through the bindings.

        `bindings` maps abstract table -> {"table": concrete, "mapping": {field: column}}.
        Without bindings the text is only checked (load time).
        """
        own = set(self.fields(table)) if table else set()

        def replace(match):
            first, second = match.groups()
            if second is None and first in self.tables:
                if first in own:
                    raise ManifestError(f"{where}: {{{first}}} 同时是表和字段，请写成 {{{table}.{first}}}")
                return quote(bindings[first]["table"]) if bindings else first
            name, field = (table, first) if second is None else (first, second)
            if name not in self.tables or field not in self.fields(name):
                raise ManifestError(f"{where}: 无法解析占位符 {match.group(0)}")
            return quote(bindings[name]["mapping"][field]) if bindings else field

        return PLACEHOLDER.sub(replace, sql)

    def columns(self, pairs, bindings):
        """(abstract table, field|*|insert|delete) -> concrete (table, column) pairs."""
        result = set()
        for table, field in pairs:
            binding = bindings.get(table)
            if binding is None:
                continue
            if field == "*":
                result |= {(binding["table"], column) for column in binding["mapping"].values()}
            elif field in ("insert", "delete"):
                result.add((binding["table"], field))
            else:
                result.add((binding["table"], binding["mapping"][field]))
        return result

    def access(self, function, bindings):
        declaration = self.functions[function]
        reads = self.columns(self.paths(declaration.get("reads", []), function), bindings)
        writes = self.columns(self.paths(declaration.get("writes", []), function), bindings)
        return reads, writes

    def field_guards(self, table):
        """Field constraints become guards, so they mount and unmount with the plugin (ADR 0016)."""
        checks = []
        for field in self.tables[table]["fields"]:
            constraints, name = field.get("constraints", {}), field["name"]
            column = f"NEW.{{{name}}}"
            label = self.text(f"field.{table}.{name}", name)
            if constraints.get("required"):
                checks.append({"when": f"{column} IS NULL", "message": f"{label} 必填"})
            if "minLength" in constraints:
                checks.append({"when": f"{column} IS NOT NULL AND length({column})<{int(constraints['minLength'])}",
                               "message": f"{label} 至少 {constraints['minLength']} 个字符"})
            if "maxLength" in constraints:
                checks.append({"when": f"{column} IS NOT NULL AND length({column})>{int(constraints['maxLength'])}",
                               "message": f"{label} 最多 {constraints['maxLength']} 个字符"})
            if "minimum" in constraints:
                checks.append({"when": f"{column} IS NOT NULL AND {column}<{constraints['minimum']!r}",
                               "message": f"{label} 不能小于 {constraints['minimum']}"})
            if "maximum" in constraints:
                checks.append({"when": f"{column} IS NOT NULL AND {column}>{constraints['maximum']!r}",
                               "message": f"{label} 不能大于 {constraints['maximum']}"})
            if "enum" in constraints:
                values = ",".join("'" + str(item).replace("'", "''") + "'" if isinstance(item, str) else repr(item)
                                  for item in constraints["enum"])
                checks.append({"when": f"{column} IS NOT NULL AND {column} NOT IN ({values})",
                               "message": f"{label} 取值无效"})
        if not checks:
            return []
        return [{"id": "fields", "timing": "before", "events": ["insert", "update"], "checks": checks}]

    def compile_rules(self, table, bindings):
        """Guards (declared and field constraints) and reactions of one table as CREATE TRIGGER items.

        Trigger names carry the plugin and abstract table, so every binding of every plugin
        owns its own triggers on a shared concrete table (ADR 0016).
        """
        declaration = self.tables[table]
        binding = bindings[table]
        groups = {}
        rules = [("guard", rule) for rule in self.field_guards(table) + declaration.get("guards", [])]
        rules += [("reaction", rule) for rule in declaration.get("reactions", [])]
        for kind, rule in rules:
            for event in rule["events"]:
                columns = tuple(sorted(rule.get("columns", ()))) if event == "update" else ()
                bucket = groups.setdefault((rule["timing"], event, columns), {
                    "checks": [], "statements": [], "sources": [], "reads": set(), "writes": set(), "rules": []})
                bucket["sources"].append(f"{kind}:{table}.{rule['id']}")
                bucket["rules"].append(rule)
                for check in rule.get("checks", []):
                    sql = self.expand(check["when"], table, rule["id"], bindings)
                    bucket["checks"].append(f"SELECT CASE WHEN ({sql}) THEN RAISE(ABORT,'{check['message']}') END;")
                if kind == "reaction":
                    statements = rule["sql"][event] if isinstance(rule["sql"], dict) else rule["sql"]
                    for statement in statements:
                        bucket["statements"].append(self.expand(statement, table, rule["id"], bindings).rstrip().rstrip(";") + ";")
                    bucket["writes"] |= self.columns(self.paths(rule["writes"], rule["id"]), bindings)
                for text in [*(c["when"] for c in rule.get("checks", [])), *self.statements(rule)]:
                    bucket["reads"] |= self._reads(text, table, bindings)
        compiled = []
        for (timing, event, columns), bucket in sorted(groups.items()):
            name = f"pp_{slug(self.id)}__{table}__{timing}_{event}" + ("_of_" + "_".join(columns) if columns else "")
            if "bindingId" in binding:
                name += "__" + binding["bindingId"]
            of = (" OF " + ",".join(quote(binding["mapping"][column]) for column in columns)) if columns else ""
            frame = [f"INSERT INTO platplus_trigger_frame(trigger_name) VALUES ('{name}');"]
            pop = ["DELETE FROM platplus_trigger_frame WHERE id=(SELECT max(id) FROM platplus_trigger_frame);"]
            body = "\n ".join(frame + bucket["checks"] + bucket["statements"] + pop)
            sql = f"CREATE TRIGGER {quote(name)} {timing.upper()} {event.upper()}{of} ON {quote(binding['table'])} BEGIN\n {body}\nEND"
            compiled.append({"name": name, "table": binding["table"], "sql": sql, "sources": bucket["sources"],
                             "replaces": [], "reads": sorted(bucket["reads"]), "writes": sorted(bucket["writes"]),
                             "declarationHash": _digest([self.id, table, binding, bucket["rules"]]),
                             "guards": [s.split(":", 1)[1] for s in bucket["sources"] if s.startswith("guard:")]})
        return compiled

    def _reads(self, text, table, bindings):
        found = set()
        for first, second in PLACEHOLDER.findall(text):
            if not second and first in self.tables and first not in self.fields(table):
                continue
            name, field = (table, first) if not second else (first, second)
            found.add((bindings[name]["table"], bindings[name]["mapping"][field]))
        return found


def _digest(value):
    import hashlib
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest()


# ---------------------------------------------------------------------- candidate interactions

def _fill(shape, offered):
    """Map each shape field to an offered field of the same name and compatible type."""
    return {field: field for field, kind in shape.items() if field in offered and compatible(kind, offered[field]["type"])}


def _roles(module, gesture):
    value = module.get("gestures", {}).get(gesture)
    return [value] if isinstance(value, str) else list(value or [])


def _plan(source, source_module, target, target_module, function_name, shared):
    """How one function of the target plugin could serve a gesture, or None.

    `this` is the dragged row when the function's table is the dragged row's table (the
    same table, or two plugins' tables bound to one concrete table: sharing); otherwise
    the receiving row when the function works on the receiving module. Each arg is filled
    from a key of a shared table, from the gesture's position (`provides`), or copied
    from the dragged row's readable fields by name. A function whose this is the dragged
    row must take something from the drop; any other must take something from the
    dragged row.
    """
    function = target.functions[function_name]
    module = target.modules[target_module]
    this = (function.get("this") or "").rpartition(":")[2] or None
    source_over = source.modules[source_module].get("over")
    offered = source.module_fields(source_module)
    provided = module.get("provides", {})
    target_over = module.get("over")
    if this is None:
        this_from = None
    elif source_over and shared((source.id, source_over), (target.id, target.modules[this]["over"])):
        this_from = "source"
    elif this == target_module:
        this_from = "target"
    else:
        return None
    args, from_source, from_drop, copied = {}, this_from == "source", False, False
    for arg, spec in function.get("args", {}).items():
        if "shape" in spec:
            mapped = _fill(spec["shape"], offered) if source.id != target.id else {}
            if mapped:
                args[arg] = {"from": "source", "map": mapped}
                from_source = copied = True
            elif not spec.get("optional"):
                return None
            continue
        if "key" in spec and this_from != "source" and source_over and \
                shared((source.id, source_over), (target.id, spec["key"])):
            args[arg] = {"from": "source", "field": "key"}
            from_source = True
        elif "key" in spec and this_from == "source" and target_over and \
                shared((target.id, target_over), (target.id, spec["key"])):
            args[arg] = {"from": "target", "field": "key"}
            from_drop = True
        elif arg in provided and compatible(spec["type"], provided[arg]):
            args[arg] = {"from": "gesture", "field": arg}
            from_drop = True
        elif not spec.get("optional"):
            return None
    if this_from == "source" and not from_drop or this_from != "source" and not from_source:
        return None
    relation = "own" if source.id == target.id else ("copy" if copied else "shared")
    return {"function": f"{target.id}:{function_name}", "this": this_from, "args": args}, relation


def candidates(plugins, shared):
    """Interactions the declarations allow, before any user decision (ADR 0016).

    `plugins` maps id -> Plugin; `shared(a, b)` says whether two (plugin, table) pairs are
    bound to one concrete table (a table is always shared with itself). A drop or attach
    from a source module to a target module may call one function of the target's plugin
    (see _plan) and keep a reference on the receiving row when the target declares an
    attachable whose shape the dragged row can fill. A stretch calls a function of the
    stretched module with the stretched range.
    """
    result = []
    sources = [(p, m) for p in plugins.values() for m, d in p.modules.items()
               if d.get("gestures", {}).get("drag") == "source" or "source" in _roles(d, "attach")]
    targets = [(p, m, g) for p in plugins.values() for m, d in p.modules.items()
               for g in ("drop", "attach") if g == "drop" and d.get("gestures", {}).get("drop") == "target"
               or g == "attach" and "target" in _roles(d, "attach")]
    for source, source_module in sources:
        offered = source.module_fields(source_module)
        for target, target_module, gesture in targets:
            if gesture == "attach" and "source" not in _roles(source.modules[source_module], "attach"):
                continue
            if gesture == "drop" and source.modules[source_module].get("gestures", {}).get("drag") != "source":
                continue
            module = target.modules[target_module]
            prefix = f"{source.id}.{source_module}>{target.id}.{target_module}:{gesture}"
            for name in target.functions:
                planned = _plan(source, source_module, target, target_module, name, shared)
                if planned is None:
                    continue
                call, relation = planned
                returns = target.functions[name].get("returns")
                keep = []
                if relation == "copy":
                    for attach_name, attachable in module.get("attachable", {}).items():
                        mapped = _fill(attachable["shape"], offered)
                        on = "returns" if returns == module.get("over") else "target" if call["this"] == "target" else None
                        if mapped and on:
                            keep.append({"attachable": attach_name, "on": on, "from": "source", "map": mapped})
                result.append({"id": f"{prefix}:{name}", "gesture": gesture,
                               "source": {"plugin": source.id, "module": source_module},
                               "target": {"plugin": target.id, "module": target_module}, "calls": [call],
                               "keep": keep, "relation": "reference" if keep else relation})
            if source.id != target.id:
                for attach_name, attachable in module.get("attachable", {}).items():
                    mapped = _fill(attachable["shape"], offered)
                    if mapped:
                        result.append({"id": f"{prefix}:{attach_name}", "gesture": gesture,
                                       "source": {"plugin": source.id, "module": source_module},
                                       "target": {"plugin": target.id, "module": target_module}, "calls": [],
                                       "keep": [{"attachable": attach_name, "on": "target", "from": "source", "map": mapped}],
                                       "relation": "reference"})
    for plugin in plugins.values():
        for module_name, module in plugin.modules.items():
            if module.get("gestures", {}).get("stretch") != "source":
                continue
            provided = module.get("provides", {})
            for name, function in plugin.functions.items():
                if (function.get("this") or "").rpartition(":")[2] != module_name or not function.get("args"):
                    continue
                if all(arg in provided and "type" in spec and compatible(spec["type"], provided[arg]) or spec.get("optional")
                       for arg, spec in function["args"].items()):
                    args = {arg: {"from": "gesture", "field": arg} for arg in function["args"] if arg in provided}
                    result.append({"id": f"{plugin.id}.{module_name}:stretch:{name}", "gesture": "stretch",
                                   "source": {"plugin": plugin.id, "module": module_name},
                                   "target": {"plugin": plugin.id, "module": module_name},
                                   "calls": [{"function": f"{plugin.id}:{name}", "this": "source", "args": args}],
                                   "keep": [], "relation": "own"})
    return result
