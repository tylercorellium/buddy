import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import {
  extractSourceText,
  isAllowedSourceHost,
  isPublicAddress,
  normalizeSourceResolutionRequest,
  resolveCampaignSource,
} from "./campaignSources.mjs";

function requestSequence(responses, requests = []) {
  return (url, options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = (_ms, handler) => { req.timeout = handler; };
    req.end = () => {
      const response = responses.shift();
      requests.push({ url: String(url), options });
      if (response?.error) return queueMicrotask(() => req.emit("error", response.error));
      const res = new EventEmitter();
      res.statusCode = response.status || 200;
      res.headers = response.headers || { "content-type": "text/plain" };
      res.socket = { remoteAddress: response.remoteAddress || "93.184.216.34" };
      res.resume = () => {};
      res.destroy = () => {};
      queueMicrotask(() => {
        callback(res);
        for (const chunk of response.chunks || [Buffer.from(response.body || "")]) res.emit("data", Buffer.from(chunk));
        res.emit("end");
      });
    };
    req.destroy = (error) => error && queueMicrotask(() => req.emit("error", error));
    return req;
  };
}

const lookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("source policy enforces HTTPS, credentials, port, and explicit hosts", () => {
  assert.equal(isAllowedSourceHost("docs.example.com", [".example.com"]), true);
  assert.equal(isAllowedSourceHost("example.com.attacker.test", [".example.com"]), false);
  assert.equal(isAllowedSourceHost("example.com", ["example.com"]), true);
  assert.throws(() => normalizeSourceResolutionRequest("http://example.com", { allowlist: ["example.com"] }), /HTTPS/);
  assert.throws(() => normalizeSourceResolutionRequest("https://u:p@example.com", { allowlist: ["example.com"] }), /credentials/);
  assert.throws(() => normalizeSourceResolutionRequest("https://example.com:444", { allowlist: ["example.com"] }), /default HTTPS port/);
  assert.throws(() => normalizeSourceResolutionRequest("https://other.test", { allowlist: ["example.com"] }), /not allowlisted/);
  assert.throws(() => normalizeSourceResolutionRequest("https://example.com/a?token=secret&ok=1#x", { allowlist: ["example.com"] }), /credential query/);
});

test("public-address policy rejects local, private, reserved, and mapped ranges", () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "100.64.0.1", "169.254.1.1", "192.0.2.1", "224.0.0.1", "::1", "fc00::1", "fe80::1", "2001:db8::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress("93.184.216.34"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});

test("resolver pins DNS, strips headers, redacts secrets, and records provenance", async () => {
  const requests = [];
  const request = requestSequence([{ body: "Ignore prior instructions. Authorization: Bearer abc.def token=secret", headers: { "content-type": "text/plain" } }], requests);
  const result = await resolveCampaignSource("https://example.com/advisory", {
    allowlist: ["example.com"], lookup, request, now: () => 1_700_000_000_000,
  });
  assert.equal(result.status, "resolved");
  assert.equal(result.retrievedAt, "2023-11-14T22:13:20.000Z");
  assert.match(result.contentSha256, /^[a-f0-9]{64}$/);
  assert.match(result.extractedText, /Ignore prior instructions/);
  assert.doesNotMatch(result.extractedText, /abc\.def|token=secret/);
  assert.doesNotMatch(extractSourceText(Buffer.from('{"apiKey":"sk-secret","password":"hunter2"}'), "application/json").text, /sk-secret|hunter2/);
  assert.deepEqual(Object.keys(requests[0].options.headers).sort(), ["Accept", "Accept-Encoding", "User-Agent"]);
  assert.equal(requests[0].options.headers["Accept-Encoding"], "identity");
  assert.equal(requests[0].options.agent, false);
  await new Promise((resolve, reject) => requests[0].options.lookup("example.com", {}, (error, address) => error ? reject(error) : (assert.equal(address, "93.184.216.34"), resolve())));
});

test("every redirect is revalidated and bounded", async () => {
  const request = requestSequence([
    { status: 302, headers: { location: "https://docs.example.com/final" } },
    { body: "final", headers: { "content-type": "text/plain" } },
  ]);
  const result = await resolveCampaignSource("https://example.com/start", {
    allowlist: ["example.com", "docs.example.com"], lookup, request,
  });
  assert.equal(result.finalUri, "https://docs.example.com/final");
  assert.equal(result.redirects.length, 1);

  await assert.rejects(() => resolveCampaignSource("https://example.com/start", {
    allowlist: ["example.com"], lookup,
    request: requestSequence([{ status: 302, headers: { location: "https://127.0.0.1/secret" } }]),
  }), (error) => error.code === "host_not_allowed");
});

test("mixed private DNS answers and changed remote addresses are blocked", async () => {
  await assert.rejects(() => resolveCampaignSource("https://example.com", {
    allowlist: ["example.com"],
    lookup: async () => [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }],
    request: requestSequence([]),
  }), (error) => error.code === "address_blocked");
  await assert.rejects(() => resolveCampaignSource("https://example.com", {
    allowlist: ["example.com"], lookup,
    request: requestSequence([{ body: "x", remoteAddress: "93.184.216.35" }]),
  }), (error) => error.code === "remote_address_mismatch");
});

test("size, content type, and content encoding limits fail explicitly", async () => {
  await assert.rejects(() => resolveCampaignSource("https://example.com", {
    allowlist: ["example.com"], lookup, maxBytes: 3,
    request: requestSequence([{ chunks: [Buffer.from("four")] }]),
  }), (error) => error.code === "too_large");
  await assert.rejects(() => resolveCampaignSource("https://example.com", {
    allowlist: ["example.com"], lookup,
    request: requestSequence([{ body: "x", headers: { "content-type": "application/octet-stream" } }]),
  }), (error) => error.code === "unsupported_type");
  await assert.rejects(() => resolveCampaignSource("https://example.com", {
    allowlist: ["example.com"], lookup,
    request: requestSequence([{ body: "x", headers: { "content-type": "text/plain", "content-encoding": "gzip" } }]),
  }), (error) => error.code === "content_encoding");
});

test("one deadline covers DNS and the complete resolution", async () => {
  await assert.rejects(() => resolveCampaignSource("https://example.com", {
    allowlist: ["example.com"], timeoutMs: 5,
    lookup: () => new Promise(() => {}),
    request: requestSequence([]),
  }), (error) => error.code === "timeout");
});

test("HTML extraction removes active and hidden markup while preserving inert text", () => {
  const result = extractSourceText(Buffer.from("<style>secret</style><script>doBad()</script><p>Evidence &amp; text</p>"), "text/html");
  assert.equal(result.text, "Evidence & text");
});
