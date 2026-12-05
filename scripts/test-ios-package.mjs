import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')).version;
function build() {
  const result = spawnSync(process.execPath, ['scripts/build-ios.mjs'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, 'iPhone source bundle builds successfully');
}
build();
writeFileSync(join(root, 'dist/ios-extension/.env'), 'TEST_KEY=must-not-survive-generated-folder-cleanup\n');
build();
assert.equal(existsSync(join(root, 'dist/ios-extension/.env')), false, 'stale secret files are removed from generated resource folder');
const zip = readFileSync(join(root, `dist/jevitor-ios-personal-${version}.zip`));
const files = new Map();
let offset = 0;
while (zip.readUInt32LE(offset) === 0x04034b50) {
  const compressedSize = zip.readUInt32LE(offset + 18);
  const size = zip.readUInt32LE(offset + 22);
  const nameLength = zip.readUInt16LE(offset + 26), extraLength = zip.readUInt16LE(offset + 28);
  const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
  const start = offset + 30 + nameLength + extraLength;
  const bytes = inflateRawSync(zip.subarray(start, start + compressedSize));
  assert.equal(bytes.length, size, `Uncompressed size matches for ${name}`);
  assert.ok(!/(?:^|\/)(?:\.env|node_modules|vendor|\.git)(?:\.|\/|$)/.test(name), 'archive contains only public runtime resources');
  files.set(name, bytes.toString('utf8'));
  offset = start + compressedSize;
}
const manifest = JSON.parse(files.get('manifest.json'));
assert.deepEqual(manifest.permissions, ['storage']);
assert.equal(String(manifest.content_security_policy?.extension_pages || '').includes('wasm-unsafe-eval'), false);
assert.equal(manifest.minimum_chrome_version, undefined);
assert.equal(manifest.host_permissions.some(value => /localhost|huggingface|<all_urls>/.test(value)), false);
assert.ok(files.has(manifest.background.service_worker));
assert.equal(files.has('src/background/dev-env.js'), false);
assert.equal(files.has('src/offscreen/offscreen.js'), false);
assert.ok(files.get('src/platform.js').includes('IS_IOS = true'));
for (const [name, text] of files) {
  if (name.endsWith('.js')) {
    for (const match of text.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)) {
      if (!match[1].startsWith('.')) continue;
      const dependency = posix.normalize(posix.join(posix.dirname(name), match[1]));
      assert.ok(files.has(dependency), `${name} dependency exists: ${dependency}`);
    }
    for (const match of text.matchAll(/import\(u\('([^']+)'\)\)/g)) assert.ok(files.has(match[1]), `Content-script module exists: ${match[1]}`);
  }
  if (name.endsWith('.html')) {
    for (const match of text.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)) {
      const dependency = posix.normalize(posix.join(posix.dirname(name), match[1]));
      assert.ok(files.has(dependency), `HTML resource exists: ${dependency}`);
    }
  }
}
for (const entry of manifest.content_scripts) {
  for (const name of [...entry.js, ...entry.css]) assert.ok(files.has(name), `Manifest content resource exists: ${name}`);
}
assert.equal(manifest.web_accessible_resources, undefined, 'iPhone pages do not need access to extension modules');
assert.equal(files.get('src/content/content.js').includes('import(u('), false, 'content dependencies are bundled');
console.log(`iPhone package checks passed: ${files.size} files, import graph, manifest resources, archive integrity, and stale-secret exclusion.`);
