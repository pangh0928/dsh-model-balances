# dsh-model-balances

在 DSH 侧边栏底部（账号头像上方）常驻一张余额卡片，按钱包逐行显示各模型提供商的可用余额。

- DeepSeek 的**登录账号钱包**与**API Key 钱包**分行显示，各自独立；
- 其它已配置且有余额接口的提供商（Kimi、智谱 GLM、阶跃星辰、硅基流动、xAI、腾讯云 TokenHub 等）依次列出；
- 未登录、未配置、不可读的钱包显示原因，不显示 0；
- 每次显示的都是真实返回值，不做估算。

## 数据来源

读取本机 `@kenz1117/dsh-ui-usage-billing` 插件提供的聚合路由 `GET /api/billing/balance`
（anonymous + 回环守卫 + 5 分钟缓存）。本插件不持有任何密钥，也不直接请求厂商接口；
该插件未安装或不可用时，卡片显示「暂无余额数据」。

## 行为

- 挂载即拉取，之后每 30 秒轮询；点击卡片立即刷新；标签页重新可见时补一次。
- 超过 5 行折叠为「还有 N 项」，行内 tooltip 显示充值 / 赠金拆分。
- 侧边栏折叠时退化为 36px 的 `¥` 按钮，tooltip 列出全部钱包。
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

```bash
dsh plugin add github:pangh0928/dsh-model-balances
```

需要已安装并启用 `@kenz1117/dsh-ui-usage-billing`（提供余额聚合路由），否则卡片显示
「暂无余额数据」。

本地开发时也可以直接把目录装进当前 profile（会写入 `~/.dsh/profiles/desktop/package.json`
与 `cordis.patch.yml`，需要一次 danger-full-access 审批；`plugin_manager remove_bundle` 可回滚）：

```powershell
# 在 DSH 会话里对 lead 代理说：
# plugin_manager install_bundle target=<本目录绝对路径>
```

## 已知限制

- 只覆盖「有余额查询接口」的提供商；例如 MiMo 只有控制台 Cookie，不会出现。
- billing 侧有 5 分钟缓存，点刷新只是触发它重查。
- 与 usage-billing 同槽时，它会收成 36px 图标（其自身的邻居降级逻辑），完整面板需点开。

## 结构

```
package.json       # dsh.bundle.patch + dsh.client(web)，可选 peer 依赖 usage-billing
cordis.patch.yml   # 注册插件入口 id: model-balances
index.js           # 宿主侧空壳（纯客户端插件）
client.js          # 卡片组件：拉取、渲染、轮询、折叠、locale
locale/*.json      # 中英文案
icon.svg
```
