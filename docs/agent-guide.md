# OC Remote PWA — Agent & Engineer Guide (操作手册)

This is the operational manual: every config has an explicit schema, every secret a
placeholder, every step a runnable command. The human-facing front page is
[README.md](../README.md) (bilingual, anchor-switched).

Nothing personal is baked into this repo — all hostnames, addresses, keys and
credentials are runtime configuration (files below, env vars, placeholders).

## Architecture

```
 phone (PWA, https)
   │  login: username/password → HMAC session token
   ▼
 gateway  (gateway/server.mjs)                     — runs anywhere: NAS docker, VPS, mac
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
"HTTPS" below. Minimal single-box setup: run the gateway and `opencode serve` on the same
machine and point the node's `base` at `http://127.0.0.1:4096`.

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
docs/                 this manual
```

## Human-in-the-loop: steps the USER must do by hand

This project is deployed **by an agent, not by the user** — the human-facing README
tells users to hand the repo to you and say "deploy this following
docs/agent-guide.md". When following this manual, pause
and walk the user through these steps — they cannot be automated:

1. Create / log into a Tailscale account (browser, user's own credentials)
2. Install Tailscale on the phone + log into the same account
3. Install Tailscale on the gateway host + `tailscale up` (browser auth click)
4. After the gateway is up: open the https URL on the phone → "Add to Home Screen"
5. Let the user pick a login password (prompt twice via `setpw.mjs`)
6. Optional features: the user must obtain their own provider keys (Volcengine for
   Doubao ASR, GLM/DeepSeek/Volcengine for the usage panel) — never invent or reuse keys

Everything else in this manual (configs, key generation, services, users.json) is
agent-automatable.

## Quickstart (agent: run these in order)

### 0. Prerequisites

- Node >= 20 on the gateway host (`node --version`)
- One or more hosts running OpenCode's server: `opencode serve` (default port 4096,
  basic auth enabled — user `opencode`, password of your choice)
- A network you trust between gateway and nodes (Tailscale recommended; use the node's
  tailnet IP as its `base`)
- A model provider for OpenCode itself, from the user's own account: **GLM (Zhipu) and
  DeepSeek are the providers this project ships tested with**; other providers must be
  wired into OpenCode by the user (or with your help) before anything works — the
  gateway only relays to `opencode serve` and never talks to model APIs itself.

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
Why this two-tier design (quality/latency/cost trade-offs) is documented in
[gateway/whisper-asr/README.md](../gateway/whisper-asr/README.md).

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
- Human-facing docs: keep [README.md](../README.md) plain-language and bilingual; put
  operational detail here.
