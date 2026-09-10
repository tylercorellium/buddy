# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities privately rather than opening a public issue.

- Use [GitHub private vulnerability reporting](https://github.com/corellium/corellium-mcp/security/advisories/new) (Security → Report a vulnerability), or
- Email **security@corellium.com** with details and reproduction steps.

Please include the affected version, a description of the issue, and any proof-of-concept
you can share. We aim to acknowledge reports within a few business days.

## Scope

This server brokers access to the Corellium API on behalf of an authenticated user.
When assessing risk, note in particular:

- **HTTP transport is multi-user.** Each request authenticates with its own Corellium
  Bearer token. Tools that touch the server's local filesystem (`download-pcap`,
  `upload-file`, `create-image`) are disabled over HTTP for this reason.
- **Bind address.** The server binds `127.0.0.1` by default; widening with
  `MCP_BIND_HOST` should always be paired with a reverse proxy and `MCP_ALLOWED_ORIGINS`.
- **TLS.** `MCP_TLS_REJECT_UNAUTHORIZED=0` disables certificate verification for
  Corellium/coordinator calls and is intended only for self-signed development
  coordinators — never production.

## Handling of Secrets

Never commit API keys. Provide `CORELLIUM_API_KEY` via the environment
or a secrets manager.
