"""Data-only host theme library; validated before a setting/asset transaction."""
import json
import math
import re
KEY = "official.system-theme.library"
SCHEMA = "workbench.theme-library/v1"
def validate(value):
    def fail(): raise ValueError("Invalid theme library")
    if not isinstance(value,dict) or set(value)!={"schema","defaultId","entries"} or value["schema"]!=SCHEMA or not isinstance(value["entries"],list) or len(value["entries"])>40: fail()
    ids=set()
    for e in value["entries"]:
        if not isinstance(e,dict) or set(e)!={"id","name","config"}: fail()
        if not isinstance(e["id"],str) or not re.fullmatch(r"[a-zA-Z0-9._-]{1,100}",e["id"]) or e["id"] in ids: fail()
        ids.add(e["id"])
        if not isinstance(e["name"],str) or not e["name"].strip() or len(e["name"])>80 or any(ord(c)<32 for c in e["name"]): fail()
        c=e["config"]
        legacy=isinstance(c,dict) and c.get("version")==3
        keys={"version","mode","preset","accent","page","panel","image","blur","overlay","surfaceOpacity","atmosphere" if legacy else "style"}
        if isinstance(c,dict) and "palettes" in c:
            keys.add("palettes")
            validate_palettes(c["palettes"])
        if isinstance(c,dict) and "paletteMode" in c:
            keys.add("paletteMode")
            if c["paletteMode"] not in ("auto","custom"): fail()
        if not isinstance(c,dict) or set(c)!=keys or type(c["version"]) is not int or c["version"] not in (3,4) or c["mode"] not in ("dark","light") or not isinstance(c["preset"],str) or len(c["preset"])>40: fail()
        # Legacy patterns are accepted only as old data, never as a v4 option.
        if legacy:
            if c["atmosphere"] not in ("none","grid","glow"): fail()
        elif c["style"] not in ("office","neumorphic"): fail()
        for k in ("accent","page","panel"):
            if not isinstance(c[k],str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",c[k]): fail()
        for k,low,high in (("blur",0,40),("overlay",.2,.9),("surfaceOpacity",0,1)):
            if type(c[k]) not in (float,int) or not math.isfinite(c[k]) or not low<=c[k]<=high: fail()
        image=c["image"]
        if image is not None:
            if not isinstance(image,dict) or set(image)!={"assetId","width","height","name"}: fail()
            if not isinstance(image["assetId"],str) or not re.fullmatch(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}",image["assetId"]): fail()
            if any(type(image[k]) is not int or not 0<image[k]<=100000 for k in ("width","height")) or not isinstance(image["name"],str) or len(image["name"])>120: fail()
    if value["defaultId"] is not None and (not isinstance(value["defaultId"],str) or value["defaultId"] not in ids): fail()
    if len(json.dumps(value,ensure_ascii=False).encode())>131072: fail()
    return value

def validate_palettes(value):
    if not isinstance(value,dict) or set(value)!={"dark","light"}: raise ValueError("Invalid theme palettes")
    for p in value.values():
        if not isinstance(p,dict) or set(p)!={"page","panel"} or any(not isinstance(x,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",x) for x in p.values()): raise ValueError("Invalid theme palette colors")
