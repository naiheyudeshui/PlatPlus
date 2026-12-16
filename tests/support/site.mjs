// Resolve the page's absolute module paths (/platform/…, /plugins/<id>/…) to files, as the
// workbench server does, so node tests can import plugin entries (ADR 0016).
import { register } from 'node:module';

register('./site-hooks.mjs', import.meta.url);
