// Copies the roomly-web version (managed by Changesets) to VERSION, root package.json and pyproject.toml.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('apps/web/package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`unexpected version: ${version}`);

writeFileSync('VERSION', `${version}\n`);

const root = JSON.parse(readFileSync('package.json', 'utf8'));
root.version = version;
writeFileSync('package.json', `${JSON.stringify(root, null, 2)}\n`);

const py = readFileSync('apps/api/pyproject.toml', 'utf8');
writeFileSync('apps/api/pyproject.toml', py.replace(/^version = ".*"$/m, `version = "${version}"`));

console.log(`synced version ${version}`);
