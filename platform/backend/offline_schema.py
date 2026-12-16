"""Offline Draft 2020-12 validation for desktop and Android jsonschema profiles."""
from __future__ import annotations

from inspect import signature

from jsonschema import Draft202012Validator


def offline_validator(schema, resources, *, base_uri=""):
    """Resolve only supplied documents; never retrieve a URL or local file.

    Android uses jsonschema 4.17 with pure Python pyrsistent because the newer
    rpds native dependency has no Android wheel. Desktop keeps its modern API.
    """
    if "registry" in signature(Draft202012Validator).parameters:
        from referencing import Registry, Resource
        from referencing.jsonschema import DRAFT202012

        registry = Registry().with_resources(
            (uri, Resource.from_contents(document, default_specification=DRAFT202012))
            for uri, document in resources.items()
        )
        return Draft202012Validator(schema, registry=registry)

    from jsonschema import RefResolver

    class LocalResolver(RefResolver):
        def resolve_remote(self, uri):
            raise ValueError("Schema resource is not bundled: " + uri)

    # A wrapper referring to its own base URI must not overwrite the bundled
    # document in RefResolver's store with that same wrapper (recursive $ref).
    resolver_base = "" if schema == {"$ref": base_uri} else base_uri or schema.get("$id", "")
    resolver = LocalResolver(base_uri=resolver_base, referrer=schema, store=resources)
    return Draft202012Validator(schema, resolver=resolver)
