def add(ctx):
    return ctx.table("spans").insert({"id": ctx.args["id"], "parent_id": ctx.args.get("parent_id"), "label": ctx.args["id"]})
