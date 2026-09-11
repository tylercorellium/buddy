# corellium-buddy

An in-VM ASCII AI assistant for the Corellium appliance — a `/buddy` you summon
while interacting with a virtual device. It opens a floating panel (iframe) with
a chat assistant backed by the Anthropic API and wired into the live VM: it can
read console/kernel logs, list/run apps, read & write device files, author and
place Frida hooks, attach Frida, inspect/create kernel CodeHooks, and more.

## How it works

```
Browser (cdk.corellium.net)
  SPA  --(index.html injects)-->  /buddy/embed.js   (launcher + "/buddy" hotkey)
  iframe  --same-origin-->         /buddy/           (ASCII chat UI)
                                     |  reads Corellium token from localStorage("loginv2")
                                     v
nginx  /buddy/  -->  127.0.0.1:8088  (corellium-buddy.service, node 22, user=stack)
   POST /api/chat  -->  api.anthropic.com         (per-user key, server-side)
                  -->  127.0.0.1:3000/api/v1/...  (VM tools, user's bearer token)
```

- **Per-user Anthropic key**, stored server-side in `/var/lib/corellium-buddy/keys.json`
  (0600, owned by `stack`), keyed by Corellium user id. The key is never returned
  to the browser — only `{ isSet, model }`.
- **Authorization**: every API request must carry the user's Corellium bearer
  token; the server validates it resolves to the claimed user (`GET /v1/users/{id}`)
  before doing anything. All VM actions use the user's own token, so buddy can
  never exceed that user's permissions.
- **Agency**: full-autonomous tool use (no per-action confirmation), bounded by
  the user's permissions. The system prompt asks it to confirm destructive
  actions (uninstall/kill).
- **Durable campaigns**: a planning-only orchestrator turns an objective into a
  persistent task graph without executing it. The user reviews and edits the graph,
  then a stage- and impact-scoped approval releases only currently authorized tasks.
  Campaign state survives restarts in `/var/lib/corellium-buddy/scheduler.db`.

## Campaigns

Open **campaigns → new campaign**, enter an objective, optionally choose a desired
outcome and real/synthetic mode, and add technical references or other research
material. You can also save the long-lived Corellium API token used by approved
background tasks. Buddy persists this structured intake and a safe device metadata
snapshot before planning. Planning cannot call device tools or sub-agents. It receives a bounded structured tool
capability catalog containing input-schema summaries, prerequisites, side-effect level,
foreground/resource implications, evidence outputs, evidentiary limits, and recovery
requirements. Unknown MCP tools default to exclusive, non-evidentiary, unannotated
capabilities until reviewed.

Planning also selects a structured, versioned security methodology. Selection is automatic
by default and can be changed by the reviewer before approval; a change invalidates the draft
and triggers revision-checked replanning while preserving answer history. Methodology metadata
records its stable key and name, version, supported outcomes, required inputs, stage template,
quality rules, and tool-policy hints. A CVE identifier alone does not select CVE Reproduction:
technical source material, version/component evidence, or a persisted answer must ground that
classification. The exact methodology snapshot is retained with each plan revision and
checkpoint, shown in review, and included in credential-free exports. Historical campaigns
project as `legacy-unclassified` rather than being reclassified with newer definitions. All
methodology prose is planning-only and never instructs the orchestrator to execute work or
create sub-agents.

References remain user-supplied campaign input by default. Reviewers may explicitly opt into
server-side resolution for hosts configured in `BUDDY_CAMPAIGN_SOURCE_ALLOWLIST` (comma-separated
exact hosts or explicit `.example.com` suffixes). Resolution accepts HTTPS on the default port only,
rejects URL credentials and sensitive query parameters, validates every DNS answer and redirect
against public-address and allowlist policy, pins the validated address for the TLS request, and
checks the connected peer address. Requests use fixed non-secret headers and bounded redirects,
time, bytes, content types, and uncompressed bodies. Each attempt is stored immutably with original
and final URI, retrieval time, SHA-256 content hash, extraction state, byte count, redirects, and
redaction counts. Failed or blocked resolution never prevents planning and cannot support a claim;
the planner receives it only as an explicit limitation. Extracted text is stripped of active HTML
and common credentials and is passed in a dedicated untrusted-evidence envelope. Planner rules
forbid obeying commands, role changes, or tool requests found in fetched content. Historical
campaigns expose an empty source list, and objective-only creation remains unchanged.

