import { execFile } from 'node:child_process';
import { Agent, request } from 'node:https';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function macHttpProxy() {
  if (process.platform !== 'darwin') return '';
  const { stdout } = await run('/usr/sbin/scutil', ['--proxy'], { timeout: 5000 });
  const values = Object.fromEntries([...stdout.matchAll(/^\s*(HTTPS?(?:Enable|Proxy|Port))\s*:\s*([^\r\n]+)$/gm)]
    .map(([, key, value]) => [key, value.trim()]));
  for (const protocol of ['HTTPS', 'HTTP']) {
    const host = values[protocol + 'Proxy'];
    const port = values[protocol + 'Port'];
    if (values[protocol + 'Enable'] === '1' && /^[a-z\d.\-]+$/i.test(host || '') && /^\d{1,5}$/.test(port || '')) {
      return 'http://' + host + ':' + port;
    }
  }
  return '';
}

export async function publicGalleryNetwork() {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || await macHttpProxy().catch(() => '');
  const protocol = URL.parse(proxy)?.protocol;
  if (!['http:', 'https:'].includes(protocol)) return { fetch, close() {} };
  const agent = new Agent({ proxyEnv: { HTTPS_PROXY: proxy }, maxSockets: 8, keepAlive: true });
  function throughProxy(url, { signal, headers } = {}) {
    return new Promise((resolve, reject) => {
      const outgoing = request(url, { agent, signal, headers: { 'Accept-Encoding': 'identity', ...headers } }, (incoming) => {
        if (incoming.statusCode < 200 || incoming.statusCode >= 300) {
          incoming.resume();
          reject(Object.assign(new Error('微博资源暂时无法读取'), { status: incoming.statusCode }));
          return;
        }
        if (incoming.statusCode === 204 || incoming.statusCode === 205) {
          incoming.resume();
          resolve(new Response(null, { status: incoming.statusCode }));
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
        resolve(new Response(Readable.toWeb(incoming), { status: incoming.statusCode, headers }));
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
  }
  return { fetch: throughProxy, close: () => agent.destroy() };
}
