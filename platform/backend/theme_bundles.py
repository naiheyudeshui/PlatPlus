"""Portable theme ZIPs using the same format as the original workbench."""
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
from io import BytesIO
import json
from uuid import uuid4
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

from file_assets import FileAssetError, sniff_media_type
from theme_library import KEY, SCHEMA, validate

FORMAT = "workbench.bundle/v1"
CONFIG = "configuration/theme.json"
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
IMAGE_LIMIT = 12 * 1024 * 1024
JSON_LIMIT = 128 * 1024
ZIP_LIMIT = IMAGE_LIMIT + 2 * JSON_LIMIT


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False).encode()


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def checked_theme(config, name):
    validate({"schema": SCHEMA, "defaultId": None,
              "entries": [{"id": "portable", "name": name, "config": config}]})
    return config


def export_theme(files, key, theme_id):
    with files.maintenance_lock:
        value = files.get_setting(key)["value"]
        if key == KEY and value:
            entry = next((entry for entry in value["entries"] if entry["id"] == theme_id), None)
            if entry is None:
                raise FileAssetError("请选择要导出的主题", 404)
            value, name = entry["config"], entry["name"]
        else:
            name = "外观主题"
        if value is None:
            raise FileAssetError("主题尚未保存", 404)
        checked_theme(value, name)
        payloads = {CONFIG: encode(value)}
        assets = []
        if value["image"]:
            asset_id = value["image"]["assetId"]
            asset = files.metadata(asset_id)
            if asset["bytes"] > IMAGE_LIMIT or asset["mediaType"] not in IMAGE_TYPES:
                raise FileAssetError("不支持此壁纸文件")
            path = files.blob_store.verify(asset["sha256"], asset["bytes"])
            payloads["objects/sha256/" + asset["sha256"]] = path.read_bytes()
            assets.append({key: asset[key] for key in ("assetId", "sha256", "bytes", "name", "mediaType")})
        manifest = {
            "format": FORMAT, "scope": "theme", "bundleId": str(uuid4()),
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "workspaceId": files.workspace_id, "libraryId": files.status()["libraryId"],
            "root": {"key": key, "name": name}, "assets": assets, "dependencies": [],
            "files": [{"path": path, "sha256": checksum(data), "bytes": len(data)}
                      for path, data in payloads.items()],
        }
        result = BytesIO()
        with ZipFile(result, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", encode(manifest))
            for path, data in payloads.items():
                archive.writestr(path, data)
        return result.getvalue()


def read_theme(data):
    if not data or len(data) > ZIP_LIMIT:
        raise ValueError("主题包大小无效")
    with ZipFile(BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) not in (2, 3) or len({entry.filename for entry in entries}) != len(entries):
            raise ValueError("主题包文件列表无效")
        for entry in entries:
            limit = JSON_LIMIT if entry.filename in ("manifest.json", CONFIG) else IMAGE_LIMIT
            if entry.file_size > limit or entry.flag_bits & 1 or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
                raise ValueError("主题包包含不支持的文件")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest["format"] != FORMAT or manifest["scope"] != "theme":
            raise ValueError("请选择主题 ZIP")
        name = manifest.get("root", {}).get("name", "导入的主题")
        config = checked_theme(json.loads(archive.read(CONFIG)), name)
        image = config["image"]
        assets = manifest["assets"]
        if not isinstance(assets, list) or len(assets) != int(bool(image)):
            raise ValueError("主题壁纸记录无效")
        asset = assets[0] if image else None
        expected = {CONFIG}
        wallpaper = None
        if image:
            if not isinstance(asset, dict) or asset.get("assetId") != image["assetId"]:
                raise ValueError("主题壁纸记录无效")
            path = "objects/sha256/" + asset["sha256"]
            wallpaper = archive.read(path)
            if (asset["bytes"] != len(wallpaper)
                    or asset["sha256"] != checksum(wallpaper) or asset["mediaType"] not in IMAGE_TYPES
                    or sniff_media_type(wallpaper) != asset["mediaType"] or not isinstance(asset["name"], str)):
                raise ValueError("主题壁纸与记录不符")
            expected.add(path)
        files = manifest["files"]
        declared = {item["path"]: item for item in files}
        if set(declared) != expected or len(files) != len(expected) or set(archive.namelist()) != expected | {"manifest.json"}:
            raise ValueError("主题包文件与清单不符")
        for path in expected:
            content = archive.read(path)
            if declared[path]["bytes"] != len(content) or declared[path]["sha256"] != checksum(content):
                raise ValueError("主题包文件校验失败")
        return manifest, config, name, asset, wallpaper


def import_theme(files, data, request_id):
    if not request_id:
        raise ValueError("缺少主题导入请求编号")
    try:
        manifest, config, name, asset, wallpaper = read_theme(data)
    except (BadZipFile, KeyError, TypeError, AttributeError, RuntimeError) as error:
        raise ValueError("主题 ZIP 格式无效") from error
    fingerprint = checksum(data)
    with files.transaction() as con:
        replay = files._replay(con, request_id, "theme-import", fingerprint)
        if replay is not None:
            return {**replay, "replayed": True}
        value = deepcopy(config)
        mapping = {}
        if asset:
            blob = files.blob_store.publish_stream(BytesIO(wallpaper), len(wallpaper))
            created = files.add_asset(con, blob["sha256"], blob["bytes"], asset["name"], asset["mediaType"])
            mapping[asset["assetId"]] = created["assetId"]
            value["image"]["assetId"] = created["assetId"]
        key = "official.system-theme.imported." + uuid4().hex
        con.execute("INSERT INTO wb_file_setting(workspace_id,key,value_json,revision) VALUES(?,?,?,1)",
                    (files.workspace_id, key, encode(value).decode()))
        files.replace_references(con, "setting", key, list(mapping.values()))
        result = {"ok": True, "scope": "theme", "assetMap": mapping, "sourceLibraryId": manifest.get("libraryId"),
                  "imported": {"key": key, "value": value, "name": name, "revision": 1}, "replayed": False}
        files._receipt(con, request_id, "theme-import", fingerprint, result)
        return result
