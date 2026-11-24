import assert from 'node:assert/strict';
import Schema from '@deepseek-ai/schemastery';

// Optional probe for the future production plugin. The dependency-free P0
// bundle deliberately does not import Schemastery or export Config.
const Config = Schema.object({
  responseText: Schema.string().default('pong'),
});
assert.deepEqual(Config({}), { responseText: 'pong' });
assert.throws(() => Config({ responseText: 42 }));

console.log('Current @deepseek-ai/schemastery default-import probe: PASS');
console.log('This is an isolated runtime capability probe, not bundle Config activation.');
