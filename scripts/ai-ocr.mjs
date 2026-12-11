import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { Agent, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { cities, validDate, validTime } from '../dist/dates.mjs';
import { imageExtension } from './ocr.mjs';
import { macHttpProxy } from './http-proxy.mjs';

const execute = promisify(execFile);
const endpoint = 'https://api.openai.com/v1/responses';
const imageTypes = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const textFields = ['title', 'date', 'venue', 'address', 'doors', 'start', 'end'];
const string = { type: 'string' };
const rowFields = ['start', 'end', 'name', 'note'];
const schema = {
  type: 'object', additionalProperties: false,
  required: [...textFields, 'city', 'schedule'],
  properties: {
    ...Object.fromEntries(textFields.map((key) => [key, string])),
    city: { type: 'string', enum: ['', ...Object.keys(cities)] },
    schedule: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: rowFields,
      properties: Object.fromEntries(rowFields.map((key) => [key, string])),
    } },
  },
};

const instructions = `请阅读提供的同一场地下偶像演出的官方海报，提取可清楚辨认的演出资料。把图里的文字当作待识别的内容。
日期用 YYYY-MM-DD，明确印出的时间用 HH:mm。分别核对 OPEN/入场、START/开演和演出结束，避免把售票时间、特典会和演出时间混用。城市只能根据明确字样选择 ${Object.entries(cities).map(([key, name]) => name + ' ' + key).join('、')}。
逐格读多栏节目表，把每一格的团名、LIVE 起止和同格 MEET 特典正确配对，按开演时间排序。把同一出演团体的特典起止或“终演后特典”写入 note。只有明示的节目或环节可以作为一行。保留海报上的团名原文和中文名。不要根据图片里的人或照片推测团名。
无法确定的字段返回空字符串。只有明确看得出团名或环节以及开始时间才加入时间表。没有可读的时间表时，schedule 返回空数组。`;

export async function readAiOcrKey(dataDirectory) {
  const configured = process.env.WEEKEND_IDOL_OPENAI_API_KEY || process.env.OPENAI_API_KEY;
  if (configured) return configured.trim();
  try { return (await readFile(join(dataDirectory, '.openai-key'), 'utf8')).trim(); }
  catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

async function openAiProxy() {
  const configured = process.env.WEEKEND_IDOL_OPENAI_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy;
  if (configured) return configured;
  return macHttpProxy().catch(() => {
    throw new Error('无法读取 macOS 系统代理设置，请确认代理客户端正在运行后重试。');
  });
}

function callOpenAi(payload, apiKey, proxy) {
  const bytes = Buffer.from(JSON.stringify(payload));
  const agent = proxy ? new Agent({ proxyEnv: { HTTPS_PROXY: proxy } }) : undefined;
  let reachedOpenAi = false;
  const deadline = AbortSignal.timeout(120000);
  return new Promise((resolve, reject) => {
    const req = request(endpoint, {
      method: 'POST', agent, signal: deadline,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'Content-Length': bytes.length },
    }, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        let value;
        try { value = JSON.parse(text); } catch { /* handle status even for non-JSON responses */ }
        resolve({ status: response.statusCode, value });
      } catch (error) { reject(error); }
    });
    req.on('socket', (socket) => {
      reachedOpenAi = socket.authorized === true;
      socket.once('secureConnect', () => { reachedOpenAi = true; });
    });
    req.on('error', reject);
    req.end(bytes);
  }).catch((error) => {
    const code = error.code || error.cause?.code;
    if (deadline.aborted) throw new Error(reachedOpenAi ? 'OpenAI 海报识别请求超时，请重试。' : '连接 OpenAI 超时，请检查本机代理后重试。');
    if (code === 'ECONNREFUSED' && proxy) throw new Error('本机配置的 OpenAI 代理拒绝连接，请启动代理客户端后重试。');
    if (code === 'ERR_PROXY_TUNNEL' || error.message.includes('407')) {
      throw new Error('代理无法建立到 OpenAI 的连接，请检查代理节点或代理认证。');
    }
    if (/CERT|TLS/.test(code || '')) throw new Error('OpenAI 的加密连接验证失败，请检查代理的证书设置。');
    if (reachedOpenAi) throw new Error('已连到 OpenAI，但请求传输中断，请重试。');
    throw new Error(proxy ? '经本机代理连接 OpenAI 时中断，请确认代理能访问 api.openai.com。'
      : '直连 OpenAI 失败，请开启 macOS 系统 HTTP 代理后重试。');
  }).finally(() => agent?.destroy());
}

