# OC Remote PWA

English | [简体中文](README.md)

**Reach the AI assistant (OpenCode) on your computer from your phone — watch it work, talk to it, send it files.**

Self-hosted: everything runs on your own devices. Data never leaves home.
This README is all you need to read. Everything else in this repo is for your agent.

## What can it do for me?

- Check your AI tasks from outside, on your phone
- Talk to it — typing or voice
- Send photos and files from your phone straight to your computer

## How it works

```
phone ←—— encrypted link (Tailscale) ——→ your computer
                                          ├─ relay (this project, one small Node program)
                                          └─ OpenCode (the AI assistant)
```

## What do I need?

1. **One always-on computer or NAS** — the AI assistant lives here. If it's off, the phone shows nothing.
2. **A phone**
3. **Tailscale** (free) — lets your phone securely reach home from outside. No router changes.

## Services you set up yourself

| Service | Required? | In one line |
|---|---|---|
| **AI model** | Yes | Ships tested with **Zhipu GLM and DeepSeek** — open either account and you're set. Other models must be wired in yourself (details for your agent: [docs/agent-guide.md](docs/agent-guide.md)) |
| **Doubao voice** | Optional | For voice input only; needs a Volcengine account with the speech service enabled. Skip it, nothing else breaks |
| **Push notifications** | Optional | Nothing to enable |

Every one runs on your own account; how to open each is detailed in
[docs/agent-guide.md](docs/agent-guide.md).

## How do I install it?

**You don't type commands — your agent does.** Hand the repo to your AI agent and say:
**"Deploy this following docs/agent-guide.md."**

It will configure everything itself and pause to walk you through the few steps only you
can do (install Tailscale, log in, add to Home Screen). You never touch a terminal.
Human work totals about 5–10 minutes.

## Is my data safe?

- Runs on your own hardware; chats and files stay on your disks
- The phone link is encrypted and touches no third party
- One optional exception: Doubao voice input sends recordings to Volcengine for
  transcription — turn it off and nothing ever leaves

## For agents

The operational manual is [docs/agent-guide.md](docs/agent-guide.md) — config schemas,
env table, runnable steps, human-in-the-loop checklist, security model.
Local voice recognition service: [gateway/whisper-asr/README.md](gateway/whisper-asr/README.md).

## License

Copyright © 2026 the oc-remote-pwa authors. Project home:
https://github.com/oyzzz-sudo/oc-remote-pwa

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only):
free to use; modified versions — distributed **or** served over a network — must be
open-sourced under the same license, keeping notices and stating the source.

Derived from a private personal setup by the original author; community-maintained here.
