// Small fetch helpers shared by every upstream source.

const USER_AGENT = 'winnipeg-pulse/1.0 (live city map; open data client)';

export class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function fetchUpstream(url, { timeoutMs = 15_000, headers = {}, as = 'json', maxBytes = Infinity } = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: as === 'json' ? 'application/json' : '*/*', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
  } catch (err) {
    const host = safeHost(url);
    throw new UpstreamError(`${host} unreachable (${err?.name === 'TimeoutError' ? 'timeout' : err?.cause?.code || err?.message})`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new UpstreamError(`${safeHost(url)} responded ${res.status}${body ? `: ${body.slice(0, 120)}` : ''}`, res.status);
  }
  // Refuse an oversized body before downloading it, when the upstream says how big it is.
  if (Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError(`${safeHost(url)} sent more than ${maxBytes} bytes`);
  }
  if (as === 'json') return res.json();
  if (as === 'buffer') {
    return { body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || 'application/octet-stream' };
  }
  return res.text();
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'upstream';
  }
}

/** Build a Socrata (data.winnipeg.ca) query URL from SoQL parts. */
export function socrata(datasetId, params) {
  const url = new URL(`https://data.winnipeg.ca/resource/${datasetId}.json`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`$${k}`, v);
  return url.toString();
}
