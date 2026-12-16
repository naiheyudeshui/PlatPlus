def create(ctx):
    values = {"id": ctx.args["id"], "title": ctx.args.get("title"), "minutes": ctx.args.get("minutes")}
    return ctx.table("cards").insert(values)


def rename(ctx):
    return ctx.table("cards").update(ctx.this["id"], {"title": ctx.args["title"]})


def delete(ctx):
    return {"deleted": ctx.table("cards").delete(ctx.this["id"])}


def record(ctx):
    work = ctx.args["work"]
    return ctx.table("log").insert({"id": ctx.new_id("log"), "card_id": ctx.this["id"],
                                    "seconds": work.get("seconds"), "started_at": work.get("started_at")})


def listing(ctx):
    return {"cards": ctx.table("cards").rows(order="{id}"), "log": ctx.table("log").rows(order="{id}")}


def long(row, touched):
    return "超过两小时的卡片请拆分" if (row.get("minutes") or 0) > 120 else None
