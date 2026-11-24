import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveDshRoot } from '../shared/dsh-root.mjs';

/** Load only installed runtime modules; no DSH profile, Session store, or project is opened. */
export async function loadDshRuntime(root = resolveDshRoot()) {
  const modules = join(root, 'node_modules');
  const projectionPackage = join(modules, '@deepseek-ai/dsh-session-projection');
  const importInstalled = (path) => import(pathToFileURL(path).href);
  const [cordis, projection, zod, packageText] = await Promise.all([
    importInstalled(join(modules, '@deepseek-ai/cordis/lib/index.js')),
    importInstalled(join(projectionPackage, 'lib/index.js')),
    importInstalled(join(projectionPackage, 'node_modules/zod/index.js')),
    readFile(join(projectionPackage, 'package.json'), 'utf8'),
  ]);
  return {
    Context: cordis.Context,
    SessionProjectionRegistry: projection.SessionProjectionRegistry,
    defaultExport: projection.default,
    exports: Object.keys(projection),
    z: zod.z,
    packageJson: JSON.parse(packageText),
  };
}
