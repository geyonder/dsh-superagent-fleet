import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveDshRoot } from '../shared/dsh-root.mjs';

/** Load only installed runtime modules; no DSH profile, Session store, or project is opened. */
export async function loadDshRuntime(root = resolveDshRoot()) {
  const modules = join(root, 'node_modules');
  const projectionPackage = join(modules, '@deepseek-ai/dsh-session-projection');
  const projectionRequire = createRequire(join(projectionPackage, 'package.json'));
  const rootRequire = createRequire(join(root, 'package.json'));
  const importInstalled = (path) => import(pathToFileURL(path).href);
  const tryImportOptional = async (pkgName) => {
    try {
      return await importInstalled(rootRequire.resolve(pkgName));
    } catch {
      return null;
    }
  };

  const [cordis, projection, zod, packageText, sessionStore, sessionDataPersisted] = await Promise.all([
    importInstalled(join(modules, '@deepseek-ai/cordis/lib/index.js')),
    importInstalled(join(projectionPackage, 'lib/index.js')),
    importInstalled(projectionRequire.resolve('zod')),
    readFile(join(projectionPackage, 'package.json'), 'utf8'),
    tryImportOptional('@deepseek-ai/dsh-session-store'),
    tryImportOptional('@deepseek-ai/dsh-session-data-persisted'),
  ]);
  return {
    Context: cordis.Context,
    SessionProjectionRegistry: projection.SessionProjectionRegistry,
    SessionStore: sessionStore?.SessionStore ?? null,
    PersistedSessionDataService: sessionDataPersisted?.PersistedSessionDataService ?? null,
    defaultExport: projection.default,
    exports: Object.keys(projection),
    z: zod.z,
    packageJson: JSON.parse(packageText),
  };
}
