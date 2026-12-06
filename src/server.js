import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from './aggregate.js';
import { load } from './load.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const publicRoot = path.join(root, 'public');
const PORT = Number(process.env.PORT || 3000);
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css'],
  ['.js', 'text/javascript'],
]);

let dataset;
try {
  const data = await readFile(path.join(root, 'data', 'service-usage.json'), 'utf8');
  dataset = load(JSON.parse(data));
  if (!dataset.rows.length) throw new Error('No usable rows');
} catch (error) {
  console.error(`Could not load data/service-usage.json. ${error.message}`);
  process.exit(1);
}

const { rows, start, end, notes } = dataset;
console.log(`loaded ${rows.length} rows ${start}..${end} (${notes.length} data notes)`);

function sendText(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

const server = createServer(async (req, res) => {
  let url;
  let pathname;
  try {
    url = new URL(req.url, 'http://' + req.headers.host);
    pathname = decodeURIComponent(url.pathname);
    // URL parsing removes parent segments, so also check the original request path.
    const rawPath = decodeURIComponent(req.url.split(/[?#]/, 1)[0]);
    if (rawPath.split(/[/\\]/).includes('..')) return sendText(res, 400, 'bad path');
  } catch {
    return sendText(res, 400, 'bad path');
  }

  if (url.pathname === '/api/summary') {
    const service = url.searchParams.get('service') || null;
    const from = url.searchParams.get('from') || null;
    const to = url.searchParams.get('to') || null;
    const summary = summarize(dataset, { service, from, to });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(summary));
  }

  const name = pathname === '/' ? 'index.html' : pathname.replace(/^[/\\]+/, '');
  const file = path.resolve(publicRoot, name);
  const relative = path.relative(publicRoot, file);
  if (name.includes('..') || name.includes('\0') || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return sendText(res, 400, 'bad path');
  }

  try {
    const body = await readFile(file);
    const contentType = contentTypes.get(path.extname(file).toLowerCase()) ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': contentType });
    res.end(body);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return sendText(res, 404, 'not found');
    sendText(res, 500, 'internal server error');
  }
});

server.listen(PORT, () => console.log(`http://localhost:${server.address().port}`));
