# OC Remote PWA

Self-hosted, phone-first PWA + a zero-dependency Node gateway for browsing and driving
[OpenCode](https://github.com/sst/opencode) sessions running on your own machines.
Talk to your coding agents from anywhere: session list, full message history, file/image/PDF
previews, voice input (cloud + local ASR), web push notifications, and a provider usage panel.

This README is written to be executed by an agent: every config has an explicit schema,
every secret a placeholder, every step a runnable command. Nothing personal is baked in —
all hostnames, addresses, keys and credentials are runtime configuration.

## Features

- Multi-node session browser: browse sessions of several `opencode serve` hosts behind one gateway
- Full message history rendering (markdown, tool calls, diffs) with fast pagination
- File/image/video/PDF preview (bundled pdf.js), 200MB uploads, share-safe media URLs (short-lived signed tokens)
- Voice input with two-tier ASR: Volcengine Doubao (seed-asr flash) cloud first, local faster-whisper fallback
- Web push notifications (RFC 8291/8292 implemented by hand — zero npm deps)
- Per-user auth: scrypt password records, HMAC session tokens, hot-reloading users.json
- Optional usage panel: GLM/DeepSeek/Volcengine spend (adapt or strip — see below)

## Architecture

```
 phone (PWA, https)
   │  login: username/password → HMAC session token
   ▼
 gateway  (this repo, gateway/server.mjs)          — runs anywhere: NAS docker, VPS, mac
   │  static: web/ (PWA assets, no build step)
   │  /api/* reverse proxy + Basic auth            ──▶ node A  opencode serve (e.g. your desktop)
   │  /api/fs, /f/<filetoken> file/media proxy     ──▶ node B  opencode serve (e.g. another box)
   │  /api/asr voice pipeline:
   │      1) doubao cloud API (key file)           ──▶ Volcengine seed-asr flash
   │      2) whisper /asr (ASR_WHISPER_BASE)       ──▶ gateway/whisper-asr/server.py (optional host)
   │  /api/push web push                           ──▶ Apple/Google push endpoints
   └─ reads: gateway/nodes.json, gateway/users.json, gateway/vapid.json (all gitignored)
```

All connections ride Tailscale (or any network you trust); the gateway speaks plain HTTP
to nodes over the tailnet. The phone needs HTTPS for PWA install + mic access — see
"HTTPS" below.

## Repo layout

```
gateway/
  server.mjs          the gateway (zero-dependency: node:crypto/http/fs only)
  nodes.example.json  config template → copy to gateway/nodes.json (gitignored)
  setpw.mjs           create/reset a user password (writes users.json)
  opusage.mjs         OPTIONAL usage panel module (provider-specific, env-configured)
  deploy.sh           rsync+docker-restart deploy template (env-parameterized)
  whisper-asr/        local ASR fallback service (FastAPI + faster-whisper) + docs
scripts/
  gen-vapid.mjs       generate gateway/vapid.json (web push keypair)
web/                  the PWA (plain files, no build system; index.html is the whole app)
ops/                  opencode storage GC cron script
```

## Quickstart (agent: run these in order)

### 0. Prerequisites

- Node >= 20 on the gateway host (`node --version`)
- One or more hosts running OpenCode's server: `opencode serve` (default port 4096,
  basic auth enabled — user `opencode`, password of your choice)
- A network you trust between gateway and nodes (Tailscale recommended; use the node's
  tailnet IP as its `base`)

### 1. Gateway config

```bash
cd gateway
cp nodes.example.json nodes.json
# edit nodes.json: see schema below; generate sessionSecret with: openssl rand -hex 32
```

`nodes.json` schema (gitignored, `chmod 600`):

```jsonc
{
  "port": 8090,                    // gateway port; env GATEWAY_PORT overrides
  "sessionSecret": "<openssl rand -hex 32>",  // HMAC key for session tokens — keep secret
  "nodes": [
    {
      "id": "mymac",               // stable handle (used in URLs)
      "name": "My Mac",            // display label in the UI
      "base": "http://100.64.0.1:4096",  // opencode serve base URL reachable FROM the gateway
      "password": "<serve basic-auth password>"  // same password as on `opencode serve`
    }
  ]
}
```

### 2. Users

```bash
node gateway/setpw.mjs alice     # prompts twice; writes users.json (scrypt, hot-reloaded)
```

### 3. Run

```bash
GATEWAY_PORT=8090 node gateway/server.mjs
# verify: curl -s http://127.0.0.1:8090/ | grep -o 'web-v[0-9.]*'
```

Log in at `http://<gateway>:8090/` with the credentials from step 2.

### 4. HTTPS (required for PWA install + voice recording)

The gateway itself is plain HTTP by design (TLS terminates at the edge). Easiest:
`tailscale serve` in front of it, e.g. proxy `https://<magicdns-of-gateway>` →
`http://127.0.0.1:8090`. Any reverse proxy (caddy/nginx) works too.

### 5. Web push (optional)

