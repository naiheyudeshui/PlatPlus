def create(ctx):
    return ctx.table("items").insert({"id": ctx.args["id"], "title": ctx.args.get("title"), "slot": ctx.args.get("slot")})


def place(ctx):
    return ctx.table("items").update(ctx.this["id"], {"slot": ctx.args["slot"]})


def resize(ctx):
    return ctx.table("items").update(ctx.this["id"], {"minutes": ctx.args["minutes"]})


def late(row, touched):
    return "放进晚上的槽位了" if row.get("slot") == "late" else None
