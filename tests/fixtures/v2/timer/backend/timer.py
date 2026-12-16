def start(ctx):
    subject = ctx.args.get("subject") or {}
    now = int(ctx.now.timestamp())
    return ctx.table("runs").insert({"id": ctx.new_id("run"), "label": subject.get("title") or "未命名",
                                     "planned": subject.get("planned"), "started_at": now})


def finish(ctx):
    end = ctx.args.get("due") or int(ctx.now.timestamp())
    return ctx.table("runs").update(ctx.this["id"], {"status": "done", "ended_at": end,
                                                     "elapsed": end - ctx.this["started_at"]})


def listing(ctx):
    return {"runs": ctx.table("runs").rows(order="{id}")}
