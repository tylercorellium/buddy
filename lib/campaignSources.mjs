import crypto from "node:crypto";
import dns from "node:dns";
import https from "node:https";
import net from "node:net";

const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 3;
const ALLOWED_CONTENT_TYPES = new Set(["text/plain", "text/html", "application/json"]);
const REDACTED = "[redacted]";
const SENSITIVE_QUERY_KEY = /(?:^|[_-])(api[_-]?key|auth|authorization|bearer|cookie|credential|password|private[_-]?key|secret|signature|token)(?:$|[_-])/i;
const blockedAddresses = new net.BlockList();

for (const [address, prefix, type] of [
  ["0.0.0.0", 8, "ipv4"], ["10.0.0.0", 8, "ipv4"], ["100.64.0.0", 10, "ipv4"],
  ["127.0.0.0", 8, "ipv4"], ["169.254.0.0", 16, "ipv4"], ["172.16.0.0", 12, "ipv4"],
  ["192.0.0.0", 24, "ipv4"], ["192.0.2.0", 24, "ipv4"], ["192.88.99.0", 24, "ipv4"],
  ["192.168.0.0", 16, "ipv4"], ["198.18.0.0", 15, "ipv4"], ["198.51.100.0", 24, "ipv4"],
  ["203.0.113.0", 24, "ipv4"], ["224.0.0.0", 4, "ipv4"], ["240.0.0.0", 4, "ipv4"],
  ["::", 128, "ipv6"], ["::1", 128, "ipv6"], ["100::", 64, "ipv6"], ["2001:db8::", 32, "ipv6"],
  ["2001:10::", 28, "ipv6"], ["2001:20::", 28, "ipv6"], ["2001::", 23, "ipv6"],
  ["fc00::", 7, "ipv6"], ["fe80::", 10, "ipv6"], ["ff00::", 8, "ipv6"],
]) blockedAddresses.addSubnet(address, prefix, type);

export class CampaignSourceError extends Error {
  constructor(code, message, extractionStatus = code) {
    super(message);
    this.name = "CampaignSourceError";
    this.code = code;
    this.extractionStatus = extractionStatus;
  }
}

function sourceError(code, message, extractionStatus = code) {
  return new CampaignSourceError(code, message, extractionStatus);
}

function allowedHosts(value) {
  const values = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(values.map((item) => String(item).trim().toLowerCase().replace(/\.$/, "")).filter(Boolean))];
}

export function sourceAllowlist(value = process.env.BUDDY_CAMPAIGN_SOURCE_ALLOWLIST || "") {
  return allowedHosts(value);
}

export function isAllowedSourceHost(hostname, allowlist) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host || net.isIP(host)) return false;
  return allowedHosts(allowlist).some((entry) => {
    if (entry.startsWith(".")) {
      const suffix = entry.slice(1);
      return host === suffix || host.endsWith(entry);
    }
    return host === entry;
  });
}

