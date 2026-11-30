/**
 * Minimal `.env` loader for Node test scripts (no dependency, no bundler).
 *
 * Reads `.env`, `env.local`, then `.env.local` from the repo root. Real
 * environment variables are never overwritten, so `GEMINI_API_KEY=… npm run
 * test:google` still wins over the file.
 *
 * Format: KEY=VALUE, one per line, optional `export`, optional quotes,
 * `#` comments. Good enough for one API key; not a full dotenv clone.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnv(files = ['.env', 'env.local', '.env.local']) {
  for (const name of files) {
    const path = join(ROOT, name);
    if (!existsSync(path)) continue;
    let text = '';
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      const key = m[1];
      let value = m[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (value === '' || key in process.env) continue;
      process.env[key] = value;
    }
  }
  return process.env;
}
