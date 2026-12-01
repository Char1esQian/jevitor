import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, relative, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const path = resolve(root, `.${pathname}`);
    const resource = relative(root, path).split(sep).join('/');
    // Only serve fixture assets and source, never local keys or Git objects.
    if (!path.startsWith(root.endsWith(sep) ? root : root + sep)
      || !/^(?:src\/|scripts\/fixtures\/|dist\/ios-extension\/)/.test(resource)) {
      res.writeHead(404).end(); return;
    }
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
}).listen(8766, '127.0.0.1');
