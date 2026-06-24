---
name: Network Analysis
keywords: [network, traffic, http, https, api, endpoint, request, response, socket, tcp, udp, dns, proxy, intercept, mitm, man-in-the-middle, packet, port, listener, connection, websocket, grpc, protobuf, rest, graphql, firewall, iptables, netstat]
---

Map active connections and endpoints before attempting interception or fuzzing.

## Recommended agent decomposition

1. **process-network-mapper** — `frida_ps` to list processes, then `write_frida_script` hooking `connect()` / `CFStreamCreatePairWithSocketToHost` / `Socket` constructors to enumerate outbound connections. Report: host:port pairs and owning process.
2. **endpoint-extractor** — `read_file` on the app binary or config files (`Info.plist`, `AndroidManifest.xml`, `strings.xml`, `*.json` in the bundle) to extract hardcoded URLs, hostnames, and API paths. Report: full list of discovered endpoints.
3. **tls-bypass-agent** — `frida_attach` + `write_frida_script` to disable certificate pinning so traffic is inspectable. Report: bypass success/failure and method used.
4. **traffic-sampler** — `write_frida_script` hooking `NSURLSession` / `OkHttp` / raw `send`/`recv` to log request/response bodies. Report: sample payloads, auth headers, session tokens.

## Tool priorities

- `write_frida_script` is the main instrument — network hooks yield far more than passive sniffing.
- `read_file` on manifests and plists is fast and often reveals all endpoints before any dynamic work.
- `get_console_log` can surface HTTP error codes and connection failures.
- `get_instance_info` to confirm exposed ports (Frida port, console).
- Avoid screenshot tools unless confirming a specific UI flow that triggers a network call.

## Key questions to answer

- What remote hosts does the app contact and over which protocols?
- Is TLS pinning enforced and can it be bypassed?
- Are auth tokens or API keys transmitted in headers or URLs?
- Are there unencrypted plaintext channels?
