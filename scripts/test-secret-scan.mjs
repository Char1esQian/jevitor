import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const scanner = fileURLToPath(new URL('./secret-scan.mjs', import.meta.url));
const hooks = fileURLToPath(new URL('../.githooks/', import.meta.url));
const tempRoot = resolve(tmpdir());
const temp = mkdtempSync(join(tempRoot, 'jevitor-secret-tests-'));
let count = 0;
function run(cwd, command, args) {
  return spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}
function git(cwd, args) {
  const result = run(cwd, 'git', ['-c', `safe.directory=${cwd.replaceAll('\\', '/')}`, ...args]);
  assert.equal(result.status, 0, `Git ${args[0]} failed`);
  return result.stdout;
}
function repo(name) {
  const path = join(temp, name);
  mkdirSync(path);
  git(path, ['init', '-b', 'main']);
  git(path, ['config', 'user.name', 'Secret scan test']);
  git(path, ['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(path, '.gitignore'), '.env\n.env.*\n');
  writeFileSync(join(path, 'README.md'), 'Safe fixture\n');
  git(path, ['add', '.']);
  git(path, ['commit', '-m', 'Clean start']);
  return path;
}
function scan(cwd) { return run(cwd, process.execPath, [scanner]); }
function check(name, condition) { assert.ok(condition, name); console.log(`ok   ${name}`); count++; }
const providerKey = 'AIza' + 'Z'.repeat(35);
const localKey = 'local-only-' + '9x'.repeat(22);

try {
  const clean = repo('clean');
  writeFileSync(join(clean, '.env'), `GEMINI_API_KEY=${providerKey}\n`);
  const cleanResult = scan(clean);
  check('ignored local API keys do not block a clean repository', cleanResult.status === 0);
  check('scan output never prints the local key', !(cleanResult.stdout + cleanResult.stderr).includes(providerKey));

  const staged = repo('staged');
  writeFileSync(join(staged, 'config.json'), JSON.stringify({ apiKey: providerKey }));
  git(staged, ['add', 'config.json']);
  const stagedResult = scan(staged);
  check('staged credentials are rejected before they are committed', stagedResult.status === 1);
  check('rejection identifies the path without printing credentials', stagedResult.stderr.includes('config.json') && !stagedResult.stderr.includes(providerKey));

  const json = repo('generic-json');
  writeFileSync(join(json, 'config.json'), JSON.stringify({ apiKey: localKey }));
  git(json, ['add', 'config.json']);
  check('generic hardcoded JSON credentials are detected', scan(json).status === 1);

  const history = repo('history');
  writeFileSync(join(history, 'oops.txt'), providerKey);
  git(history, ['add', '.']); git(history, ['commit', '-m', 'Accidental credential']);
  git(history, ['rm', 'oops.txt']); git(history, ['commit', '-m', 'Delete credential']);
  check('deleting a key from the latest tree does not hide it in history', scan(history).status === 1);

  const encoded = repo('encoded');
  writeFileSync(join(encoded, '.env'), `CUSTOM_API_KEY=${localKey}\n`);
  writeFileSync(join(encoded, 'encoded.txt'), Buffer.from(localKey).toString('base64'));
  git(encoded, ['add', 'encoded.txt']);
  check('encoded copies of actual local key values are detected', scan(encoded).status === 1);

  const trackedEnv = repo('tracked-env');
  writeFileSync(join(trackedEnv, '.env'), 'KEY=short\n');
  git(trackedEnv, ['add', '-f', '.env']);
  check('credential files are rejected even when their values lack a known token format', scan(trackedEnv).status === 1);

  const metadata = repo('metadata');
  git(metadata, ['commit', '--allow-empty', '-m', providerKey]);
  check('credentials in commit messages are detected', scan(metadata).status === 1);

  const pushRepo = repo('push');
  mkdirSync(join(pushRepo, 'scripts'));
  copyFileSync(scanner, join(pushRepo, 'scripts', 'secret-scan.mjs'));
  git(pushRepo, ['add', '.']); git(pushRepo, ['commit', '-m', 'Install scanner']);
  const remote = join(temp, 'remote.git');
  mkdirSync(remote); git(remote, ['init', '--bare']);
  git(pushRepo, ['remote', 'add', 'origin', remote]);
  const push = () => run(pushRepo, 'git', ['-c', `safe.directory=${pushRepo.replaceAll('\\', '/')}`,
    '-c', `core.hooksPath=${hooks.replaceAll('\\', '/')}`, 'push', 'origin', 'HEAD:refs/heads/main']);
  check('actual pre-push hook permits a clean push to a temporary local remote', push().status === 0);
  const cleanHead = git(pushRepo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(pushRepo, 'leak.txt'), providerKey);
  git(pushRepo, ['add', '.']); git(pushRepo, ['commit', '-m', 'Credential fixture']);
  const rejected = push();
  check('actual pre-push hook rejects a credential-bearing push', rejected.status !== 0 && rejected.stderr.includes('Secret scan blocked'));
  check('rejected push leaves the remote at the clean commit', git(pushRepo, ['ls-remote', 'origin', 'refs/heads/main']).startsWith(cleanHead));
  check('hook rejection output does not disclose the credential', !(rejected.stdout + rejected.stderr).includes(providerKey));
} finally {
  // Only remove this test's generated directory within the system temp root.
  const target = resolve(temp);
  if (!target.startsWith(tempRoot + sep) || !target.split(sep).at(-1).startsWith('jevitor-secret-tests-')) throw new Error('Unexpected test cleanup path');
  rmSync(target, { recursive: true, force: true });
}
console.log(`\n${count} passed`);
