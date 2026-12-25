'use strict';
/*
 * Надёжная связь с сервером.
 * Часть провайдеров пропускает первые килобайты ответа и «замораживает» соединение:
 * вход проходит, а журнал грузится бесконечно. Поэтому следим, что данные идут;
 * если встали — обрываем, пробуем запасной адрес или честно пишем, в чём дело.
 */

/**
 * Запасной адрес сервера — посредник в России (см. relay/README.md).
 * Пустая строка — посредника нет, работаем только напрямую.
 */
const RELAY_URL = 'https://d5d4ommjqrb39tdvq5nl.pzzsjmlr.apigw.yandexcloud.net';

const NET = { firstByte: 20000, idle: 12000, relayFirstByte: 9000, relayIdle: 7000, single: 60000, upload: 600000, part: 1048576 };
const NET_MESSAGE = 'Интернет-провайдер не пропускает данные журнала: соединение открылось, но данные не идут. Почта и пароль верные. Попробуйте другую сеть — например, раздайте интернет с телефона — и нажмите «Повторить».';
class NetworkStallError extends Error { constructor() { super(NET_MESSAGE); this.name = 'NetworkStallError'; } }
const isNetworkError = error => /NetworkStallError|не пропускает данные|Failed to fetch|NetworkError|Load failed|AuthRetryableFetchError/i.test((error?.name || '') + ' ' + (error?.message || error || ''));

const routeKey = 'masters-journal-route';
let useRelay = false;
try { const until = Number(localStorage.getItem(routeKey)); useRelay = !!RELAY_URL && until > Date.now(); } catch {}
function setRoute(relay) {
  if (useRelay === relay) return;
  useRelay = relay;
  // Раз в сутки снова пробуем прямой путь.
  try { if (relay) localStorage.setItem(routeKey, String(Date.now() + 864e5)); else localStorage.removeItem(routeKey); } catch {}
}

/** Один запрос с контролем: первый ответ и паузы между порциями данных ограничены по времени. */
async function watchedFetch(url, options, limits, onProgress) {
  const controller = new AbortController(), outer = options.signal;
  const abortOuter = () => controller.abort();
  if (outer?.aborted) controller.abort(); else outer?.addEventListener('abort', abortOuter);
  let timer, stalled = false;
  const arm = ms => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; controller.abort(); }, ms); };
  try {
    arm(limits.first);
    const response = await fetch(url, { ...options, signal: controller.signal });
    const chunks = [];
    let received = 0;
    if (response.body) {
      const reader = response.body.getReader(), total = Number(response.headers.get('content-length')) || 0;
      for (;;) {
        arm(limits.idle);
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); received += value.length;
        onProgress?.(received, total);
      }
    }
    const empty = [101, 204, 205, 304].includes(response.status);
    return new Response(empty ? null : new Blob(chunks), { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    if (stalled) throw new NetworkStallError();
    throw error;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', abortOuter);
  }
}

/** Через посредника большие файлы идут частями: у него ограничен размер одного ответа. */
async function relayDownload(url, options, limits, onProgress) {
  const parts = [];
  let offset = 0, type = '';
  for (;;) {
    const headers = new Headers(options.headers);
    headers.set('Range', 'bytes=' + offset + '-' + (offset + NET.part - 1));
    const response = await watchedFetch(url, { ...options, headers }, limits, got => onProgress?.(offset + got, 0));
    if (response.status === 416 && offset) break;
    if (response.status !== 206) return response; // ошибка или сервер отдал файл целиком
    const blob = await response.blob();
    type = response.headers.get('content-type') || type;
    parts.push(blob); offset += blob.size;
    if (blob.size < NET.part) break;
  }
  return new Response(new Blob(parts), { status: 200, headers: { 'Content-Type': type || 'application/octet-stream' } });
}

let onDownloadProgress = null;
/** fetch для клиента Supabase: прямой путь ↔ посредник, повтор, понятная ошибка. */
async function journalFetch(input, options = {}) {
  const url = String(input?.url || input), path = url.slice(SUPABASE_URL.length);
  const method = (options.method || 'GET').toUpperCase();
  const upload = options.body instanceof Blob || options.body instanceof FormData || options.body instanceof ArrayBuffer;
  if (upload) return watchedFetch(url, options, { first: NET.upload, idle: NET.upload });
  const download = method === 'GET' && path.startsWith('/storage/v1/object/');
  // Создание сотрудника, регистрация и приглашение не повторяются: действие могло уже выполниться.
  const once = /^\/(functions\/v1\/|auth\/v1\/(signup|verify|user))/.test(path) && method !== 'GET';
  const progress = download ? onDownloadProgress : null;
  const attempt = relay => {
    const target = relay ? RELAY_URL.replace(/\/$/, '') + path : url;
    const fast = relay || RELAY_URL;
    const limits = once ? { first: NET.single, idle: NET.idle } : { first: fast ? NET.relayFirstByte : NET.firstByte, idle: fast ? NET.relayIdle : NET.idle };
    return relay && download ? relayDownload(target, options, limits, progress) : watchedFetch(target, options, limits, progress);
  };
  if (once) return attempt(useRelay);
  const first = useRelay;
  try { return await attempt(first); }
  catch (error) {
    if (options.signal?.aborted || navigator.onLine === false) throw error;
    const second = RELAY_URL ? !first : false;
    const response = await attempt(second);
    if (RELAY_URL) setRoute(second);
    return response;
  }
}
