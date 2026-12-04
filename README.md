# dsh-model-balances

在 DSH 输入框左侧常驻一张余额卡片（贴着输入框左边缘，随窗口大小自动收窄；窗口太窄时自动隐藏；也可以拖到窗口内任意位置），按钱包逐行显示各模型提供商的可用余额。

- DeepSeek 的**登录账号钱包**与**API Key 钱包**分行显示，各自独立；
- 每行的余额下方有一行小字，是该钱包**今日花费**（当天这个账号 / Key 用掉多少，按 DSH 会话日志归因）；
- 其它已配置且有余额接口的提供商（Kimi、智谱 GLM、xAI 等）依次列出；
- **已接入但没有余额接口的提供商也会列出**，显示「额度未知」——不编造数字，也不把可用的模型藏起来；
- 未登录、未配置、不可读的钱包显示原因，不显示 0；
- 每次显示的都是真实返回值，不做估算。

![输入框左侧的余额卡片](screenshots/float.png)

> 截图里卡片贴着输入框左侧：每个钱包两行——名称与余额一行，余额下方的小字是今日花费。图中金额已打马赛克。

## 数据来源

行数据来自三处：

1. **余额金额**：本机 `@kenz1117/dsh-ui-usage-billing` 插件提供的聚合路由 `GET /api/billing/balance`
   （anonymous + 回环守卫 + 5 分钟缓存）。本插件不持有任何密钥，也不直接请求厂商接口；
   该插件未安装或不可用时，卡片显示「暂无余额数据」。
2. **可用提供商**：`ctx.remote.llm.listProviders()`，即当前真正注册成功、可调用的 provider 路由。
   用于给没有余额接口的提供商补一行「额度未知」。
3. **今日花费**：同一个插件的用量聚合路由 `GET /api/billing/usage-stats`，取 `byDayModelsSite[今天]`
   按站点汇总。`api-key` 钱包认领 `<route>` 与 `<route>-official`，`account` 钱包认领 `<route>-account`，
   都没被认领的金额记入 tooltip 的「未归属」。日期用响应里的 `timezone`（跟随 DSH，Asia/Shanghai），
   不用浏览器时区，所以跨时区不会错一天。

## 行为

- 挂载即拉取，之后每 30 秒轮询；点击卡片立即刷新；标签页重新可见时补一次。
- 卡片**可以拖拽**到窗口内任意位置（按住卡片拖动，松开即停在该处，位置记在 `localStorage`，重开页面仍在原处）；**双击卡片**回到输入框左侧的默认位置。
- 每个钱包占两行：名称与余额一行、今日花费小一号字右对齐贴在余额下方；卡片默认 268px 宽，输入框左侧空间不足时自动收窄，不会挤掉钱包名字。
- 超过 5 行折叠为「还有 N 项」；行内 tooltip 显示充值 / 赠金拆分，以及今日合计与未归属金额。
- 停在默认位置时，输入框左侧不足 180px 就整张卡片自动隐藏（不覆盖输入框）；拖到别处后不受这条限制，窗口缩小时会被收回窗口内。tooltip 仍可看到全部钱包。
- 未检测到 `@kenz1117/dsh-ui-usage-billing`（余额路由返回 404）时，卡片直接提示先安装该插件，而不是显示 0。
- 只使用 `--dsw-*` 主题变量，跟随明暗主题；不向宿主容器注入布局样式。

## 接口约定

请求头需带 `x-dsh-billing-client-version` / `-locale` / `-timezone-offset`，缺失时账号钱包会以
`no-metadata` 隐藏。响应形如：

```json
{ "balances": [
  { "provider": "deepseek", "displayName": "DeepSeek", "walletKind": "account",
    "currency": "CNY", "totalBalance": 12.34, "isAvailable": true },
  { "provider": "deepseek", "displayName": "DeepSeek API", "walletKind": "api-key",
    "currency": "CNY", "totalBalance": 4586.43, "isAvailable": true }
] }
```

## 安装

推荐在 DSH 桌面端的 **Plugins → Plugin Market** 搜索「模型余额」安装；需要同时安装
`@kenz1117/dsh-ui-usage-billing`（提供余额聚合路由），否则卡片会提示先安装该插件。

命令行安装（需要指定 profile 时加 `--profile <名字>`，桌面端为 `desktop`）：

```bash
dsh plugin add dsh-model-balances
```

本地开发时也可以直接把目录装进当前 profile（会写入 `~/.dsh/profiles/desktop/package.json`
与 `cordis.patch.yml`，需要一次 danger-full-access 审批；`plugin_manager remove_bundle` 可回滚）：

```powershell
# 在 DSH 会话里对 lead 代理说：
# plugin_manager install_bundle target=<本目录绝对路径>
```

## 已知限制

- 只覆盖「有余额查询接口」的提供商。硅基流动、阶跃星辰、月之暗面、腾讯云 TokenHub 等没有公开余额
  接口的平台只显示「额度未知」，真实余额需要去各自控制台查看。
- 哪些厂商能查到数字由 `@kenz1117/dsh-ui-usage-billing` 决定，充值到账后会自动从「额度未知」变成金额。
- billing 侧有 5 分钟缓存，点刷新只是触发它重查。
- 今日花费依赖 `usage-stats`：这条路由不可用时只显示余额；某天账本缺失（旧版用量统计没落盘的会话行）
  就统计不到那部分。
- 与 usage-billing 同槽时，它会收成 36px 图标（其自身的邻居降级逻辑），完整面板需点开。

## 结构

```
package.json       # dsh.bundle.patch + dsh.client(web)，可选 peer 依赖 usage-billing
cordis.patch.yml   # 注册插件入口 id: model-balances
index.js           # 宿主侧空壳（纯客户端插件）
client.js          # 卡片组件：拉取、渲染、轮询、折叠、locale
locale/*.json      # 中英文案
screenshots/       # README 用的卡片截图
icon.svg
```