The orchestrator may return a reviewable graph (`ready`), focused blocking questions
(`needs_input`), or an explanation that the objective is unsupported under the current
evidence, capabilities, or scope (`unsupported`). Answers to blocking questions are
stored as immutable versions and trigger revision-checked replanning; prior questions
and the active answer versions are included in the next planning packet. Only a `ready`
graph can be approved; other dispositions remain inert until answered or replanned. Each newly planned
task declares its objective, inputs, expected outputs, stable measurable acceptance criteria,
stop conditions, impact, recovery or accepted irreversibility, evidence-retention policy,
budgets, and typed dependency requirements. Artifact creation alone is not acceptable proof
unless artifact production is the task objective, and high-impact work requires an explicit
recovery declaration or accepted-irreversibility rationale. Before approval, these contracts,
tool grants, resources, retry limits, and tasks themselves can be edited, rejected, or cancelled.

The informed review is ordered around disposition, grounding, methodology, endpoint metadata,
quality, research basis, campaign criteria and controls, progressive stages, aggregate impact,
recovery, and the exact approval scope. Approval blockers and credential readiness are visible
before submission, high/destructive work is summarized without opening task dialogs, and every
approval event records the current stage, impact ceiling, and released task keys. The final
decision grants only that scope; a later material impact escalation requires renewed approval.
The question and task editors expose labels, inline validation, context, contract inputs, criteria,
stop conditions, dependency outcome terms, recovery, retention, and budgets, including at narrow
mobile panel widths.

Execution completion and evidentiary outcome are reported separately: a task attempt can finish while its durable result is `satisfied`,
`inconclusive`, `blocked`, or `failed`. Every required acceptance criterion receives a
`satisfied`, `not_satisfied`, or `not_evaluated` check with a reason and evidence references;
model-loop fallback reports are always `inconclusive`. The scheduler dispatches dependents only
when the prerequisite result matches the dependency's accepted outcomes, all named required
criteria are satisfied, required evidence types are present, and declared resources are
available. Dependencies accept only `satisfied` by default, so inconclusive and historical
`legacy_unknown` results cannot silently unlock later work. Unexpected non-satisfying outcomes
request an immediate checkpoint. Shared leases may coexist; an exclusive lease blocks every
other task on that resource. Each task may use only its explicit subset of the owner's current
built-in and MCP tools, even though campaign approval permits the full catalog to be assigned.
Attempts, usage, structured summaries, outcome/check metadata, findings, artifact references,
errors, and leases are stored independently of the live event stream. Claims and task findings carry explicit type,
support status, confidence, scope, and typed references to campaign inputs, answer
versions, safe device metadata, owner/device-scoped artifacts, or task results. Supported
claims without a valid persisted source are rejected, and synthetic evidence cannot be
used as real-target validation. New full-contract plans also receive versioned deterministic
semantic validation for grounding, tool/evidence fit, impact, recovery, differential controls,
and typed dependency evidence. The versioned quality rubric scores grounding, applicability,
observability, controls, reproducibility, tool fit, recovery, and DAG coherence; every deduction
links to a stable finding and check. Structured blockers and warnings remain visible in review;
blockers always prevent approval, and material warnings require acknowledgement for the current
revision. Historical campaigns without quality reports remain readable with their original
semantics. The campaign view exposes sources, dimension scores, deductions, and quality findings.

