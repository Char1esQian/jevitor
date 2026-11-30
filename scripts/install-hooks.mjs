import { spawnSync } from 'node:child_process';

const cwd = process.cwd();
const git = args => spawnSync('git', ['-c', `safe.directory=${cwd.replaceAll('\\', '/')}`, ...args], { encoding: 'utf8' });
if (git(['rev-parse', '--git-dir']).status !== 0) {
  console.log('Git hooks skipped: this folder is not a Git checkout.');
} else {
  const current = git(['config', '--get', 'core.hooksPath']).stdout.trim();
  if (current && current !== '.githooks') {
    console.error('Existing Git hooks preserved. Add node scripts/secret-scan.mjs to your pre-push hook to enable scanning.');
    process.exitCode = 1;
  } else if (git(['config', '--local', 'core.hooksPath', '.githooks']).status !== 0) {
    console.error('Could not install the pre-push hook. Run npm run setup:hooks from your normal Git session.');
    process.exitCode = 1;
  } else console.log('Installed Jevitor pre-push secret scan.');
}
