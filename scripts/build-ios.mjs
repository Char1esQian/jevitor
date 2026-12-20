/** Build a credential-free Safari extension bundle for Apple's packagers. */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { resolve, join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, 'dist');
const output = join(dist, 'ios-extension');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const files = [
  'src/background/ios-background.js', 'src/background/input-sanitizer.js',
  'src/core/types.js', 'src/core/cache.js', 'src/core/decision-engine.js',
  'src/core/model-manager.js', 'src/core/media-policy.js', 'src/core/scoring.js',
  'src/core/host-access.js',
  'src/core/backends/google-backend.js', 'src/core/backends/local-backend.js',
  'src/sites/x-adapter.js', 'src/sites/x-dom.js', 'src/storage/settings.js',
  'src/content/content.js', 'src/content/filter-ui.js', 'src/content/filter.css',
  'src/content/reveal-gesture.js',
  'src/content/post-badge.js', 'src/content/scores-panel.js', 'src/content/x-feedback.js',
  'src/popup/popup.html', 'src/popup/popup.js', 'src/popup/popup.css',
  'src/options/options.html', 'src/options/options.js', 'src/options/options.css',
  'src/ios.css', 'assets/icons/icon16.png', 'assets/icons/icon32.png',
  'assets/icons/icon48.png', 'assets/icons/icon128.png', 'LICENSE',
];
const entries = new Map(files.map(path => [path, readFileSync(join(root, path))]));
const iosPlatform = "export const IS_IOS = true;\nexport const SUPPORTED_BACKENDS = ['google-decision', 'local-heuristic'];\n";
entries.set('src/platform.js', Buffer.from(iosPlatform));
// The desktop build intentionally uses readable dynamic modules. For Safari's
// isolated content-script context, ship a single classic script instead.
const namespaces = [];
const contentSource = entries.get('src/content/content.js').toString('utf8')
  .replace(/import\(u\('([^']+)'\)\)/g, (_match, path) => {
    const symbol = `iosModule${namespaces.length}`;
    namespaces.push(`import * as ${symbol} from './${path}';`);
    return `Promise.resolve(${symbol})`;
  });
if (!namespaces.length || contentSource.includes('import(u(')) throw new Error('Unrecognized content-script module loader.');
const bundled = await build({
  stdin: { contents: namespaces.join('\n') + '\n' + contentSource, resolveDir: root, sourcefile: 'ios-content-entry.js', loader: 'js' },
  bundle: true, write: false, format: 'iife', target: 'safari17', logLevel: 'silent',
  plugins: [{ name: 'iphone-profile', setup(builder) {
    builder.onLoad({ filter: /[\\/]src[\\/]platform\.js$/ }, () => ({ contents: iosPlatform, loader: 'js' }));
  } }],
});
entries.set('src/content/content.js', Buffer.from(bundled.outputFiles[0].text));
delete manifest.minimum_chrome_version;
delete manifest.options_page;
delete manifest.optional_host_permissions;
if (manifest.content_security_policy?.extension_pages) {
  manifest.content_security_policy.extension_pages =
    manifest.content_security_policy.extension_pages.replace(" 'wasm-unsafe-eval'", '');
}
delete manifest.web_accessible_resources;
manifest.name = 'Jevitor — iPhone personal test';
manifest.description = 'Personal Safari test: filter x.com using your own Google API key or the local heuristic.';
manifest.options_ui = { page: 'src/options/options.html', open_in_tab: true };
manifest.permissions = ['storage'];
manifest.host_permissions = ['https://x.com/*', 'https://twitter.com/*', 'https://generativelanguage.googleapis.com/*'];
manifest.background = { service_worker: 'src/background/ios-background.js', type: 'module' };
manifest.content_scripts[0].css.push('src/ios.css');
entries.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
for (const page of ['src/options/options.html', 'src/popup/popup.html']) {
  const html = entries.get(page).toString('utf8').replace('</head>', '<link rel="stylesheet" href="../ios.css" />\n</head>');
  entries.set(page, Buffer.from(html));
}

// Check the allowlisted resources against local keys without logging values.
const secrets = new Set();
for (const name of ['.env', '.env.local', 'env.local', 'jevitor.env']) {
  if (!existsSync(join(root, name))) continue;
  for (const line of readFileSync(join(root, name), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([\w]+)\s*=\s*(.*?)\s*$/);
    if (!match || !/(key|secret|token|password)/i.test(match[1])) continue;
    const value = match[2].replace(/^(["'])(.*)\1$/, '$2');
    if (value.length >= 8) secrets.add(value);
  }
}
for (const [path, bytes] of entries) {
  if (/(?:^|\/)(?:\.env|env\.local|jevitor\.env|\.git|node_modules|vendor)(?:\.|\/|$)/.test(path)) throw new Error('A private or unsupported resource entered the iPhone bundle.');
  if ([...secrets].some(secret => bytes.includes(Buffer.from(secret)))) throw new Error(`A local credential was found in ${path}; build stopped.`);
}

mkdirSync(dist, { recursive: true });
if (relative(realpathSync(root), realpathSync(dist)) !== 'dist') throw new Error('Unexpected build output directory.');
// Remove only the generated output folder, after checking its real location.
if (existsSync(output)) {
  const actual = realpathSync(output);
  const parent = realpathSync(dist);
  const within = relative(parent, actual);
  if (within !== 'ios-extension' || resolve(output) !== resolve(dist, 'ios-extension')) throw new Error('Unexpected generated output path.');
  rmSync(output, { recursive: true, force: true });
}
for (const [path, bytes] of entries) {
  const target = join(output, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

// Minimal standard ZIP writer, avoiding a packaging dependency or private APIs.
const table = Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const local = [], central = [];
let offset = 0;
for (const [path, bytes] of entries) {
  const name = Buffer.from(path.replaceAll(sep, '/'));
  const compressed = deflateRawSync(bytes);
  const crc = crc32(bytes);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(8, 8); header.writeUInt16LE(0x21, 12);
  header.writeUInt32LE(crc, 14); header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
  local.push(header, name, compressed);
  const directory = Buffer.alloc(46);
  directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
  directory.writeUInt16LE(0x0800, 8); directory.writeUInt16LE(8, 10); directory.writeUInt16LE(0x21, 14);
  directory.writeUInt32LE(crc, 16); directory.writeUInt32LE(compressed.length, 20);
  directory.writeUInt32LE(bytes.length, 24); directory.writeUInt16LE(name.length, 28); directory.writeUInt32LE(offset, 42);
  central.push(directory, name);
  offset += header.length + name.length + compressed.length;
}
const directory = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.size, 8); end.writeUInt16LE(entries.size, 10);
end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
const zip = join(dist, `jevitor-ios-personal-${manifest.version}.zip`);
writeFileSync(zip, Buffer.concat([...local, directory, end]));
console.log(`iPhone extension resources: ${output}`);
console.log(`Apple packager input: ${zip} (${entries.size} files; no local credentials)`);
console.log('This ZIP is source input for Apple packaging, not a signed IPA or an installed iPhone app.');
