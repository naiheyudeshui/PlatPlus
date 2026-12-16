"""Validate the existing Workbench contracts, without network schema resolution."""
import json
import math
from pathlib import Path
from urllib.parse import urljoin
from jsonschema import Draft202012Validator
from offline_schema import offline_validator

ROOT = Path(__file__).resolve().parents[2]
SCHEMAS = ROOT / 'spec/contracts'
def validator(schema_name, definition=None):
    resources = {}
    for path in sorted(SCHEMAS.glob('*.schema.json')):
        document = json.loads(path.read_text(encoding='utf-8'))
        if '$id' in document:
            resources[document['$id']] = document
        # Existing contracts use IDs with several historic base paths.
        for base in ('https://rsim.local/3dworkbench/', 'https://rsim.local/3dworkbench/plugin/'):
            resources[urljoin(base, path.name)] = document
    schema = json.loads((SCHEMAS / schema_name).read_text(encoding='utf-8'))
    Draft202012Validator.check_schema(schema)
    if definition is not None:
        return offline_validator({"$ref": schema["$id"] + "#/$defs/" + definition}, resources)
    return offline_validator(schema, resources)

def _check_views(manifest):
    views = manifest.get("views", [])
    for index, view in enumerate(views):
        last = index == len(views) - 1
        if last == ("when" in view):
            raise ValueError(f"$.views[{index}]: 只有最后一项不写 when，它是兜底视图")
        when = view.get("when", {})
        for key, value in when.items():
            if isinstance(value, float) and not math.isfinite(value):
                raise ValueError(f"$.views[{index}].when.{key}: 需要有限的 CSS px 数值")
        for low, high in (("minWidthPx", "widthBelowPx"), ("minHeightPx", "heightBelowPx")):
            if low in when and high in when and when[low] >= when[high]:
                raise ValueError(f"$.views[{index}].when.{high}: 必须大于 {low}")
