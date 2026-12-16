# OC Remote PWA

**Reach the AI assistant (OpenCode) on your computer from your phone.**
把你电脑上的 OpenCode 装进手机——看它干活、跟它说话、给它发文件。

📖 ** humans, start here: [English guide](docs/guide.md) · [中文导读](docs/guide-zh.md)** —
what it can do, what you need, what you'll do by hand. No jargon.

🤖 **Agent / engineer? The operational manual is [docs/agent-guide.md](docs/agent-guide.md)** —
config schemas, env table, runnable steps, security model.

## What can it do for me? / 能帮我做什么

- Check your AI tasks from outside, on your phone / 人在外面，手机上瞄一眼任务进度
- Talk to it — typing or voice / 打字或语音，想到就说
- Send photos and files from your phone / 手机里的截图、文件直接发给它

Self-hosted: everything runs on your own devices. Data never leaves home.
全程自托管，数据不出门。

## How it works / 原理

```
phone ←—— encrypted link (Tailscale) ——→ your computer
                                          ├─ relay (this project, one small Node program)
                                          └─ OpenCode (the AI assistant)
```

## What do I need? / 需要什么

1. **One always-on computer or NAS** / 一台常开的电脑或 NAS
2. **A phone** / 一部手机
3. **Tailscale** (free) — lets your phone securely reach home / 免费小工具，让手机在外安全连回家

Things only you can do (install Tailscale, log in, "Add to Home Screen"):
see the guide's checklist — 5–10 minutes, everything else can be delegated to your agent.

## How do I install it? / 怎么装

**You don't type commands — your agent does.** 把仓库交给你的 AI agent，让它照手册部署：

> Hand the repo to your AI agent and say: **"Deploy this following docs/agent-guide.md."**

It will configure everything itself and pause to walk you through the few steps only
you can do (install Tailscale, log in, add to Home Screen). 你全程不用敲命令。
Full operational detail in [docs/agent-guide.md](docs/agent-guide.md).

## Docs / 文档

| Doc | Language | For |
|---|---|---|
| [docs/guide.md](docs/guide.md) | English | humans: what it is, what to prepare |
| [docs/guide-zh.md](docs/guide-zh.md) | 中文 | 人看的导读 |
| [docs/agent-guide.md](docs/agent-guide.md) | English | 🤖 agents: setup, config schemas, env table, security |
| [gateway/whisper-asr/README.md](gateway/whisper-asr/README.md) | English | local voice recognition service (setup + why two engines) |

## Is my data safe? / 数据安全吗

- Runs on your own hardware; chats and files stay on your disks / 一切跑在你自己的设备上
- The phone link is encrypted, no third party / 连接加密，不经过第三方
- One optional exception: Doubao voice input sends recordings to Volcengine for
  transcription — turn it off and nothing ever leaves / 唯一可选例外是语音识别，不开则零外发

## License

Copyright © 2026 the oc-remote-pwa authors. Project home:
https://github.com/oyzzz-sudo/oc-remote-pwa

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only):
free to use; modified versions — distributed **or** served over a network — must be
open-sourced under the same license, keeping notices and stating the source.

Derived from a private personal setup by the original author; community-maintained here.
