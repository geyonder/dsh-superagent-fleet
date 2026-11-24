import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDshRoot } from '../shared/dsh-root.mjs';

const dshRequire = createRequire(join(resolveDshRoot(), 'package.json'));
const runtimePackages = new Map(
  ['@deepseek-ai/cordis', '@deepseek-ai/schemastery'].map((specifier) => [
    specifier,
    pathToFileURL(dshRequire.resolve(specifier)).href,
  ]),
);

export async function resolve(specifier, context, nextResolve) {
  if (runtimePackages.has(specifier)) {
    return { url: runtimePackages.get(specifier), shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
