# OC Remote PWA

**Turn OpenCode running on your own machine into an installable phone app.**
把你电脑上的 OpenCode 装进手机——随处浏览会话、对话、传文件、语音输入。

🤖 **Agent? The operational manual lives in [docs/agent-guide.md](docs/agent-guide.md)** —
explicit config schemas, env var table, runnable quickstart, security model.
那个文档是给 agent 和工程师看的：每一步都是可执行命令。

📖 **人类用户？请先读中文导读 [docs/guide-zh.md](docs/guide-zh.md)** —
它是什么、为什么需要 Tailscale、隐私模型、名词小词典，不讲安装步骤。

## What is this? / 这是什么？

**EN**: Talk to your coding agents from anywhere: session list, full message history,
file/image/PDF previews, voice input (cloud + local ASR), web push notifications.
Fully self-hosted — your data never leaves your devices — connected over a Tailscale
virtual private network.

**中文**：OpenCode 本身跑在终端里，人得坐在电脑前才能用。本项目补上"离开电脑"这一块：
手机上装一个 PWA，随时随地遥控你自己的 OpenCode——看会话、发消息、传文件、语音说话，
全程自托管，数据不出你自己的设备。

## Features / 功能

- Multi-node session browser: browse sessions of several `opencode serve` hosts behind one gateway
- Full message history rendering (markdown, tool calls, diffs) with fast pagination
- File/image/video/PDF preview (bundled pdf.js), 200MB uploads, share-safe media URLs (short-lived signed tokens)
- Voice input with two-tier ASR: Volcengine Doubao (seed-asr flash) cloud first, local faster-whisper fallback
- Web push notifications (RFC 8291/8292 implemented by hand — zero npm deps)
- Per-user auth: scrypt password records, HMAC session tokens, hot-reloading users.json
- Optional usage panel: GLM/DeepSeek/Volcengine spend (adapt or strip)

## How it works / 工作原理

```
   your phone (PWA, https)               your machine (NAS / desktop)
┌──────────────────┐   encrypted    ┌─────────────────────────────┐
│    PWA app       │ ◄───────────► │  gateway (this project)      │
│ add-to-homescreen│   Tailscale    │  single-file Node, zero deps │
└──────────────────┘                │        │                     │
                                    │        ▼                     │
                                    │  opencode serve (the agent)  │
                                    └─────────────────────────────┘
```

The gateway is a small "messenger + gatekeeper" between your phone and your machines:
it handles login, relays API calls, and moves files — all traffic flows between devices
you own, over Tailscale's encrypted point-to-point tunnels (no third-party server, no
router port-forwarding).

## What you need / 需要准备什么

1. **One always-on machine** — NAS, desktop, or cheap VPS (gateway + opencode serve live here)
2. **A phone** — iOS or Android, "Add to Home Screen" from the browser
3. **A free Tailscale account** — installs on both sides, one login each; gives every
   device a virtual LAN IP so your phone can reach home from anywhere. (Not mandatory —
   LAN reverse-proxy or a VPS work too, see the guide.)

## Quickstart（最快上手路径）

Full runnable steps in [docs/agent-guide.md](docs/agent-guide.md); the short version:

```bash
# 1. configure: copy nodes.example.json → nodes.json (one node = one opencode serve host)
# 2. create a user:      node gateway/setpw.mjs alice
# 3. run:                node gateway/server.mjs
# 4. expose HTTPS:       tailscale serve  (or caddy/nginx)
# 5. phone: open the https URL → Add to Home Screen → login
```

Optional add-ons (voice input / push notifications / usage panel) are configured by env
vars — see the guide's [environment variables table](docs/agent-guide.md#environment-variables-complete-table).

## Privacy / 隐私，一段话版本

Everything runs on your own hardware; chats and files stay on your disks; phone-to-machine
traffic rides Tailscale's encrypted tunnels. The one optional exception: if you configure
Doubao voice input, recorded audio is sent to Volcengine for transcription — skip it and
there is no external data flow at all. Passwords are scrypt-hashed, sessions are signed
tokens, media links are short-lived signed URLs.

## Documentation index / 文档索引

| Doc | For | Content |
|---|---|---|
| [docs/guide-zh.md](docs/guide-zh.md) | 人 / humans | 中文导读：是什么、为什么、需要什么、名词词典 |
| [docs/agent-guide.md](docs/agent-guide.md) | 🤖 agents / engineers | 操作手册：config schema、env 表、安全模型、部署 |
| [gateway/whisper-asr/README.md](gateway/whisper-asr/README.md) | agents | 本地语音识别子服务：安装 + 双引擎选型理由 |

## License

Copyright © 2026 the oc-remote-pwa authors. Project home:
https://github.com/oyzzz-sudo/oc-remote-pwa

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).

- You may use it freely, including privately.
- Any modified version — whether distributed **or offered over a network** (AGPL §13) —
  must be released under AGPL-3.0 with full source.
- You must retain copyright/license notices and state the source (attribution) when
  redistributing or building on this project.

Derived from a private personal setup by the original author; community-maintained here.
