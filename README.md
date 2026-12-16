# OC Remote PWA

**English** | [简体中文](#简体中文)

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

---

## 简体中文

[English](#oc-remote-pwa) | **简体中文**

**把你电脑上的 OpenCode 装进手机——看它干活、跟它说话、给它发文件。**

全程自托管：一切跑在你自己的设备上，数据不出门。
这个 README 就是你需要看的全部，仓库里的其他文件都是给 agent 看的。

### 能帮我做什么

- 人在外面，手机上瞄一眼 AI 任务跑到哪了
- 想到什么，打字或语音告诉它
- 把手机里的截图、文件直接发给它

### 原理

```
手机 ←——加密连接（Tailscale）——→ 你的电脑
                                  ├─ 中转站（本项目，一个小的 Node 程序）
                                  └─ OpenCode（AI 助手）
```

### 需要准备什么

1. **一台常开的电脑或 NAS** —— AI 助手住在这里，关机了手机就什么都没有
2. **一部手机**
3. **Tailscale**（免费）—— 让手机在外面也能安全连回家里的电脑，不用改路由器

### 怎么装？

**你不用敲命令——agent 替你敲。** 把整个仓库交给你的 AI agent，跟它说一句：
**"照 docs/agent-guide.md 把这个部署起来。"**

agent 会自己完成配置和服务，遇到必须人来做的事（装 Tailscale、登录、添加主屏幕）
会停下来提醒你。你全程不用碰终端。人工部分合计大约 5–10 分钟。

### 数据安全吗

- 一切跑在你自己的硬件上，聊天记录和文件都在你的硬盘里
- 手机到电脑的连接是加密的，不经过任何第三方
- 唯一的可选例外：开了语音识别（豆包），录音会发给火山引擎转文字——不开，就没有任何数据外发

---

## For agents / 给 agent

The operational manual is [docs/agent-guide.md](docs/agent-guide.md) — config schemas,
env table, runnable steps, human-in-the-loop checklist, security model.
Local voice recognition service: [gateway/whisper-asr/README.md](gateway/whisper-asr/README.md).

## License / 许可证

Copyright © 2026 the oc-remote-pwa authors. Project home:
https://github.com/oyzzz-sudo/oc-remote-pwa

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only):
free to use; modified versions — distributed **or** served over a network — must be
open-sourced under the same license, keeping notices and stating the source.

本项目采用 [GNU Affero 通用公共许可证 v3.0](LICENSE)（AGPL-3.0-only）：
可自由使用；修改后的版本——无论分发还是仅通过网络提供服务——都必须以同一许可证开源，
保留版权声明并注明出处。

Derived from a private personal setup by the original author; community-maintained here.
