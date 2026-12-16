# What is OC Remote PWA? (Plain-Language Guide)

An intro for humans. By the end you'll know whether it helps you and what to prepare.
（中文版：[guide-zh.md](guide-zh.md)。）
Ready to deploy? Hand the repo to your agent and point it at the
[agent guide](agent-guide.md).

## In one sentence

Reach the AI assistant (OpenCode) on your computer from your phone — watch it work,
talk to it, send it files.

## What can it do for me?

- Check on your AI tasks from outside, right on your phone
- Think of something? Just say it — voice input included
- Send photos and files from your phone straight to your computer

## How does it work?

Your phone runs a small app that connects to a "relay" on your computer (this project).
The relay talks to OpenCode for you. Everything lives on your own devices — data never
leaves home.

```
phone ←—— encrypted link ——→ your computer
                              ├─ relay (this project)
                              └─ OpenCode (the AI assistant)
```

## What do I need? (just 3 things)

1. **One always-on computer or NAS** — the AI assistant lives here. If it's off, the phone shows nothing.
2. **A phone**
3. **Tailscale** — a free little tool that lets your phone securely reach your home computer from outside. No router changes.

## How is it installed? — you don't type commands; your agent does

The way this project is deployed: **hand the whole repo to your AI agent**
(Claude Code, OpenCode, ...) and tell it:

> Deploy this following docs/agent-guide.md.

Then:

1. The agent reads the manual and does the configs and services itself
2. When it hits a step **only a human can do** (install Tailscale, log in), it will
   **stop and remind you**
3. You do those few things by hand; the agent does everything else
4. Finally, add the app to your phone's home screen — done

You never touch a terminal.

## Things only YOU can do (~5–10 minutes, an agent can't)

1. Create a Tailscale account (tailscale.com — sign in with Google / GitHub)
2. Install Tailscale on your phone, log into that account
3. Install Tailscale on your computer, log into the same account
4. After setup: open the address in your phone's browser → "Add to Home Screen"
5. Think of a login password

Everything else, delegate to your agent. Voice input, notifications, and the spending
panel are optional — configure them when you want them (see the
[agent guide](agent-guide.md)).

## A few words

- **OpenCode** — the AI coding assistant that runs in a terminal on your computer
- **Tailscale** — free networking tool; lets your phone safely reach home from outside
- **Relay (gateway)** — this project itself: one small program that handles logins and passes messages
- **PWA** — a web page installed as an "app"; tap it from the home screen like any app

## Is my data safe?

- Everything runs on your own computer — chats and files stay on your disk
- The phone-to-computer link is encrypted and touches no third party
- One exception: with voice input (Doubao) on, your recordings go to Volcengine for
  transcription. Turn it off and nothing ever leaves your devices

## Is it for you?

- **Yes** if you use OpenCode, have an always-on computer, and enjoy an afternoon of tinkering
- **No** if you expect "install and forget" — this is a build-it-and-run-it project