```bash
node scripts/gen-vapid.mjs      # writes gateway/vapid.json (gitignored, chmod 600)
```

Without `vapid.json` the push feature is simply disabled — everything else works.
Then toggle push on in the PWA settings; iOS requires "Add to Home Screen" first.

### 6. Voice input (optional)

Two independent backends; configure either or both (see `ASR_BACKENDS` in `server.mjs`):

- **Doubao (cloud, primary)**: put your Volcengine seed-asr flash API key in a file and
  point `DOUBAO_ASR_KEY_FILE` at it (default `~/.volc_asr_key`, `chmod 600`). Get the key
  from the Volcengine console (speech recognition — seed-asr flash; billed per audio second).
- **Local whisper (fallback)**: run `gateway/whisper-asr/` on any always-on machine
  (see its README), then set `ASR_WHISPER_BASE=http://<asr-host>:9001`.

No backend configured → voice input disabled with a clear error, app unaffected.

### 7. Usage panel (optional, provider-specific)

`gateway/opusage.mjs` queries provider billing APIs to show spend in the UI. It is
**explicitly optional** and personal-setup-flavored: every credential path is an env var
(`ZHIPU_KEY_FILE`, `DS_KEY_FILE`, `DS_USAGE_JSONL`, `VOLC_AK_FILE`, `VOLC_SK_FILE`),
defaulting to an `~/.claude/gateway/*.key` layout the author uses. Either point the env
vars at your own files, or have your agent adapt/strip the module to your providers —
the gateway runs fine without it.

## Environment variables (complete table)

| Var | Default | Purpose |
|---|---|---|
| `GATEWAY_PORT` | `nodes.json` port / 8090 | gateway listen port |
| `GATEWAY_NODE_URL` | auto-detected tailscale IPv4 | base URL nodes use to fetch files from this gateway |
| `DOUBAO_ASR_KEY_FILE` | `~/.volc_asr_key` | file with Volcengine seed-asr API key (doubao ASR backend) |
| `ASR_WHISPER_BASE` | unset (backend off) | whisper-compatible `/asr` endpoint base URL |
| `ASR_WHISPER_EXTRA` | `&beam_size=1` | extra query params for the whisper transcribe call |
| `ZHIPU_KEY_FILE` | `~/.claude/gateway/zhipu.key` | opusage: GLM API key file |
| `DS_KEY_FILE` | `~/.claude/gateway/deepseek.key` | opusage: DeepSeek API key file |
| `DS_USAGE_JSONL` | `~/.claude/gateway/usage.jsonl` | opusage: local usage ledger |
| `VOLC_AK_FILE` / `VOLC_SK_FILE` | `~/.claude/gateway/volc_ak` / `volc_sk` | opusage: Volcengine AK/SK (billing query) |
| `GW_KEYS_HOME` | real user home | opusage: override HOME for the child process (containers mounting keys read-only) |

## Security model (why these files never enter git)

- `nodes.json` — contains node addresses + basic-auth passwords + the session HMAC secret
- `users.json` — scrypt password records (create via `setpw.mjs`, never edit by hand)
- `vapid.json` — ES256 private key for web push
- `.token` (whisper-asr) — node basic-auth password used by `node_run.py`

Mechanics: login issues an HMAC-signed token (365d, sliding renewal, revoked on password
change via a `pv` counter). Media/download URLs carry a separate short-lived signed file
token instead of the session token, so shareable links don't leak long-term credentials.
A denylist blocks serving dotfile-ish secrets (`.ssh`, `.env`, `id_rsa`, ...) through the
file proxy. Uploads are capped at 200MB and stream-validated against the declared length.

## Deploying

`gateway/deploy.sh` is a template that rsyncs `gateway/` + `web/` to a remote host and
restarts a docker container. Configure entirely via env:

```bash
DEPLOY_HOST=me@example.com DEPLOY_KEY=~/.ssh/id_xxx \
DEPLOY_DIR=apps/oc-remote-pwa DEPLOY_CONTAINER=oc-remote-pwa ./gateway/deploy.sh
```

`users.json` is excluded from rsync (it may hold other users' records); manage it on the
host. Any process manager (systemd/pm2/launchd) works instead of docker.

## Adapting this repo (note for agents)

- The gateway has **zero npm dependencies**; do not add a build system unless you mean it.
- `web/index.html` is the entire frontend (single file, vanilla JS). `web-vNNN` in its
  title is the cache-busting version clients compare against `WEB_VER`.
- The ASR backend list, VAPID and all secrets are runtime config — never hardcode hosts.
- When adding provider integrations to `opusage.mjs`, follow the existing pattern:
  credential via key-file env var, degrade gracefully when the file is missing.

## Credits & License

Derived from a private personal setup by the original author; community-maintained here.

Copyright © 2026 the oc-remote-pwa authors.

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).

- You may use it freely, including privately.
- Any modified version — whether distributed **or offered over a network** (AGPL §13) —
  must be released under AGPL-3.0 with full source.
- You must retain copyright/license notices and state the source (attribution) when
  redistributing or building on this project.
