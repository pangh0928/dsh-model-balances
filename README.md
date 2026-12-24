# dsh-model-balances

![dsh-model-balances 功能总览：输入框左侧悬浮余额卡、右键菜单与右侧会话面板](screenshots/preview.png)

在 DSH 输入框左侧常驻一张余额卡片，按钱包显示各模型提供商的**可用余额、今日花费和估算的可用天数**。右键可以把它移到右侧会话面板，或回到输入框左侧；低余额与欠费会直接标出。

> 截图为暗色主题下的实机截图，金额已打码。

## 功能

- **多钱包余额**：DeepSeek 的登录账号钱包与 API Key 钱包分两行；其他已配置且有余额接口的提供商（Kimi、智谱 GLM、xAI 等）依次列出。已接入但没有余额接口的提供商显示「额度未知」；未登录、未配置、不可读的钱包显示原因，不显示 0。
- **今日花费**：每个钱包按 DSH 的用量记录归因当天花费，日期时区跟随接口响应，不用浏览器时区；没有归属到任何钱包的金额保留在今日合计的详情里。
- **可用天数估算**：用近 7 天里有使用天数的日均消耗估算当前余额还能用多久（不足 1 天、超过 365 天单独标示）。没有足够用量数据时不显示，不编造。
- **低余额与欠费提示**：折算成人民币后低于 ¥50 的余额标黄为「余额偏低」，负数标红为「已欠费」，并在卡片标题下方汇总。
- **充值记录**：同一钱包同币种两次成功读取之间余额上涨 ≥ 0.01 视为充值到账，弹出提示并保留最近 20 条记录。
- **订阅与中转站额度**：内置订阅与中转站查询适配器，列出剩余额度、重置时间或可用余额。
- **两种位置**：默认悬浮在输入框左侧，可拖到窗口内任意位置，双击回到默认位置；窄窗口下收成 36px 的 `¥` 图标，点击展开。右键可移到右侧会话面板，与内置的上下文、系统状态并排；两处互斥显示，位置会被记住。
- **右键菜单**：回到输入框左侧 / 移到右侧会话面板 / 刷新 / 复制余额摘要；切换位置后共享 Toast 带「撤销」。
- **其他**：30 秒轮询，点击卡片立即刷新，标签页重新可见时也刷新；超过 5 个钱包折叠；中文 / 英文跟随 DSH 语言；配色只用 `--dsw-*` 主题变量。

## 截图

![输入框左侧的余额悬浮卡](screenshots/float.png)

![余额卡的右键菜单](screenshots/menu.png)

![右侧会话面板里的余额区块](screenshots/panel.png)

## 数据来源与隐私

- 数据来自本插件注册的同源本机接口：
  - `GET /api/model-balances/balance`：各钱包可用余额；
  - `GET /api/model-balances/usage-stats`：今日花费与近 7 天的用量；
  - `GET /api/model-balances/pricing`：模型价格与 USD / EUR 折人民币汇率（5 分钟缓存）；
  - `GET /api/model-balances/subscriptions`、`GET /api/model-balances/relay-quotas`：可选的订阅额度与中转站额度（5 分钟缓存）。
- 可用提供商列表来自 `ctx.remote.llm.listProviders()`，用于给没有余额接口的提供商补充「额度未知」。
- 宿主侧通过 `ctx.credentials` 解析密钥并直接请求厂商接口；密钥不进入浏览器、不写入日志。模型价格来自 models.dev / OpenRouter，汇率来自公开行情接口；今日花费根据 DSH 会话日志与模型价格估算。
- 只在本机 `localStorage` 保存界面状态：`dsh-model-balances:position:v1`（拖拽位置）、`dsh-model-balances:placement:v1`（悬浮卡 / 右侧面板）、`dsh-model-balances:snapshot:v1`（上次余额快照）与 `dsh-model-balances:topups:v1`（最近充值记录）。清除这些 key 可重置状态。

## 安装

运行要求：DSH `>= 0.3.0-rc.5`。1.0.0 起内置余额、用量、定价与额度查询，不需要安装其他余额或用量聚合插件。

在 DSH 的插件市场搜索「模型余额」安装，或命令行：

```bash
dsh plugin add dsh-model-balances
```

本地开发可把目录安装到 profile：

```powershell
# 在 DSH 会话里对 lead 代理说：
# plugin_manager install_bundle target=<本目录绝对路径>
```

## 已知限制

- 只覆盖已接入余额查询接口的提供商；其他平台显示「额度未知」，真实余额需到各自控制台查看。
- 余额有 5 分钟缓存；点刷新会重新请求本机路由，但最终数值受缓存约束。
- 今日花费和可用天数依赖 `usage-stats`；该路由不可用时只显示余额。没有用量记录时今日花费为 0、可用天数不显示。
- 用量费用是估算值；DeepSeek 当前按模型单日价格计费，未按每次请求时刻拆分峰谷价格，实际账单以厂商控制台为准。
- 充值识别基于本机余额快照，只保留当前浏览器里的历史；换浏览器、清 localStorage 或长时间未打开页面会丢失部分观测区间。
- 仅适用于 DSH Web GUI（桌面端嵌入的也是同一个页面）；纯终端 CLI 不会加载。

## 结构

```
package.json       # dsh.bundle.patch + dsh.client(web)
cordis.patch.yml   # 注册插件入口 id: model-balances
index.js           # 本机路由、回环校验与缓存
host/              # 凭据、厂商余额、用量、定价、订阅与中转站适配器
client.js          # 余额卡、右侧区块、右键菜单：拉取、归因、估算、轮询、locale
locale/*.json      # 市场使用的中英文案
screenshots/       # README 与市场用的实机截图
icon.svg
```

[MIT](LICENSE) © 2026 pangh0928