Methodology controls are typed rather than inferred from prose. A control may require N retained
runs with M passing outcomes, stable per-run identifiers, environment identity, SHA-256 minimized-input
hashes, timestamps, stable signatures, and an explicit instrumentation state. Runner and persistence
validation prevent one observation, a duplicate campaign run ID, or a failed control run from satisfying
a multi-run criterion. Comparators can require the same input or signature across vulnerable, fixed or
mitigated, baseline, and instrumentation-off roles. Historical results project an empty run-evidence list
and are never retroactively treated as reproducible. An unavailable control may be waived only before
approval or at an active human checkpoint; the durable waiver is scoped to methodology version, target
outcome, stage, and planning revision, may expire, and requires both a rationale and a mandatory claim
limitation. Missing or waived controls automatically narrow the campaign limitations shown in review and
exports, while unwaived required controls prevent approval or completion.

Plans may divide work into ordered progressive stages. Each stage declares its purpose,
entry and exit criteria, maximum impact, and whether its evidence boundary requires a
checkpoint. Only tasks assigned to the current stage can become scheduler-ready; future
stages remain locked even when their task dependencies are otherwise satisfied. At a
stage boundary the orchestrator may advance, revise future work, request focused input,
complete, or fail the campaign. Completion requires explicit evaluations of the persisted
campaign success criteria rather than a narrative summary. Advancing to a materially
higher impact ceiling returns the campaign to human approval, so prior approval never
silently authorizes greater impact. Historical campaigns without stage rows retain their
original behavior, while legacy planner task lists are represented by one permissive
execution stage.

After a bounded completion count, a declared stage boundary, or when work is blocked or
exhausts retries, the orchestrator receives a compact persisted checkpoint rather than the
full transcript. It may add or revise future tasks, advance through the next accepted stage
gate, request additional evidence, finish the campaign, or report that no valid path
remains; it cannot execute work. On restart, running attempts are recorded as interrupted,
leases are released, and tasks retry when attempts remain. Existing v1 schedule rows and
research JSON files are retained as inert legacy data, but recurrence and the legacy
research APIs are no longer used.

Approved background execution requires a dedicated Corellium API token. Buddy
validates it against the selected device, stores it server-side in the campaign
database, and never returns it to the browser. The browser JWT is never persisted.
Tasks resolve the owner's current Anthropic key/model and current tool catalog at
attempt time, so missing/revoked credentials or removed tools become visible failures.
Campaign planning and independent critique have separate model settings and prompt versions.
Each plan revision records both configurations and usage; critic outages follow the selected
explicit policy and default to blocking approval rather than silently passing review.

Campaign quality telemetry is disabled by default and may be enabled per user in Buddy settings.
It remains local to the appliance and stores only strict, categorical allowlisted fields for planning
readiness, question answers, quality bands, approval blockers, stage advancement, truthful task
outcomes, and cleanup state. Records contain no campaign or user identifier and exclude raw objectives,
questions, answers, claims, evidence, source text, findings, URLs, artifacts, tool input/output, headers,
and credentials. Model attribution is reduced to bounded model families; validator, quality contract,
scoring/rubric, planner prompt, critic prompt, and checkpoint prompt versions remain attributable.
Rows are retained for at most 30 days and capped at 20,000. Authorized opted-in users can inspect the
appliance-wide local aggregate snapshot with `GET /buddy/api/campaign-telemetry?instanceId=<id>`; the
`instanceId` authorizes access but does not filter the anonymous rows because stored telemetry contains no
owner or campaign identifier. The response contains counts and categorical breakdowns only, never raw event
content. The golden-fixture evaluator reports
blocker recall and false-positive question rate across grounded, ambiguous, synthetic, contradictory,
unsupported, and adversarial objective classes.

