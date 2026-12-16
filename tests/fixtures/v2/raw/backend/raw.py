def add(ctx):
    return ctx.table("entries").insert({key: ctx.args.get(key) for key in ("id", "title", "minutes")})
