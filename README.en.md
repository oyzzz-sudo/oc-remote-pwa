# OC Remote PWA

English | [简体中文](README.md)

**Reach the OpenCode assistant on your computer from your phone — watch it work, talk to it, send it files.**

A self-hosted gateway plus a phone-first PWA, connected over an encrypted Tailscale link. No public IP and no router changes required.

## What can it do for me?

- Check from outside how an AI task on your computer is progressing
- Talk to it — typing or voice
- Send screenshots and files from your phone straight to it
- Get push notifications for "done / failed / waiting for your answer / waiting for permission"
- Switch between sessions on multiple machines (multiple `opencode serve` nodes)
- Optional: model usage / balance panel; optional: shared-repo sync gate with conflict resolution

## How it works

```
Phone PWA
  │  HTTPS + Tailscale (encrypted)
  ▼
Gateway (this project, zero-npm-dependency Node program)
  ├─ login / static PWA assets
  ├─ /api/* reverse proxy ──▶ one or more opencode serve nodes
  ├─ file uploads / previews, speech-to-text, Web Push
  ▼
OpenCode node (runs `opencode serve` on your computer / NAS)
```

The gateway and OpenCode can run on the same machine or on different machines. Open the HTTPS URL provided by Tailscale on your phone and install the app to your Home Screen.

## What do I need?

1. **One always-on computer or NAS**: runs the gateway; to run AI tasks it also needs OpenCode installed and `opencode serve` running
2. **An AI model account**: ships tested with Zhipu GLM and DeepSeek; other providers supported by OpenCode can be configured in OpenCode itself
3. **Tailscale** (free account): lets your phone securely reach your devices from anywhere
4. **A phone**: iOS Safari / Android Chrome work best; add to Home Screen for the full PWA experience

> OpenCode: <https://opencode.ai/>. This repo is the remote phone UI and gateway, not OpenCode itself or a model provider.

## Services you set up yourself

| Service | Required? | In one line |
|---|---|---|
| **AI model** | Yes | Configure in OpenCode; **Zhipu GLM** and **DeepSeek** are the tested providers. The usage panel and auto conflict resolution currently only target those two; other providers still work for core chat |
| **Doubao voice** | Optional | Cloud speech-to-text: needs a Volcengine account with seed-asr enabled, billed per audio duration; recordings are sent to Volcengine |
| **Local Whisper** | Optional | Offline speech-to-text with no cloud account; needs an always-on host running `gateway/whisper-asr/` (see its README for details) |
| **Push notifications** | Optional | No extra account needed; the gateway generates its own VAPID key. Requires HTTPS, Home Screen install on iOS, and the Apple/Google Web Push transport |

Every third-party account is your own; all secret files are excluded by `.gitignore` and never enter git.

## How do I install it?

Hand the whole repo to your AI agent and say:

> **"Deploy this following docs/agent-guide.md."**

The agent reads the runbook, generates configs and a password, sets up HTTPS, and starts the gateway; it pauses and walks you through the few steps only you can do. You never need to touch a terminal. The human steps are usually:

1. Create / log into Tailscale, install it on your phone and on the gateway host, log into the same account
2. Configure a model on the computer running OpenCode and start `opencode serve`
3. Open the HTTPS URL the agent gives you on your phone and Add to Home Screen
4. Pick a login password (the agent will guide you through `setpw.mjs`)
5. Optionally enable Doubao voice or local Whisper

Human work takes about 5–10 minutes once prerequisites are ready; starting from a clean machine without OpenCode or a model account takes longer. To deploy manually, follow [docs/agent-guide.md](docs/agent-guide.md) step by step.

## Data and privacy boundaries

- **Stays on your devices**: gateway config, user records, chat transcripts and files live on your hardware or inside your Tailscale network. Files uploaded to the gateway are kept for 7 days by default (`UPLOAD_RETENTION_DAYS`), and deleted sessions stay in `trash/` for 7 days.
- **Phone to gateway**: encrypted by Tailscale. The gateway itself is plain HTTP by design and should only be reached over Tailscale — **do not port-forward it to the public internet**; HTTPS is terminated by `tailscale serve` or your own reverse proxy.
- **Model inference**: prompts and attachments are sent to the model provider configured in OpenCode (GLM / DeepSeek are cloud APIs, so data leaves your device); a local model keeps it local.
- **Speech recognition**: Doubao sends recordings to Volcengine for transcription; local Whisper keeps audio inside your network.
- **Push notifications**: notification bodies are encrypted with Web Push, but Apple / Google push infrastructure carries them and can see metadata (when, which device).
- **Usage panel** (optional): only queries the providers' billing / balance APIs using your own credentials.
- **Logs**: auth-reject logs never include tokens or passwords; speech-to-text logs never include transcript text.

## FAQ and known limitations

- **iOS mic / push not working?** You need HTTPS and must Add to Home Screen first; an iOS browser tab cannot persist microphone permission.
- **Why HTTPS?** PWA install, microphone access and Web Push all require a secure context; `tailscale serve` is the easiest option.
- **Multiple users?** `setpw.mjs` can create several accounts, but all accounts share access to every node (no per-node ACL); intended for personal / family use.
- **UI language?** The PWA UI is currently Chinese; README is bilingual.
- **File previews?** Common images, PDF and text files work; paths are restricted to configured allowlist roots and obvious credential/secret paths are denied, but do not use it to open untrusted paths.

## Update / backup / uninstall

- **Back up these runtime secrets/state first** (local only, gitignored): `gateway/nodes.json`, `gateway/users.json`, `gateway/vapid.json`, `gateway/push-subs.json`, `gateway/push-notify.json`, `gateway/lastview.json`, `gateway/asr-usage.json`, plus any `trash/` or `uploads/` you want to keep.
- **Update**: `git pull`, then restart the gateway process / container. `gateway/deploy.sh` syncs code and web assets without overwriting the remote host's own secrets/runtime files.
- **Uninstall**: stop the gateway process / container and remove the runtime files above; OpenCode and your model account are untouched.

## For agents / developers

The operational manual is [docs/agent-guide.md](docs/agent-guide.md) — config schemas, environment variable table, runnable steps, human-in-the-loop checklist, security & privacy model.
Local speech-to-text service: [gateway/whisper-asr/README.md](gateway/whisper-asr/README.md).

## License

Copyright © 2026 the oc-remote-pwa authors. Project home: <https://github.com/oyzzz-sudo/oc-remote-pwa>

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only):
free to use; modified versions — distributed **or** served over a network — must be
open-sourced under the same license, keeping notices and stating the source.

Derived from a private personal setup by the original author; community-maintained here.
