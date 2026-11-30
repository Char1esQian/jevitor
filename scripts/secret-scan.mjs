/** Local Git audit. Never prints matched credential values or file contents. */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function auditRepository(cwd = process.cwd()) {
  function git(args, input, binary = false) {
    const result = spawnSync('git', ['-c', `safe.directory=${cwd.replaceAll('\\', '/')}`, ...args], {
      cwd, input, encoding: binary ? undefined : 'utf8', maxBuffer: 128 * 1024 * 1024,
    });
    if (result.status !== 0 || result.error) throw new Error(`Git ${args[0]} failed; push blocked until the audit can run.`);
    return result.stdout;
  }
  const known = new Set();
  const envFiles = readdirSync(cwd, { withFileTypes: true })
    .filter(entry => entry.isFile() && !/^\.env\.(?:example|sample)$/.test(entry.name)
      && (/^\.env(?:\.|$)/.test(entry.name) || ['env.local', 'jevitor.env'].includes(entry.name)))
    .map(entry => entry.name);
  for (const file of envFiles) {
    const text = readFileSync(join(cwd, file), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([\w]+)\s*=\s*(.*?)\s*$/);
      if (!match || !/(key|token|secret|password)/i.test(match[1])) continue;
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (value.length >= 8) known.add(value);
    }
  }
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    if (process.env[name]?.length >= 8) known.add(process.env[name]);
  }
  const knownBytes = [...known].flatMap(value => [...new Set([value, encodeURIComponent(value), Buffer.from(value).toString('base64')])]
    .map(value => Buffer.from(value)));
  const objects = new Map();
  const findings = [];
  const forbiddenPath = path => /(?:^|\/)(?:\.env(?:\..*)?|env\.local|jevitor\.env|credentials(?:\..*)?|.*\.(?:pem|p12|pfx|key))$/i.test(path)
    && !/(?:^|\/)(?:\.env\.(?:example|sample)|credentials\.(?:example|sample))$/i.test(path);
  const addObject = (sha, path) => {
    if (path && forbiddenPath(path)) findings.push({ path, kind: 'Local credential file is tracked' });
    if (!objects.has(sha)) objects.set(sha, path || '(Git metadata)');
  };
  for (const line of git(['rev-list', '--objects', '--all']).trim().split('\n').filter(Boolean)) {
    const space = line.indexOf(' ');
    addObject(space < 0 ? line : line.slice(0, space), space < 0 ? '' : line.slice(space + 1));
  }
  for (const entry of git(['ls-files', '--stage', '-z']).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    addObject(entry.slice(0, tab).split(' ')[1], entry.slice(tab + 1));
  }
  const patterns = [
    ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
    ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
    ['API token', /\bsk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{25,}/],
    ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
    ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}/],
    ['Private key', /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/],
    ['Hardcoded credential', /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)["']?\s*[=:]\s*["'][A-Za-z0-9_+\/.=-]{24,}["']/i],
  ];
  let blobs = 0, commits = 0;
  if (objects.size) {
    const output = git(['cat-file', '--batch'], [...objects.keys()].join('\n') + '\n', true);
    let offset = 0;
    while (offset < output.length) {
      const end = output.indexOf(10, offset);
      if (end < 0) throw new Error('Incomplete Git object audit; push blocked.');
      const [sha, type, sizeText] = output.subarray(offset, end).toString('utf8').split(' ');
      const size = Number(sizeText);
      if (!Number.isSafeInteger(size) || size < 0 || end + 1 + size >= output.length) throw new Error('Unreadable Git object; push blocked.');
      const bytes = output.subarray(end + 1, end + 1 + size);
      offset = end + 1 + size + 1;
      if (!['blob', 'commit', 'tag'].includes(type)) continue;
      if (type === 'blob') blobs++;
      if (type === 'commit') commits++;
      const path = objects.get(sha);
      if (knownBytes.some(value => bytes.includes(value))) findings.push({ path, kind: 'Local secret value found in Git' });
      const text = bytes.toString('utf8');
      for (const [kind, pattern] of patterns) if (pattern.test(text)) findings.push({ path, kind });
    }
  }
  return { blobs, commits, findings: [...new Map(findings.map(item => [`${item.path}:${item.kind}`, item])).values()] };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const audit = auditRepository();
    if (audit.findings.length) {
      console.error('Secret scan blocked the push:');
      for (const finding of audit.findings) console.error(`  ${finding.path}: ${finding.kind}`);
      console.error('Remove credentials from the index and affected commits, then run npm run scan:secrets again.');
      process.exitCode = 1;
    } else console.log(`Secret scan passed: ${audit.commits} commits and ${audit.blobs} file objects checked. No key values were printed.`);
  } catch { console.error('Secret scan could not complete. Push blocked; run npm run scan:secrets to check local Git access.'); process.exitCode = 1; }
}
