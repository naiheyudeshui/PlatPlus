import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const plugins = new Map();
for (const group of ['plugins/official', 'tests/fixtures/plugins']) {
  for (const name of readdirSync(join(ROOT, group))) {
    const manifest = join(ROOT, group, name, 'plugin.json');
    if (existsSync(manifest)) plugins.set(JSON.parse(readFileSync(manifest, 'utf8')).id, join(ROOT, group, name));
  }
}

// A file URL keeps the page's ?v= cache key as its query.
const file = (path, query) => pathToFileURL(path).href + (query ? '?' + query : '');

export async function resolve(specifier, context, next) {
  const [path, query] = specifier.split('?');
  if (path.startsWith('/platform/')) return next(file(join(ROOT, path.slice(1)), query), context);
  const plugin = /^\/plugins\/([^/]+)\/(.*)$/.exec(path);
  if (plugin && plugins.has(plugin[1])) return next(file(join(plugins.get(plugin[1]), plugin[2]), query), context);
  return next(specifier, context);
}
