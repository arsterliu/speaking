// One content revision for the entire graph keeps relative module imports on
// the same build. Only explicitly public files can have immutable URLs.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export function workspaceAssets(publicFiles) {
  const read = name => readFileSync(new URL('../public/' + name, import.meta.url));
  const template = read('workspace.html').toString().replaceAll('\r\n','\n');
  const hash = createHash('sha256').update(template);
  const files = new Map();
  for (const [path, [file, type]] of Object.entries(publicFiles)) {
    const body = read(file);
    hash.update(JSON.stringify([path, type, body.length])).update(body);
    files.set(path, {body, type});
  }
  const version = hash.digest('hex').slice(0, 20);
  const prefix = '/_ui/' + version;
  const html = template.replace(/(src|href)="\/(?!\/)/g, '$1="' + prefix + '/')
    .replace('<html ', '<html data-build="' + version + '" ');
  const login = html.replace(/^.*href="[^"]*\/(?:learning-ui|practice-entry|workspace-operations)\.css".*\n/gm, '')
    .replace('正在打开你的工作台…', '正在打开登录页…');

  function document(res, path, configured) {
    const page = path === '/login' ? login.replace('<html ', '<html data-configured="' + configured + '" ') : html;
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    res.end(page);
  }

  function serve(res, path) {
    const versioned = path.startsWith(prefix + '/');
    const item = files.get(versioned ? path.slice(prefix.length) : path);
    if (!item) {
      if (!path.startsWith('/_ui/')) return false;
      // Never serve this release's bytes at another release's immutable URL.
      res.writeHead(404); res.end(); return true;
    }
    if (versioned && !item.type.startsWith('text/html')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
    // Caddy handles content negotiation and compression at the proxy.
    res.writeHead(200, {'Content-Type':item.type, 'Content-Length':item.body.length});
    res.end(item.body);
    return true;
  }
  return {version, document, serve};
}