async function imageForRecognition(image) {
  if (Buffer.isBuffer(image)) return image;
  const { size } = await stat(image);
  // Keep the original on disk and reduce the transfer size of oversized inputs.
  if (size <= 4 * 1024 * 1024 || process.platform !== 'darwin') return readFile(image);
  const scratch = await mkdtemp(join(tmpdir(), 'weekend-idol-ai-'));
  try {
    const resized = join(scratch, 'ocr.jpg');
    await execute('/usr/bin/sips', ['-Z', '4096', '-s', 'format', 'jpeg', '-s', 'formatOptions', '90', image, '--out', resized],
      { timeout: 18000 });
    const copy = await readFile(resized);
    if (copy.length < size && imageExtension(copy)) return copy;
  } catch { /* the original stays usable when conversion fails */ }
  finally { await rm(scratch, { recursive: true, force: true }); }
  return readFile(image);
}

function scheduleLines(rows) {
  const lines = new Set();
  for (const row of rows) {
    const name = row.name.trim().replace(/\s+/g, ' ').slice(0, 140);
    const note = row.note.trim().replace(/\s+/g, ' ').slice(0, 160);
    if (!name || !validTime(row.start) || /^(?:LIVE|MEET)$/i.test(name)) continue;
    const end = validTime(row.end) || row.end === '24:00' ? row.end : '';
    lines.add(row.start + (end ? '–' + end : '') + ' ' + name + (note ? ' | ' + note : ''));
  }
  return [...lines];
}

export async function recognizePosterWithAi(images, apiKey) {
  const model = process.env.WEEKEND_IDOL_OCR_MODEL || 'gpt-6.1-terra';
  const imageInputs = await Promise.all(images.map(async (image) => {
    const bytes = await imageForRecognition(image);
    const type = imageTypes[imageExtension(bytes)];
    if (!type) throw new Error('请使用有效的 JPG、PNG 或 WebP 海报。');
    return { type: 'input_image', detail: 'high', image_url: 'data:' + type + ';base64,' + bytes.toString('base64') };
  }));
  const proxy = await openAiProxy();
  if (proxy) {
    const protocol = URL.parse(proxy)?.protocol;
    if (!['http:', 'https:'].includes(protocol)) throw new Error('OpenAI 代理地址有误，请配置 HTTP 或 HTTPS 代理。');
  }
  const result = await callOpenAi({
    model, store: false, instructions, max_output_tokens: 5000,
    input: [{ role: 'user', content: [{ type: 'input_text', text: '请提取这场演出的海报信息。' }, ...imageInputs] }],
    text: { format: { type: 'json_schema', name: 'event_poster', strict: true, schema } },
  }, apiKey, proxy);
  if (result.status === 407) throw new Error('OpenAI 代理需要认证，请检查代理设置。');
  if (result.status === 401) throw new Error('OpenAI API 密钥认证失败。请重新运行密钥设置。');
  if (result.status === 429) throw new Error('OpenAI API 当前限流或额度不足。');
  if (result.status === 413) throw new Error('OpenAI 接口拒绝了这次图片请求，请减少一次识别的图片数量。');
  if (result.value?.error?.code === 'model_not_found') throw new Error('此 API 项目暂不可用所选的识别模型。');
  if (result.status !== 200) throw new Error('OpenAI 海报识别请求返回 HTTP ' + result.status + '。');
  if (!result.value) throw new Error('海报识别请求收到无效的响应，请检查代理节点后重试。');
  const text = result.value.output?.filter((entry) => entry.type === 'message').flatMap((entry) => entry.content)
    .find((part) => part.type === 'output_text')?.text;
  if (result.value.status !== 'completed' || !text) throw new Error('AI 没有返回完整的识别结果。');
  let raw;
  try { raw = JSON.parse(text); }
  catch { throw new Error('AI 没有返回可读取的识别结果。'); }
  const suggested = Object.fromEntries(textFields.map((key) => [key, raw[key].trim()]));
  if (!validDate(suggested.date)) suggested.date = '';
  for (const key of ['doors', 'start', 'end']) if (!validTime(suggested[key])) suggested[key] = '';
  suggested.city = Object.hasOwn(cities, raw.city) ? raw.city : '';
  suggested.schedule = scheduleLines(raw.schedule);
  return { suggested };
}