function mappedIpv4(address) {
  const match = String(address).toLowerCase().match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (match) return match[1];
  const hex = String(address).toLowerCase().match(/^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/);
  if (!hex) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function isPublicAddress(address) {
  const mapped = mappedIpv4(address);
  if (mapped) return isPublicAddress(mapped);
  const family = net.isIP(address);
  if (!family) return false;
  return !blockedAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

export function safeSourceUri(value) {
  let url;
  try { url = new URL(String(value || "")); }
  catch { return "[invalid source URI]"; }
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const [key] of url.searchParams) {
    if (SENSITIVE_QUERY_KEY.test(key)) url.searchParams.set(key, REDACTED);
  }
  return url.href.slice(0, 2_000);
}

export function normalizeSourceResolutionRequest(value, { allowlist = sourceAllowlist() } = {}) {
  let url;
  try { url = new URL(String(value || "")); }
  catch { throw sourceError("invalid_uri", "Source URI is invalid", "blocked"); }
  if (url.protocol !== "https:") throw sourceError("https_required", "Source URI must use HTTPS", "blocked");
  if (url.username || url.password) throw sourceError("url_credentials", "Source URI cannot contain credentials", "blocked");
  for (const [key] of url.searchParams) {
    if (SENSITIVE_QUERY_KEY.test(key)) throw sourceError("url_credentials", "Source URI cannot contain credential query parameters", "blocked");
  }
  if (url.port && url.port !== "443") throw sourceError("port_blocked", "Source URI must use the default HTTPS port", "blocked");
  if (!isAllowedSourceHost(url.hostname, allowlist)) throw sourceError("host_not_allowed", "Source host is not allowlisted", "blocked");
  url.hash = "";
  return { requestUrl: url, persistedUri: safeSourceUri(url) };
}

export function redactSourceText(value) {
  let text = String(value || "");
  const counts = {};
  const replace = (category, pattern, replacement) => {
    text = text.replace(pattern, (...args) => {
      counts[category] = (counts[category] || 0) + 1;
      return typeof replacement === "function" ? replacement(...args) : replacement;
    });
  };
  replace("bearer_tokens", /\bbearer\s+[a-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  replace("credential_assignments", /(["']?)(api[_-]?key|authorization|cookie|credential|password|private[_-]?key|secret|token)\1\s*[:=]\s*(["']?)[^\s,;}"']+\3/gi, (_all, _keyQuote, key) => `${key}=[redacted]`);
  return { text, redactions: counts };
}

export function extractSourceText(buffer, contentType) {
  const type = String(contentType || "").split(";", 1)[0].trim().toLowerCase();
  if (!ALLOWED_CONTENT_TYPES.has(type)) throw sourceError("unsupported_type", `Source content type ${type || "missing"} is not supported`, "unsupported_type");
  let text = Buffer.isBuffer(buffer) ? buffer.toString("utf8") : String(buffer || "");
  if (type === "text/html") {
    text = text
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  }
  text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  return redactSourceText(text);
}

function deadlineError() {
  return sourceError("timeout", "Source resolution deadline exceeded", "timeout");
}

function withDeadline(promise, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || deadlineError());
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || deadlineError());
    signal?.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
  });
}

async function resolveAddresses(hostname, lookup, signal) {
  const rows = await withDeadline(lookup(hostname, { all: true, verbatim: true }), signal);
  const addresses = (Array.isArray(rows) ? rows : [rows]).map((row) => ({
    address: typeof row === "string" ? row : row?.address,
    family: Number(typeof row === "object" ? row?.family : net.isIP(row)),
  })).filter((row) => row.address && [4, 6].includes(row.family));
  if (!addresses.length) throw sourceError("dns_empty", "Source host did not resolve", "blocked");
  if (addresses.some((row) => !isPublicAddress(row.address))) {
    throw sourceError("address_blocked", "Source host resolved to a non-public address", "blocked");
  }
  return addresses;
}

function requestOnce(url, addresses, { request, signal, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const selected = addresses[0];
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const req = request(url, {
      method: "GET",
      headers: {
        Accept: "text/plain, text/html;q=0.9, application/json;q=0.8",
        "Accept-Encoding": "identity",
        "User-Agent": "corellium-buddy-source-resolver/1",
      },
      agent: false,
      lookup(_hostname, _options, callback) { callback(null, selected.address, selected.family); },
      signal,
    }, (res) => {
      const remoteAddress = res.socket?.remoteAddress;
      if (remoteAddress && !addresses.some((item) => item.address === remoteAddress)) {
        const error = sourceError("remote_address_mismatch", "Connected source address was not DNS validated", "blocked");
        res.destroy?.();
        req.destroy();
        return finish(reject, error);
      }
      const encoding = String(res.headers?.["content-encoding"] || "identity").toLowerCase();
      if (encoding !== "identity") {
        const error = sourceError("content_encoding", "Compressed source responses are not accepted", "blocked");
        res.destroy?.();
        req.destroy();
        return finish(reject, error);
      }
      const declared = Number(res.headers?.["content-length"] || 0);
      if (Number.isFinite(declared) && declared > maxBytes) {
        const error = sourceError("too_large", "Source response exceeds the byte limit", "too_large");
        res.destroy?.();
        req.destroy();
        return finish(reject, error);
      }
      const status = Number(res.statusCode || 0);
      if (status < 200 || status >= 400) {
        res.destroy?.();
        req.destroy();
        return finish(reject, sourceError("http_status", `Source returned HTTP ${status || "error"}`, "failed"));
      }
      if (status >= 300) {
        res.destroy?.();
        req.destroy();
        return finish(resolve, { status, location: res.headers?.location || "", headers: res.headers || {}, body: Buffer.alloc(0) });
      }
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          const error = sourceError("too_large", "Source response exceeds the byte limit", "too_large");
          finish(reject, error);
          res.destroy?.();
          req.destroy(error);
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => finish(resolve, { status, headers: res.headers || {}, body: Buffer.concat(chunks, size) }));
      res.on("error", (error) => finish(reject, error));
    });
    req.setTimeout?.(timeoutMs, () => req.destroy(sourceError("timeout", "Source request timed out", "timeout")));
    req.on("error", (error) => finish(reject, error));
    req.end();
  });
}