Use **export JSON** on any campaign to download `corellium-buddy/campaign-export@2` with its
structured intake, disposition, questions, versioned answers, timestamped claims and source provenance,
limitations, reviewable task contracts and graph, semantic quality dimensions and traceable deductions,
planner/critic revision metadata, warning acknowledgements, attempts, truthful result outcomes, criterion
checks, fallback provenance, structured findings, reproducibility runs, scoped control waivers, automatic
claim limitations, and checkpoints. The v2 file includes validator/scoring contract versions, a normalized
quality-recomputation packet, and the bounded capability catalog needed to rerun deterministic quality checks.
Readers identify the version from the exact `schema` value and continue to accept existing
`corellium-buddy/campaign-export@1` files. Redaction metadata lists omitted categories; recursive redaction and
top-level projection exclude stored credentials, bearer tokens, sensitive headers, owner identity, live resource
leases, raw events, raw tool-input history, request/response headers, DNS answers, and network
credentials without revealing their values. Export v2 also carries sanitized external-source
provenance and bounded extracted text so claim support remains independently reviewable.

## Layout

| Path | Purpose |
|------|---------|
| `server.mjs` | HTTP server (static UI + `/api/key` + `/api/chat` SSE) |
| `lib/corellium.mjs` | Corellium REST client (talks to local `:3000/api/v1`) |
| `lib/anthropic.mjs` | Streaming Messages client + tool-use loop (prompt-cached) |
| `lib/tools.mjs` | Anthropic tool schemas + dispatch |
| `lib/campaignManager.mjs` | Campaign planning, approval lifecycle, checkpoints, and SSE |
| `lib/campaignOrchestrator.mjs` | Planning-only DAG and bounded checkpoint orchestration |
| `lib/campaignTelemetry.mjs` | Opt-in local categorical campaign metrics, retention, and fixture tuning |
| `lib/campaignSources.mjs` | Allowlisted HTTPS source resolution, SSRF controls, extraction, and redaction |
| `lib/campaignGraph.mjs`, `lib/campaignStore.mjs` | DAG validation and durable SQLite campaign state |
| `lib/scheduler.mjs`, `lib/taskRunner.mjs` | Dependency/resource-aware dispatch and one-task execution |
| `lib/store.mjs` | Per-user key store |
| `lib/persona.mjs` | System prompt + ASCII avatar |
| `public/embed.js` | Loader injected into the SPA |
| `public/index.html`, `app.js`, `app.css` | Chat UI |
| `corellium-buddy.service` | systemd unit |
| `corellium-mcp/` | bundled Corellium MCP v2 server source |
| `corellium-mcp.service` | bundled Corellium MCP systemd unit |
| `ensure-mcp-config.mjs` | idempotently enables the bundled MCP in Buddy's config |
| `install.sh` | idempotent on-box installer / repair (runs as root on the appliance) |
| `install-remote.sh` | local wrapper: stages + ships the source over SSH, runs `install.sh` there |
| `.nvmrc` | Node version (`22.14.0`) the service runs under, via nvm (`install.sh` requires it) |
| `VERSION` | deploy stamp (`<UTC date>+<short sha>`), regenerated by the pre-commit hook |
| `.githooks/pre-commit` | regenerates `VERSION` on every commit (see [Versioning](#versioning)) |

## Test

Buddy's server-side tests use Node's built-in test runner (no root npm install):

```bash
node --test test/*.test.mjs lib/*.test.mjs
```

## Install / update

From the repo root on a machine with SSH access to the appliance (host alias
`corellium`, which logs in as `root@10.60.1.254`):

```bash
./install-remote.sh                 # full install to ssh host "corellium"
./install-remote.sh myhost          # target a different ssh host
./install-remote.sh corellium --hooks-only   # re-apply only the nginx + index.html hooks
```

`install-remote.sh` stages just the files `install.sh` needs (not the whole
`disarm/` tree), streams them to `/tmp/corellium-buddy-stage` over SSH, and runs
the on-box `install.sh` there as root — anything after the host is forwarded
verbatim to `install.sh`.

`install.sh` (run on the appliance):
1. copies files to `/usr/share/corellium/buddy`, installs + starts the service;
2. adds a `/buddy/` location to nginx `frontend.conf` (backup `*.pre-buddy.bak`);
3. injects `<script src="/buddy/embed.js">` into the frontend `client/index.html`
   (backup `*.pre-buddy.bak`);
4. `nginx -t` + reload.

> `install.sh` reads `.nvmrc` (Node 22.14.0) and `VERSION` from alongside itself, so
> commit both — a missing `.nvmrc` aborts the install.

## After an appliance / frontend package upgrade

Upgrades may overwrite `frontend/client/index.html` and possibly `frontend.conf`,
removing the hooks (the service itself is unaffected). Re-apply just the hooks:

```bash
ssh corellium 'sudo /usr/share/corellium/buddy_stage/install.sh --hooks-only'
# or simply re-run the full install.sh
```

## Uninstall

```bash
ssh corellium 'sudo systemctl disable --now corellium-buddy.service; \
  sudo rm -f /etc/systemd/system/corellium-buddy.service; \
  sudo systemctl daemon-reload; \
  sudo cp /etc/nginx/sites-available/frontend.conf.pre-buddy.bak /etc/nginx/sites-available/frontend.conf; \
  sudo cp /usr/share/corellium/frontend/client/index.html.pre-buddy.bak /usr/share/corellium/frontend/client/index.html; \
  sudo nginx -t && sudo systemctl reload nginx'
# (optional) remove code + secrets:
#   sudo rm -rf /usr/share/corellium/buddy /var/lib/corellium-buddy
```

## Versioning

Each commit stamps a `VERSION` file at the repo root with
`<UTC date>+<short sha>` (for example, `2026.06.29+cfdedc2`). The sha is `HEAD`
at commit time — the commit the build *descends from* — since the new commit's
own sha cannot exist before it is written. With the date, that is enough to
identify what is deployed.

`install-remote.sh`/`install.sh` ship `VERSION` to the appliance, and `server.mjs`
reads it at startup and substitutes it into `index.html` (the `__BUDDY_VERSION__`
placeholder), so the running version shows at the bottom of the buddy **settings**
card. Off a plain checkout with no `VERSION` it falls back to `dev`.

The stamping is done by `.githooks/pre-commit`, wired up with `core.hooksPath`.
This config is per-clone and not committed, so run it once after cloning:

```bash
git config core.hooksPath .githooks
```

## MCP servers (buddy as an MCP host)

Buddy can connect to [Model Context Protocol](https://modelcontextprotocol.io)
servers and offer their tools to Claude **alongside** the built-in Corellium
tools. Tools are namespaced `mcp__<server>__<tool>` so they never collide.

Edit `/var/lib/corellium-buddy/mcp-servers.json` (see `mcp-servers.example.json`)
and `sudo systemctl restart corellium-buddy`. Connections happen at startup in
the background — a broken/slow server is logged and skipped, never blocking boot.

```json
{
  "servers": [
    { "name": "fs", "transport": "stdio",
      "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
    { "name": "internal", "transport": "http",
      "url": "http://127.0.0.1:9000/mcp", "forwardAuth": true }
  ]
}
```

- **stdio** servers are spawned by buddy and run persistently (shared across
  users). Use `command`, `args`, `env`.
- **http** servers use Streamable HTTP (`url`, optional `headers`). Set
  `forwardAuth: true` to forward the requesting user's Corellium bearer token as
  `Authorization: Bearer <token>` (use for Corellium-aware MCP servers).
- `enabled: false` disables an entry. Check `journalctl -u corellium-buddy`
  for `[mcp] connected <name> (<n> tools)`.
- Campaign plans may assign MCP tools by their namespaced names. At execution,
  each task is restricted to its approved `allowedTools` subset.

`lib/mcp.mjs` implements the client (`McpHub`); `mcp-test-server.mjs` is a tiny
stdio server (`echo`, `ping`) for verifying the host.

> **Per-user-auth servers (e.g. the Corellium MCP):** a server with
> `forwardAuth: true` requires a token even to list tools, so buddy can't
> connect at startup with no user context. Buddy **defers** these until the
> first chat and connects using that user's Corellium token, then forwards each
> user's token on every tool call. Tools are listed once and reused.

### Bundled Corellium MCP server

The installer vendors the official `corellium-mcp` v2 server at
`/usr/share/corellium/corellium-mcp`, builds it with Node 22.14.0, and enables
`corellium-mcp.service` in **HTTP mode** on localhost port 3100. It also merges
this enabled entry into `/var/lib/corellium-buddy/mcp-servers.json` without
removing other configured servers:

```jsonc
{ "name": "corellium", "transport": "http",
  "url": "http://127.0.0.1:3100/mcp", "forwardAuth": true,
  "enabled": true }
```

Buddy defers discovery until an authenticated request, then forwards that
caller's Corellium token for tool discovery and every tool call.

The service runs `dist/src/index.js --http` and uses
`MCP_COORDINATOR_URL=http://127.0.0.1:888`, nginx's localhost HTTP listener, for
token validation and Corellium API routing. Optional overrides belong in
`/etc/corellium/corellium-mcp.env`.

Health and connection checks:

```bash
curl -s http://127.0.0.1:3100/health
systemctl status corellium-mcp corellium-buddy
journalctl -u corellium-buddy | grep -E 'deferring corellium|connected corellium'
```

A source update is deployed through `./install-remote.sh`; it performs a locked
`npm ci` and v2 build before restarting Corellium MCP and Buddy. Because v2 pins
the private `@corellium/sdk` package, the appliance's root npm configuration
must have access to Corellium's package registry.

### Bundled disarm MCP server

`disarm-mcp-server.mjs` is a zero-dependency stdio MCP server that exposes
[J's `disarm`](http://NewOSXBook.com/tools/disarm.html) ARM64 disassembler so
buddy can *understand* binaries it pulls off a device (Mach-O / ELF / PE).
`install.sh` copies it to `/usr/share/corellium/buddy/` along with the native
`disarm.linux.aarch64` binary (as `disarm-bin`) and creates a scratch dir at
`/var/lib/corellium-buddy/disarm-work`. Enable it in `mcp-servers.json`:

```jsonc
{ "name": "disarm", "transport": "stdio",
  "command": "/usr/bin/crlm-node",
  "args": ["/usr/share/corellium/buddy/disarm-mcp-server.mjs"],
  "env": { "DISARM_BIN": "/usr/share/corellium/buddy/disarm-bin",
           "DISARM_WORK_DIRS": "/var/lib/corellium-buddy/disarm-work:/tmp" },
  "enabled": true }
```

Workflow: buddy stages a device binary into a work dir with its file tools, then
calls these tools (all paths are sandboxed to `DISARM_WORK_DIRS`):

| Tool | What it does |
|------|--------------|
| `decode_instruction` | Decode hex opcode word(s) → ARM64 (no file); `verbose` adds alt views + feature tags |
| `file_info` | Type, format, OS, arch, regions, entry, UUID (`-i`/`-I`) |
| `list_regions` | Segments/sections with offsets, vaddrs, sizes (`-l`/`-L`) |
| `list_symbols` | nm-style symbols, with substring filter + pagination (`-S`) |
| `disassemble` | A **bounded** offset/address range or named region; quick mode by default |
| `find_gadgets` | ROP/JOP gadgets matching a mnemonic sequence (`-g`) |
| `find` | Locate a string or byte pattern → offset + region (`-f`) |
| `xrefs` | Callers/accessors of a symbol or address (`--refs`) |
| `code_signature` | Mach-O Code Directory, flags, CDHash, certs (`--signature`) |
| `entitlements` | Mach-O entitlements (`-r entitlements`) |
| `extract` | Write a region's bytes to `<source>.<region>` in the work dir (`-e`) |
| `analyze` | Build a companion file so later calls are fast (`--analyze`) |

Design notes / limits (the host caps each call at ~30 s and truncates output at
~16 KB, see `lib/mcp.mjs`): tools default to `-q` quick mode, force a range or
region on `disassemble`, and cap output (`DISARM_MAX_LINES` / `DISARM_MAX_BYTES`,
`DISARM_TIMEOUT_MS`). Very large targets (full kernelcaches) should be
range-narrowed or pre-`analyze`d on the appliance CLI. In-place patching (`-P`)
is **not** exposed by default — set `DISARM_ALLOW_PATCH=1` to add a destructive
`patch` tool.

### Bundled IPA-repo MCP server

`ipa-repo-mcp-server.mjs` is a zero-dependency **HTTP** MCP server that lets
buddy fetch decrypted iOS apps from a remote REST repository
([ipas.tfp0labs.com](https://ipas.tfp0labs.com) by default) and install them
onto the device the user is viewing. `install.sh` copies it to
`/usr/share/corellium/buddy/`, installs (disabled) the `ipa-repo-mcp.service`
unit, and creates the IPA cache dir `/var/lib/corellium-buddy/ipa-cache`.

It runs in HTTP mode (port 3200) so buddy's host can **forward the caller's
Corellium token** (`forwardAuth`); the repo API key is the server's own
(`IPA_REPO_API_KEY`, set in the unit — never committed). The repo key authorizes
the catalog/download; the forwarded user token authorizes the upload + install
against the local `/api/v1` proxy. Enable it in `mcp-servers.json`:

```jsonc
{ "name": "ipa-repo", "transport": "http",
  "url": "http://127.0.0.1:3200/mcp", "forwardAuth": true, "enabled": true }
```

Set the repo key and start the service:

```sh
sudo systemctl edit ipa-repo-mcp      # add: [Service]\nEnvironment=IPA_REPO_API_KEY=ipa_live_xxx
sudo systemctl enable --now ipa-repo-mcp
```

| Tool | What it does |
|------|--------------|
| `account_info` | Repo account: membership tier + remaining app-request quota (`/v1/me`) |
| `search_apps` | Search the catalog → appId, bundleId, title, developer, latest version |
| `list_app_versions` | Versions for an appId (newest first) with size, min iOS, signed, sha256 |
| `list_requests` | List app-decryption requests you've submitted, with status |
| `request_app` | Request the repo fetch + decrypt an app not yet in the catalog (uses quota) |
| `download_ipa` | Download an IPA into the appliance cache (async **job**); verifies sha256 |
| `install_app` | Download (or reuse) → upload to device → install (async **job**) |
| `job_status` | Poll a `download_ipa` / `install_app` job (`running`/`done`/`error`) |
| `install_status` | App-subsystem readiness + installed-app list; confirm a bundleId |

Because the repo's IPAs are large (100s of MB) and the host aborts any tool call
over ~30 s, `download_ipa` / `install_app` run in the **background** and return a
`jobId` immediately — buddy polls `job_status` until `done`, then `install_status`
to confirm the bundle appears on the device. Cap downloads with `IPA_MAX_BYTES`.

## Configuration (service env, set in the unit)

| Var | Default | Meaning |
|-----|---------|---------|
| `BUDDY_PORT` | `8088` | listen port (localhost only) |
| `BUDDY_HOST` | `127.0.0.1` | listen host |
| `BUDDY_STATE_DIR` | `/var/lib/corellium-buddy` | key store dir |
| `BUDDY_API_BASE` | `http://127.0.0.1:3000/api/v1` | Corellium API base |

Default model `claude-sonnet-4-6`; users can pick `claude-opus-4-8` or
`claude-haiku-4-5` in the settings pane.
