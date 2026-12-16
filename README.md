# OC Remote PWA

[English](README.en.md) | 简体中文

**把你电脑上的 OpenCode 装进手机——看它干活、跟它说话、给它发文件。**

自托管网关 + 手机端 PWA，经 Tailscale 加密连接。不需要公网 IP，也不用改路由器。

## 能帮我做什么

- 人在外面，手机上瞄一眼 AI 任务跑到哪了
- 想到什么，打字或语音告诉它
- 把手机里的截图、文件直接发给它
- 接收「执行完成 / 失败 / 等你回答问题 / 等你确认权限」推送
- 切换多台电脑（多个 `opencode serve` 节点）上的历史会话
- 可选：查看模型用量 / 余额；可选：共享库切换前自动同步与冲突解决

## 工作原理

```
手机 PWA
  │  HTTPS + Tailscale（加密）
  ▼
网关 gateway（本项目，零 npm 依赖的 Node 程序）
  ├─ 登录认证 / 静态 PWA 页面
  ├─ /api/* 转发 ──▶ 一个或多个节点的 opencode serve
  ├─ 文件上传/预览、语音识别、Web Push
  ▼
OpenCode 节点（电脑 / NAS 上运行 `opencode serve`）
```

网关和 OpenCode 可以在同一台机器，也可以分开。手机浏览器打开 Tailscale 提供的 HTTPS 地址即可安装为 PWA。

## 需要准备什么

1. **一台常开的电脑或 NAS**：运行网关；如果要让 AI 干活，还需要运行 OpenCode（先在电脑上装好并跑起 `opencode serve`）
2. **一个 AI 模型账号**：项目已用智谱 GLM 和 DeepSeek 验证；OpenCode 支持的其他模型也可在 OpenCode 配置里接入
3. **Tailscale**（免费账号）：让手机在外面安全连回家里的设备
4. **一部手机**：推荐 iOS Safari / Android Chrome，添加到主屏幕后体验最好

> OpenCode 官方地址：<https://opencode.ai/>。本仓库是它的远程手机界面与网关，不包含 OpenCode 本体和模型。

## 要自己开通 / 自己接的服务

| 服务 | 必须吗 | 一句话概念 |
|---|---|---|
| **AI 模型** | 必须 | 在 OpenCode 里配置；目前配套验证过 **智谱 GLM** 和 **DeepSeek**。用量面板与共享库冲突自动解决目前只适配这两家，其他模型核心聊天功能不受影响 |
| **豆包语音** | 可选 | 云端语音输入：需要火山引擎账号并开通 seed-asr，按音频时长计费；录音会发给火山引擎 |
| **本地 Whisper** | 可选 | 本地离线语音识别，不开通任何云服务；需要一台常开的机器跑 `gateway/whisper-asr/`，详细说明见该目录 README |
| **消息推送** | 可选 | 无需额外账号；网关自己生成 VAPID 密钥，依赖 HTTPS、iOS 添加到主屏幕，以及 Apple/Google 的 Web Push 通道 |

所有第三方账号都用你自己的；密钥文件全部被 `.gitignore` 排除，不会进仓库。

## 怎么装

推荐把整个仓库交给你的 AI agent，并对它说：

> **"照 docs/agent-guide.md 把这个部署起来。"**

agent 会读操作手册、生成配置和密码、配置 HTTPS、启动网关；遇到必须人来做的事会停下来提醒你。你全程不用敲终端，人工部分通常只需要：

1. 注册 / 登录 Tailscale，在手机和网关所在设备上安装并登录同一个账号
2. 在 OpenCode 所在电脑上配置好模型并启动 `opencode serve`
3. 在手机上打开 agent 给出的 HTTPS 地址，添加到主屏幕
4. 设置登录密码（agent 会引导你执行 `setpw.mjs`）
5. 按需开通豆包语音或配置本地 Whisper（可选）

准备齐全的情况下人工操作大约 5–10 分钟；如果从零安装 OpenCode / 配置模型账号，时间会更长。想自己手动部署，同样按照 [docs/agent-guide.md](docs/agent-guide.md) 逐步执行即可。

## 数据与隐私边界

- **存在你自己设备上**：网关配置、账户记录、聊天与文件都在你的硬件或 Tailscale 内网里；上传到网关的附件默认保留 7 天（可用 `UPLOAD_RETENTION_DAYS` 调整），删除的会话会在 `trash/` 保留 7 天。
- **手机到网关**：通过 Tailscale 加密连接；网关本身按设计是明文 HTTP，只应在 Tailscale 内网访问，**不要做公网端口映射**；HTTPS 由 `tailscale serve` 或你自己的反代终止。
- **模型推理**：对话内容和附件会发送给你在 OpenCode 中配置的模型提供商（GLM / DeepSeek 是云端 API，数据会离开你的设备）；使用本地模型则不会。
- **语音识别**：开启豆包会把录音发给火山引擎转文字；改用本地 Whisper 则音频不出网关内网。
- **消息推送**：通知正文使用 Web Push 加密，但由 Apple / Google 推送通道投递，推送服务能看到元数据（何时推送、目标设备）。
- **用量面板**（可选）：只向对应服务商查询账单 / 余额，使用你自己的密钥。
- **日志**：认证拒绝日志不记录 token / 密码；语音识别日志不记录转写文本。

## 常见问题与已知限制

- **iOS 语音 / 推送不生效？** 需要 HTTPS 且必须先「添加到主屏幕」；iOS 浏览器标签页无法持久记住麦克风权限。
- **为什么必须 HTTPS？** PWA 安装、麦克风录音和 Web Push 都要求安全上下文；用 `tailscale serve` 最省事。
- **支持多用户吗？** `setpw.mjs` 可以建多个账号，但目前所有账号共享对全部节点的访问权限，没有按节点做权限隔离，适合单人或家庭自用。
- **界面语言？** 当前 PWA 界面为中文；README 提供中英文。
- **文件预览能看什么？** 支持常见图片 / PDF / 文本等，路径限制在配置的白名单根目录内，并拒绝明显的密钥和凭证路径；但不要用它去读不信任的路径。

## 更新 / 备份 / 卸载

- **必须先备份的运行时 secrets / 状态**（都在本地、不进 git）：`gateway/nodes.json`、`gateway/users.json`、`gateway/vapid.json`、`gateway/push-subs.json`、`gateway/push-notify.json`、`gateway/lastview.json`、`gateway/asr-usage.json`，以及需要保留的 `trash/`、`uploads/`。
- **更新**：`git pull` 后重启网关进程 / 容器；`gateway/deploy.sh` 会同步代码与网页，但不会覆盖远端自己的 secrets 和运行时文件。
- **卸载**：停止网关进程 / 容器，按需删除上述运行时目录即可；不会影响 OpenCode 本体和模型账号。

## 给 agent / 开发者

操作手册在 [docs/agent-guide.md](docs/agent-guide.md)——配置格式、环境变量表、可执行步骤、人工步骤清单、安全与隐私模型。
本地语音识别子服务：[gateway/whisper-asr/README.md](gateway/whisper-asr/README.md)。

## 许可证

Copyright © 2026 the oc-remote-pwa authors. 项目主页：<https://github.com/oyzzz-sudo/oc-remote-pwa>

本项目采用 [GNU Affero 通用公共许可证 v3.0](LICENSE)（AGPL-3.0-only）：
可自由使用；修改后的版本——无论分发还是仅通过网络提供服务——都必须以同一许可证开源，
保留版权声明并注明出处。

基于原作者的个人项目整理而来，现由社区维护。