export async function resolveCampaignSource(uri, {
  allowlist = sourceAllowlist(),
  lookup = dns.promises.lookup,
  request = https.request,
  now = Date.now,
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
} = {}) {
  const original = normalizeSourceResolutionRequest(uri, { allowlist });
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(deadlineError()), timeoutMs);
  const abort = () => deadline.abort(signal.reason || sourceError("aborted", "Source resolution was aborted", "failed"));
  signal?.addEventListener("abort", abort, { once: true });
  let current = original.requestUrl;
  const redirects = [];
  try {
  for (let redirectCount = 0; ; redirectCount++) {
    if (deadline.signal.aborted) throw deadline.signal.reason || deadlineError();
    const normalized = normalizeSourceResolutionRequest(current, { allowlist });
    let addresses;
    try { addresses = await resolveAddresses(normalized.requestUrl.hostname, lookup, deadline.signal); }
    catch (error) {
      if (error instanceof CampaignSourceError) throw error;
      throw sourceError("dns_failed", "Source hostname resolution failed", "failed");
    }
    let response;
    try { response = await requestOnce(normalized.requestUrl, addresses, { request, signal: deadline.signal, timeoutMs, maxBytes }); }
    catch (error) {
      if (error instanceof CampaignSourceError) throw error;
      if (error?.name === "AbortError") throw sourceError("aborted", "Source resolution was aborted", "failed");
      throw sourceError("request_failed", "Source request failed", "failed");
    }
    if (response.status >= 300 && response.status < 400) {
      if (!response.location) throw sourceError("redirect_missing", "Source redirect has no location", "failed");
      if (redirectCount >= maxRedirects) throw sourceError("redirect_limit", "Source redirect limit exceeded", "blocked");
      const next = new URL(response.location, normalized.requestUrl);
      const validated = normalizeSourceResolutionRequest(next, { allowlist });
      redirects.push({ from: safeSourceUri(normalized.requestUrl), to: validated.persistedUri, status: response.status });
      current = validated.requestUrl;
      continue;
    }
    const contentType = String(response.headers?.["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
    const extracted = extractSourceText(response.body, contentType);
    return {
      status: "resolved",
      originalUri: original.persistedUri,
      finalUri: safeSourceUri(normalized.requestUrl),
      retrievedAt: new Date(now()).toISOString(),
      contentSha256: crypto.createHash("sha256").update(response.body).digest("hex"),
      contentType,
      byteLength: response.body.length,
      extractionStatus: "extracted",
      extractedText: extracted.text,
      redirects,
      redactions: extracted.redactions,
    };
  }
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

export function publicExternalSource(record) {
  if (!record) return null;
  return {
    id: record.id,
    campaignId: record.campaign_id ?? record.campaignId,
    originalUri: record.original_uri ?? record.originalUri,
    finalUri: record.final_uri ?? record.finalUri ?? null,
    status: record.status,
    retrievedAt: record.retrieved_at ?? record.retrievedAt ?? null,
    contentSha256: record.content_sha256 ?? record.contentSha256 ?? null,
    contentType: record.content_type ?? record.contentType ?? null,
    byteLength: record.byte_length ?? record.byteLength ?? null,
    extractionStatus: record.extraction_status ?? record.extractionStatus,
    extractedText: record.extracted_text ?? record.extractedText ?? "",
    redirects: typeof record.redirects_json === "string" ? JSON.parse(record.redirects_json) : record.redirects || [],
    redactions: typeof record.redactions_json === "string" ? JSON.parse(record.redactions_json) : record.redactions || {},
    errorCode: record.error_code ?? record.errorCode ?? null,
    error: record.error || null,
    createdAt: record.created_at ?? record.createdAt,
    completedAt: record.completed_at ?? record.completedAt ?? null,
  };
}
