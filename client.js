/**
 * dsh-model-balances — browser half.
 *
 * A compact balance list floating at the left edge of the composer
 * (`shell.overlay`, pinned by runtime measurement of the composer card), or a
 * detailed section inside the session side panel when moved there from the
 * card's right-click menu. One row per wallet: the DeepSeek account wallet and
 * the API-key wallet are two separate rows, and every other configured provider
 * with a readable balance follows. Data comes from the anonymous,
 * loopback-guarded routes registered by this plugin's host half:
 *
 *   /api/model-balances/balance         remaining balance per wallet (cached 5 min)
 *   /api/model-balances/usage-stats     today's spend, last-7-day history
 *   /api/model-balances/pricing         USD / EUR → CNY mid rates (refreshed every 5 min)
 *   /api/model-balances/subscriptions   subscription-plan quota windows (optional)
 *   /api/model-balances/relay-quotas    relay-site quota windows / balances (optional)
 *
 * Each wallet row shows name + balance, and beneath it today's spend and an
 * estimated number of days the balance lasts at the recent daily burn. A
 * negative or low balance (below LOW_BALANCE_CNY in CNY terms) is highlighted
 * and called out in a compact notice; balances that rise between polls are
 * recorded locally as top-ups.
 *
 * Spend attribution cannot rely on the balance rows' own route claims alone:
 * the DeepSeek api-key and account rows both report `sourceRoute: "deepseek"`.
 * So today's cost is read
 * from the model×day×site dimension and re-bucketed with the harness's
 * `<route>` / `<route>-official` (api key) and `<route>-account` (account
 * wallet) split. Sites no wallet claims are reported as a residual in the
 * tooltip rather than dropped.
 *
 * Providers that are registered but expose no balance are still listed, so the
 * card mirrors what is actually usable: a provider without a readable balance
 * says "quota unknown" instead of inventing a number.
 *
 * Behaviour: poll every 30s, refresh on click, on the context menu and when the
 * tab becomes visible again; never invent numbers (unavailable wallets render as
 * "—" with the reason in the tooltip). When there is no room for the full card
 * beside the composer, a 36px ¥ glyph opens the card as a temporary popover.
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-balances',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'dsh-model-balances';
    const BALANCE_PATH = '/api/model-balances/balance';
    const USAGE_PATH = '/api/model-balances/usage-stats';
    const PRICING_PATH = '/api/model-balances/pricing';
    const SUBSCRIPTIONS_PATH = '/api/model-balances/subscriptions';
    const RELAYS_PATH = '/api/model-balances/relay-quotas';
    const POLL_MS = 30 * 1000;
    const PRICING_REFRESH_MS = 5 * 60 * 1000;
    const MAX_ROWS = 5;
    const FLOAT_WIDTH = 268;
    const FLOAT_GAP = 12;
    const FLOAT_MIN_WIDTH = 180;
    const COMPACT_WIDTH = 36;
    const POSITION_KEY = 'dsh-model-balances:position:v1';
    const PLACEMENT_KEY = 'dsh-model-balances:placement:v1';
    const PLACEMENT_EVENT = 'dsh-model-balances:placement';
    const SNAPSHOT_KEY = 'dsh-model-balances:snapshot:v1';
    const TOPUPS_KEY = 'dsh-model-balances:topups:v1';
    const MENU_TARGET = 'dsh-model-balances';
    const MENU_ID = 'dsh-model-balances.menu';
    /** Below this many CNY a readable balance is flagged as low; negative is overdrawn. */
    const LOW_BALANCE_CNY = 50;
    /** A rise larger than this many currency units between polls counts as a top-up. */
    const TOPUP_MIN_DELTA = 0.01;
    const TOPUP_RECENT_MS = 15 * 60 * 1000;
    const TOPUP_HISTORY_MAX = 20;
    const ESTIMATE_DAYS = 7;
    const ESTIMATE_CAP_DAYS = 365;
    const MAX_QUOTA_ROWS = 4;
    const QUOTA_REFRESH_MS = 60 * 1000;

    // Shared between the cells (card / panel / compact glyph) and the context
    // menu: one poller per mounted cell, but the menu and the compact glyph
    // act on whichever cell is currently mounted.
    const store = {
      menus: null,
      refresh: null,
      summary: '',
      copy: null,
    };

    const DICT = {
      zh: {
        title: '余额',
        dash: '—',
        empty: '暂无余额数据',
        none: '暂无可显示的余额',
        error: '余额获取失败 · 点击重试',
        missing: '本机余额服务不可用',
        loading: '载入中…',
        more: '还有 {n} 项',
        account: '账号',
        api: 'Key',
        signedOut: '未登录',
        notConfigured: '未配置',
        unavailable: '不可用',
        unknown: '额度未知',
        updated: '更新于 {time}',
        hint: '拖动可移到窗口任意位置 · 双击回到输入框左侧 · 右键更多 · 点击刷新',
        topup: '充值 {v}',
        granted: '赠金 {v}',
        today: '今日 {v}',
        totalToday: '今日合计 {v}',
        unattributed: '未归属 {v}',
        refreshing: '刷新中…',
        refresh: '刷新',
        headerSpend: '今日合计 {v} · {time}',
        rateLimited: '请求过于频繁',
        menuDock: '回到输入框左侧',
        menuPanel: '移到右侧会话面板',
        menuFloat: '移回悬浮卡片',
        menuRefresh: '刷新',
        menuCopy: '复制余额摘要',
        copied: '已复制余额摘要',
        copyFailed: '复制失败',
        movedPanel: '已移到右侧会话面板',
        movedFloat: '已移回悬浮卡片',
        movedDock: '已回到输入框左侧',
        undo: '撤销',
        moveFailed: '移动失败',
        unauthorized: 'Key 无效或已过期',
        unreachable: '网络不可达',
        invalidResponse: '返回数据异常',
        lowBalance: '余额偏低',
        negativeBalance: '已欠费',
        alertNegative: '已欠费：{names}',
        alertLow: '余额偏低：{names}',
        estimateDays: '约 {n} 天',
        estimateDaysUnder: '不足 1 天',
        estimateDaysLong: '> {n} 天',
        estimateHint: '可用天数按近 7 天有使用天数的日均消耗估算',
        cnyEquivalent: '≈ {v}',
        topupEvent: '充值到账 +{v} · {time}',
        topupHistory: '最近充值',
        otherBalances: '其他币种',
        subscriptions: '订阅额度',
        relays: '中转站额度',
        quotaSession: '5 小时',
        quotaWeekly: '每周',
        quotaMonthly: '每月',
        quotaBilling: '账单',
        quotaRemaining: '{kind} 剩 {v}',
        quotaReset: '{time} 重置',
        relayBalance: '余额 {v}',
        expandMore: '展开其余 {n} 项',
        collapse: '收起',
        moreQuotas: '另有 {n} 项',
      },
      en: {
        title: 'Balance',
        dash: '—',
        empty: 'No balance data',
        none: 'No balance to show',
        error: 'Failed to load balances · click to retry',
        missing: 'Local balance service unavailable',
        loading: 'Loading…',
        more: '{n} more',
        account: 'Account',
        api: 'API key',
        signedOut: 'Signed out',
        notConfigured: 'Not configured',
        unavailable: 'Unavailable',
        unknown: 'Quota unknown',
        updated: 'Updated {time}',
        hint: 'Drag to move it anywhere · double-click to dock left of the composer · right-click for more · click to refresh',
        topup: 'Top-up {v}',
        granted: 'Granted {v}',
        today: 'Today {v}',
        totalToday: 'Today total {v}',
        unattributed: 'Unattributed {v}',
        refreshing: 'Refreshing…',
        refresh: 'Refresh',
        headerSpend: 'Today {v} · {time}',
        rateLimited: 'Rate limited',
        menuDock: 'Dock left of the composer',
        menuPanel: 'Move to the session side panel',
        menuFloat: 'Move back to the floating card',
        menuRefresh: 'Refresh',
        menuCopy: 'Copy balance summary',
        copied: 'Balance summary copied',
        copyFailed: 'Copy failed',
        movedPanel: 'Moved to the session side panel',
        movedFloat: 'Moved back to the floating card',
        movedDock: 'Docked left of the composer',
        undo: 'Undo',
        moveFailed: 'Could not move',
        unauthorized: 'Key invalid or expired',
        unreachable: 'Network unreachable',
        invalidResponse: 'Unexpected response',
        lowBalance: 'Low balance',
        negativeBalance: 'Overdrawn',
        alertNegative: 'Overdrawn: {names}',
        alertLow: 'Low balance: {names}',
        estimateDays: '~{n} days',
        estimateDaysUnder: '<1 day',
        estimateDaysLong: '>{n} days',
        estimateHint: 'Days left estimate uses the average daily spend over active days in the last 7 days',
        cnyEquivalent: '≈ {v}',
        topupEvent: 'Top-up received +{v} · {time}',
        topupHistory: 'Recent top-ups',
        otherBalances: 'Other currencies',
        subscriptions: 'Subscription quotas',
        relays: 'Relay quotas',
        quotaSession: '5-hour',
        quotaWeekly: 'Weekly',
        quotaMonthly: 'Monthly',
        quotaBilling: 'Billing',
        quotaRemaining: '{kind} {v} left',
        quotaReset: 'resets {time}',
        relayBalance: 'Balance {v}',
        expandMore: 'Show {n} more',
        collapse: 'Collapse',
        moreQuotas: '{n} more',
      },
    };

    function currentLang() {
      if (typeof document === 'undefined') return 'en';
      const lang = (document.documentElement && document.documentElement.lang) || '';
      return lang.toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
    }

    function interpolate(template, vars) {
      if (!vars || typeof vars !== 'object') return template;
      return template.replace(/\{(\w+)\}/g, (match, name) => (vars[name] == null ? match : String(vars[name])));
    }

    function fallback(key, vars) {
      const table = DICT[currentLang()] || DICT.en;
      const value = typeof table[key] === 'string' ? table[key] : key;
      return interpolate(value, vars);
    }

    function currencySymbol(currency) {
      const code = String(currency || '').toUpperCase();
      if (code === 'CNY' || code === 'RMB') return '¥';
      if (code === 'USD') return '$';
      if (code === 'EUR') return '€';
      return code ? code + ' ' : '';
    }

    function money(amount, currency, lang) {
      const value = Number(amount);
      if (!Number.isFinite(value)) return '—';
      const locale = lang === 'zh' ? 'zh-CN' : 'en-US';
      // Keep the minus sign in front of the currency symbol: -¥0.02, not ¥-0.02.
      const sign = value < 0 ? '-' : '';
      const body = Math.abs(value).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return sign + currencySymbol(currency) + body;
    }

    function walletLabel(walletKind, text) {
      if (walletKind === 'account') return text('account');
      if (walletKind === 'api' || walletKind === 'api-key') return text('api');
      return '';
    }

    function reasonFor(row, text) {
      if (!row || row.isAvailable) return '';
      if (row.error === 'unconfigured') return text('notConfigured');
      if (row.error === 'unauthorized') return text('unauthorized');
      if (row.error === 'unreachable') return text('unreachable');
      if (row.error === 'invalid') return text('invalidResponse');
      if (row.error === 'signed-out') return text('signedOut');
      if (row.error === 'no-service' || row.error === 'no-metadata') return text('unavailable');
      return text('unavailable');
    }

    async function requestBalances(signal) {
      const boot = (typeof window !== 'undefined' && window.__DSH_BOOT__) || {};
      const version = (boot.release && boot.release.version) || '';
      const locale = (typeof document !== 'undefined' && document.documentElement.lang) || 'en';
      const timezone = String(-new Date().getTimezoneOffset() * 60);
      const response = await fetch(BALANCE_PATH, {
        headers: {
          'x-dsh-billing-client-version': String(version),
          'x-dsh-billing-client-locale': String(locale),
          'x-dsh-billing-client-timezone-offset': timezone,
        },
        cache: 'no-store',
        signal,
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    }

    /**
     * Daily spend per route, aggregated from local session events by this
     * plugin's host. The payload is heavy but the host keeps a
     * stale-while-revalidate cache, so a 30s poll is cheap.
     */
    async function requestUsage(signal) {
      const response = await fetch(USAGE_PATH, { cache: 'no-store', signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    }

    /** USD / EUR → CNY mid rates; a missing route only disables conversion. */
    async function requestPricing(signal) {
      const response = await fetch(PRICING_PATH, { cache: 'no-store', signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    }

    async function requestSubscriptions(signal) {
      const response = await fetch(SUBSCRIPTIONS_PATH, { cache: 'no-store', signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    }

    async function requestRelays(signal) {
      const response = await fetch(RELAYS_PATH, { cache: 'no-store', signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    }

    /** CNY per one unit of `currency`, or null when no real rate is known. */
    function cnyRate(currency, pricing) {
      const code = String(currency || '').toUpperCase();
      if (code === 'CNY' || code === 'RMB') return 1;
      if (!pricing || typeof pricing !== 'object') return null;
      const rate = code === 'USD' ? Number(pricing.rate) : code === 'EUR' ? Number(pricing.rateEur) : NaN;
      return Number.isFinite(rate) && rate > 0 ? rate : null;
    }

    /** Balance expressed in CNY; null when the currency has no known rate. */
    function toCny(amount, currency, pricing) {
      const value = Number(amount);
      const rate = cnyRate(currency, pricing);
      if (!Number.isFinite(value) || rate == null) return null;
      return value * rate;
    }

    function clockText(at) {
      try {
        return new Date(at).toLocaleTimeString(currentLang() === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' });
      } catch (error) {
        return '';
      }
    }

    function resetText(iso) {
      if (!iso) return '';
      const at = new Date(iso);
      if (Number.isNaN(at.getTime())) return '';
      try {
        return at.toLocaleString(currentLang() === 'zh' ? 'zh-CN' : 'en-US', {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
        });
      } catch (error) {
        return '';
      }
    }

    /**
     * Days the balance lasts at this wallet's recent daily burn: average over
     * the days in the last ESTIMATE_DAYS on which this wallet actually had
     * spend, so a quiet day does not inflate the estimate. Null when there is
     * no burn to divide by — never invents an estimate.
     */
    function estimateDays(balanceCny, burn) {
      if (!Number.isFinite(balanceCny) || !burn || !(burn.total > 0) || !(burn.activeDays > 0)) return null;
      const daily = burn.total / burn.activeDays;
      if (!(daily > 0)) return null;
      return balanceCny / daily;
    }

    /** The last `count` calendar days in the aggregation's own zone. */
    function recentDays(stats, count) {
      const zone = stats && stats.timezone && stats.timezone.name;
      let fmt;
      try {
        fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' });
      } catch (error) {
        fmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
      }
      const out = [];
      const now = Date.now();
      for (let offset = 0; offset < count; offset += 1) out.push(fmt.format(new Date(now - offset * 86400000)));
      return out;
    }

    /**
     * Per-wallet spend over the recent window, attributed day by day from the
     * model×day×site dimension. Returns Map(row → { total, activeDays }).
     */
    function attributeWindow(rows, stats, count) {
      const result = new Map();
      if (!stats) return result;
      for (const day of recentDays(stats, count)) {
        const attributed = attributeToday(rows, stats, day);
        if (!attributed.day) continue;
        for (const [row, cost] of attributed.byRow) {
          if (!(cost > 0)) continue;
          const entry = result.get(row) || { total: 0, activeDays: 0 };
          entry.total += cost;
          entry.activeDays += 1;
          result.set(row, entry);
        }
      }
      return result;
    }

    function readJson(key, fallback) {
      try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        return raw ? JSON.parse(raw) : fallback;
      } catch (error) {
        return fallback;
      }
    }

    function writeJson(key, value) {
      try {
        if (typeof localStorage === 'undefined') return;
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      } catch (error) {
        // Persistence is optional; the card keeps working without it.
      }
    }

    function readPlacement() {
      try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PLACEMENT_KEY) : null;
        return raw === 'panel' ? 'panel' : 'float';
      } catch (error) {
        return 'float';
      }
    }

    /** Reactive placement shared by the floating card and the side-panel section. */
    function usePlacement() {
      const [placement, setPlacementState] = useState(readPlacement);
      useEffect(() => {
        const refresh = () => setPlacementState(readPlacement());
        const onStorage = (event) => {
          if (!event || event.key == null || event.key === PLACEMENT_KEY) refresh();
        };
        window.addEventListener('storage', onStorage);
        window.addEventListener(PLACEMENT_EVENT, refresh);
        return () => {
          window.removeEventListener('storage', onStorage);
          window.removeEventListener(PLACEMENT_EVENT, refresh);
        };
      }, []);
      return [placement, setPlacementState];
    }

    function clamp(value, min, max) {
      return Math.min(Math.max(value, min), max);
    }

    function readStoredPosition() {
      try {
        const raw = window.localStorage.getItem(POSITION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed.left !== 'number' || typeof parsed.top !== 'number') return null;
        return { left: parsed.left, top: parsed.top };
      } catch (error) {
        return null;
      }
    }

    function storePosition(position) {
      try {
        if (position) window.localStorage.setItem(POSITION_KEY, JSON.stringify(position));
        else window.localStorage.removeItem(POSITION_KEY);
      } catch (error) {
        // A blocked localStorage only costs persistence, never the card.
      }
    }

    /** Stable key of one wallet for local snapshots and top-up history. */
    function walletKey(row) {
      return [row && row.provider, row && row.walletKind, row && row.sourceRoute, row && row.sourceOrigin]
        .map((part) => String(part || ''))
        .join('|');
    }

    function walletName(row, text) {
      return [row && (row.displayName || row.provider), walletLabel(row && row.walletKind, text)].filter(Boolean).join(' · ') || '?';
    }

    /** What the top-up detector remembers about one wallet between polls. */
    function snapshotOf(rows, at) {
      const out = {};
      for (const row of rows) {
        if (!row || row.synthetic || !row.isAvailable || row.totalBalance == null) continue;
        out[walletKey(row)] = { balance: Number(row.totalBalance), currency: String(row.currency || ''), at };
      }
      return out;
    }

    /**
     * Compare a fresh balance snapshot with the previous one and return the
     * wallets whose balance rose. Only a rise between two successful reads of
     * the same wallet counts; a first sighting or a different currency is not
     * a top-up. Returns the new snapshot and any recorded events.
     */
    function detectTopups(previous, rows, at, text, lang) {
      const before = previous && typeof previous === 'object' ? previous : {};
      const next = snapshotOf(rows, at);
      const events = [];
      for (const row of rows) {
        if (!row || row.synthetic || !row.isAvailable || row.totalBalance == null) continue;
        const key = walletKey(row);
        const prev = before[key];
        const current = next[key];
        if (!prev || !current || prev.currency !== current.currency) continue;
        const delta = current.balance - prev.balance;
        if (Number.isFinite(delta) && delta >= TOPUP_MIN_DELTA) {
          events.push({
            key,
            name: walletName(row, text),
            delta,
            currency: current.currency,
            at,
            text: text('topupEvent', { v: money(delta, current.currency, lang), time: clockText(at) }),
          });
        }
      }
      return { next, events };
    }

    /**
     * Every provider route the harness has actually registered (i.e. usable
     * right now). The settings UI reads the same remote call. Returns [] when
     * the bridge is unavailable so the card degrades to balances only.
     */
    async function requestProviders(ctx) {
      try {
        const llm = ctx && ctx.remote && ctx.remote.llm;
        if (!llm || typeof llm.listProviders !== 'function') return [];
        const result = await llm.listProviders();
        const value = Array.isArray(result) ? result
          : result && result.ok === true && Array.isArray(result.value) ? result.value
            : result && Array.isArray(result.providers) ? result.providers
              : [];
        return value.filter((entry) => entry && typeof entry === 'object');
      } catch (error) {
        return [];
      }
    }

    function providerId(entry) {
      return String((entry && (entry.id || entry.route || entry.provider)) || '');
    }

    function providerName(entry, id) {
      return String((entry && (entry.displayName || entry.name || entry.title)) || id);
    }

    function walletCovers(family, route) {
      if (!route) return false;
      return family === route || family.indexOf(route + '-') === 0 || route.indexOf(family + '-') === 0;
    }

    /** `direct:<route>` / `site:<origin>` / `unknown` → the id a wallet row can claim. */
    function siteRoute(siteKey) {
      const key = String(siteKey || '');
      if (key.indexOf('direct:') === 0) return key.slice('direct:'.length);
      if (key.indexOf('site:') === 0) return key.slice('site:'.length);
      return key;
    }

    /**
     * Route ids one balance row owns for spend attribution. A wallet never
     * reports every route it pays for (DeepSeek's account row reports none and
     * its api-key row reports only the bare `deepseek`), so the harness's
     * `<route>-account` / `<route>-official` split is reconstructed here.
     */
    function walletRoutes(row) {
      const base = String((row && (row.sourceRoute || row.provider)) || '');
      const out = [];
      if (base) {
        if (row && row.walletKind === 'account') out.push(base + '-account');
        else out.push(base, base + '-official');
      }
      if (row && Array.isArray(row.attributedRoutes)) {
        for (const route of row.attributedRoutes) {
          const id = String(route || '');
          if (id && out.indexOf(id) === -1) out.push(id);
        }
      }
      return out;
    }

    /** `YYYY-MM-DD` in the aggregation's own zone (days are cut there, not locally). */
    function dayKey(stats) {
      const zone = stats && stats.timezone && stats.timezone.name;
      const now = new Date();
      try {
        if (zone) {
          return new Intl.DateTimeFormat('en-CA', {
            timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
          }).format(now);
        }
      } catch (error) {
        // Unknown zone id: fall through to the device zone.
      }
      const shifted = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
      return shifted.toISOString().slice(0, 10);
    }

    /**
     * Today's spend per wallet, taken from the aggregation's model×day×site
     * dimension — the only dimension that knows which route a call went
     * through. Routes no wallet claims stay a residual instead of being
     * dropped silently or counted twice.
     */
    function attributeToday(rows, stats, dayOverride) {
      const result = { day: '', byRow: new Map(), residual: 0, total: 0 };
      const dimension = stats && stats.byDayModelsSite;
      if (!dimension || typeof dimension !== 'object') return result;
      const day = dayOverride || dayKey(stats);
      result.day = day;
      const modelMap = dimension[day];
      if (!modelMap || typeof modelMap !== 'object') return result;

      const byRoute = new Map();
      for (const perSite of Object.values(modelMap)) {
        if (!perSite || typeof perSite !== 'object') continue;
        for (const [siteKey, usage] of Object.entries(perSite)) {
          const cost = Number(usage && usage.cost);
          if (!Number.isFinite(cost) || cost <= 0) continue;
          const route = siteRoute(siteKey);
          byRoute.set(route, (byRoute.get(route) || 0) + cost);
        }
      }

      const owned = rows.map(walletRoutes);
      for (const [route, cost] of byRoute) {
        const wantsAccount = /-account$/.test(route);
        let picked = -1;
        for (let index = 0; index < rows.length; index += 1) {
          if (owned[index].indexOf(route) === -1) continue;
          const isAccount = !!(rows[index] && rows[index].walletKind === 'account');
          if (wantsAccount === isAccount) { picked = index; break; }
          if (picked === -1) picked = index;
        }
        result.total += cost;
        if (picked === -1) {
          result.residual += cost;
          continue;
        }
        const row = rows[picked];
        result.byRow.set(row, (result.byRow.get(row) || 0) + cost);
      }
      return result;
    }

    /**
     * Balance rows come from the billing route; provider routes the billing
     * aggregation does not know about become extra rows labelled as an unknown
     * quota rather than an invented number.
     */
    function mergeProviders(rows, providers) {
      const families = [];
      for (const row of rows) {
        if (!row) continue;
        if (row.provider) families.push(String(row.provider));
        if (row.sourceRoute) families.push(String(row.sourceRoute));
        if (Array.isArray(row.attributedRoutes)) {
          for (const route of row.attributedRoutes) families.push(String(route));
        }
      }
      const extra = [];
      const seen = new Set();
      for (const entry of providers) {
        const id = providerId(entry);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (families.some((family) => walletCovers(family, id))) continue;
        extra.push({
          synthetic: true,
          provider: id,
          displayName: providerName(entry, id),
        });
      }
      return rows.concat(extra);
    }

    function order(rows) {
      return rows.slice().sort((left, right) => {
        const rank = (row) => (row && row.synthetic ? 2 : row && row.walletKind === 'account' ? 0 : 1);
        const byRank = rank(left) - rank(right);
        if (byRank !== 0) return byRank;
        return String((left && left.displayName) || '').localeCompare(String((right && right.displayName) || ''));
      });
    }

    /**
     * The card sits left of the composer, so it needs the composer's geometry.
     * `shell.overlay` is viewport-fixed and knows nothing about the composer, so
     * find the input's textarea, walk up to the rounded card that wraps it, and
     * pin this card's right edge to that card's left edge. Re-measured on resize,
     * scroll and a slow timer because the composer moves when the sidebar,
     * window or the message list changes size.
     */
    function useComposerAnchor() {
      const [anchor, setAnchor] = useState(null);

      useEffect(() => {
        let frame = 0;
        let alive = true;
        let warned = false;

        const measure = () => {
          if (!alive || typeof document === 'undefined') return;
          // The shipped composer card carries `data-composer-card`; its input is a
          // Lexical editor (`[data-composer-input]`, contenteditable div with
          // role="textbox"), not a textarea, so measure the card itself.
          let box = null;
          const card = document.querySelector('[data-composer-card]');
          if (card) box = card.getBoundingClientRect();
          if ((!box || box.width < 200) && document.querySelector('[data-composer-input]')) {
            const input = document.querySelector('[data-composer-input]').getBoundingClientRect();
            box = { left: input.left - 16, bottom: input.bottom + 12, width: input.width + 32 };
          }
          if (!box || box.width < 200) {
            if (!warned) {
              warned = true;
              console.warn('[dsh-model-balances] composer card not found; floating card stays hidden');
            }
            setAnchor(null);
            return;
          }
          const height = window.innerHeight || 0;
          const room = box.left - FLOAT_GAP - 8;
          // A full card needs room; otherwise only the compact glyph's column
          // is reserved (never over the input), and the glyph opens the card as
          // a temporary popover. `compact: true` tells the wrapper to do that.
          const fits = room >= FLOAT_MIN_WIDTH;
          const width = fits ? Math.min(FLOAT_WIDTH, room) : COMPACT_WIDTH;
          const left = fits ? Math.max(8, box.left - width - FLOAT_GAP) : Math.max(8, Math.min(box.left - COMPACT_WIDTH - FLOAT_GAP, (window.innerWidth || 0) - COMPACT_WIDTH - 8));
          const bottom = Math.max(8, height - box.bottom);
          setAnchor((previous) => (
            previous
              && Math.abs(previous.left - left) < 1
              && Math.abs(previous.bottom - bottom) < 1
              && Math.abs(previous.width - width) < 1
              && previous.compact === !fits
              ? previous
              : { left, bottom, width, compact: !fits }
          ));
        };

        const schedule = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(measure);
        };

        schedule();
        window.addEventListener('resize', schedule);
        document.addEventListener('scroll', schedule, true);
        const timer = setInterval(measure, 2000);

        return () => {
          alive = false;
          cancelAnimationFrame(frame);
          window.removeEventListener('resize', schedule);
          document.removeEventListener('scroll', schedule, true);
          clearInterval(timer);
        };
      }, []);

      return anchor;
    }

    function BalanceCell(props) {
      const wide = props.wide !== false;
      const panel = props.variant === 'panel';
      const translate = props.t;
      const ctx = props.ctx;
      const [state, setState] = useState({
        phase: 'loading', rows: [], today: null, burn: new Map(), pricing: null,
        subscriptions: [], relays: [], updatedAt: 0, refreshing: false, topups: [],
      });
      const [expanded, setExpanded] = useState(false);
      const sequence = useRef(0);
      const pricingCache = useRef({ value: null, at: 0 });
      const quotaCache = useRef({ subscriptions: [], relays: [], at: 0 });

      const text = useCallback((key, vars) => {
        let template;
        if (typeof translate === 'function') {
          const remote = translate(key);
          if (typeof remote === 'string' && remote !== key) template = remote;
        }
        if (template == null) {
          const table = DICT[currentLang()] || DICT.en;
          template = typeof table[key] === 'string' ? table[key] : key;
        }
        return interpolate(template, vars);
      }, [translate]);

      const load = useCallback(async (force) => {
        const mine = ++sequence.current;
        if (force) setState((previous) => ({ ...previous, refreshing: true }));
        const now = Date.now();
        const needPricing = force || !pricingCache.current.value || now - pricingCache.current.at > PRICING_REFRESH_MS;
        const needQuotas = force || now - quotaCache.current.at > QUOTA_REFRESH_MS;
        try {
          const [balances, providers, usage, pricing, subs, relays] = await Promise.allSettled([
            requestBalances(),
            requestProviders(ctx),
            requestUsage(),
            needPricing ? requestPricing() : Promise.resolve(pricingCache.current.value),
            needQuotas ? requestSubscriptions() : Promise.resolve({ quotas: quotaCache.current.subscriptions }),
            needQuotas ? requestRelays() : Promise.resolve({ quotas: quotaCache.current.relays }),
          ]);
          if (mine !== sequence.current) return;
          if (balances.status === 'rejected') throw balances.reason;
          const data = balances.value;
          const rows = data && Array.isArray(data.balances) ? data.balances : [];
          const usable = providers.status === 'fulfilled' ? providers.value : [];
          // A missing usage payload only drops spend, estimates and history; the
          // balances above it stay exactly as they were.
          const stats = usage.status === 'fulfilled' && usage.value && typeof usage.value === 'object' ? usage.value : null;
          if (pricing.status === 'fulfilled' && pricing.value && typeof pricing.value === 'object') {
            pricingCache.current = { value: pricing.value, at: now };
          }
          if (needQuotas) {
            quotaCache.current = {
              subscriptions: subs.status === 'fulfilled' && subs.value && Array.isArray(subs.value.quotas) ? subs.value.quotas : [],
              relays: relays.status === 'fulfilled' && relays.value && Array.isArray(relays.value.quotas) ? relays.value.quotas : [],
              at: now,
            };
          }
          const merged = order(mergeProviders(rows, usable));
          const today = stats ? attributeToday(merged, stats) : null;
          const burn = stats ? attributeWindow(merged, stats, ESTIMATE_DAYS) : new Map();
          const lang = currentLang();
          // Top-up detection: only a rise between two successful reads of the
          // same wallet counts. First sightings seed the snapshot silently.
          const detected = detectTopups(readJson(SNAPSHOT_KEY, null), merged, now, text, lang);
          writeJson(SNAPSHOT_KEY, detected.next);
          let topups = readJson(TOPUPS_KEY, []);
          if (!Array.isArray(topups)) topups = [];
          if (detected.events.length > 0) {
            const records = detected.events.map((event) => ({
              key: event.key, name: event.name, delta: event.delta, currency: event.currency, at: event.at,
            }));
            topups = records.concat(topups).slice(0, TOPUP_HISTORY_MAX);
            writeJson(TOPUPS_KEY, topups);
            for (const event of detected.events) {
              try {
                if (store.menus && typeof store.menus.notify === 'function') store.menus.notify(event.text, true);
              } catch (error) {
                // A missing toast never drops the recorded top-up.
              }
            }
          }
          setState({
            phase: 'ready',
            rows: merged,
            today,
            burn,
            pricing: pricingCache.current.value,
            subscriptions: quotaCache.current.subscriptions,
            relays: quotaCache.current.relays,
            updatedAt: now,
            refreshing: false,
            topups,
          });
        } catch (error) {
          if (mine !== sequence.current) return;
          const missing = /^HTTP 404$/.test(String(error && error.message));
          setState((previous) => ({ ...previous, phase: missing ? 'missing' : 'error', refreshing: false }));
        }
      }, [ctx, text]);

      useEffect(() => {
        load(false);
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load(false);
        }, POLL_MS);
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') load(false);
        };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
        return () => {
          clearInterval(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
        };
      }, [load]);

      const refresh = useCallback((event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        load(true);
      }, [load]);

      // The context menu's Refresh and the compact glyph reach the live loader
      // through the module store, since they are rendered outside this component.
      useEffect(() => {
        const handler = () => { load(true); };
        store.refresh = handler;
        return () => {
          if (store.refresh === handler) store.refresh = null;
        };
      }, [load]);

      const lang = currentLang();
      const stamp = state.updatedAt ? clockText(state.updatedAt) : '';

      const spendOf = (row) => {
        const map = state.today && state.today.byRow;
        const value = map && row ? map.get(row) : 0;
        return Number.isFinite(value) && value > 0 ? value : 0;
      };

      /** Days the balance lasts at this wallet's recent burn; null when unknown. */
      const daysOf = (row) => {
        if (!row || row.synthetic || !row.isAvailable || row.totalBalance == null) return null;
        const balanceCny = toCny(row.totalBalance, row.currency, state.pricing);
        if (balanceCny == null || balanceCny <= 0) return null;
        return estimateDays(balanceCny, state.burn.get(row));
      };

      const daysText = (days) => {
        if (days == null) return '';
        if (days < 1) return text('estimateDaysUnder');
        if (days > ESTIMATE_CAP_DAYS) return text('estimateDaysLong', { n: ESTIMATE_CAP_DAYS });
        const shown = days >= 10 ? Math.round(days) : Math.round(days * 10) / 10;
        return text('estimateDays', { n: shown });
      };

      // Today's spend is always CNY: the aggregation reports costs in 元.
      const spendText = (row) => {
        const value = spendOf(row);
        return value > 0 ? text('today', { v: money(value, 'CNY', lang) }) : '';
      };

      /** Low / negative classification in CNY terms; null when the balance is fine or unknown. */
      const levelOf = (row) => {
        if (!row || row.synthetic || !row.isAvailable || row.totalBalance == null) return null;
        const balanceCny = toCny(row.totalBalance, row.currency, state.pricing);
        if (balanceCny == null) return null;
        if (balanceCny < 0) return 'negative';
        if (balanceCny < LOW_BALANCE_CNY) return 'low';
        return null;
      };

      /** Secondary line under one wallet: today's spend, estimated days, CNY equivalent. */
      const sublineOf = (row) => {
        const parts = [];
        const spend = spendOf(row);
        if (spend > 0) parts.push(text('today', { v: money(spend, 'CNY', lang) }));
        const days = daysOf(row);
        if (days != null) parts.push(daysText(days));
        const code = String((row && row.currency) || '').toUpperCase();
        if (row && row.isAvailable && row.totalBalance != null && code && code !== 'CNY' && code !== 'RMB') {
          const cny = toCny(row.totalBalance, row.currency, state.pricing);
          if (cny != null) parts.push(text('cnyEquivalent', { v: money(cny, 'CNY', lang) }));
        }
        return parts.join(' · ');
      };

      const summarize = (row) => {
        const label = walletName(row, text);
        let value;
        if (row && row.synthetic) value = text('unknown');
        else if (row && row.isAvailable && row.totalBalance != null) value = money(row.totalBalance, row.currency, lang);
        else value = reasonFor(row, text) || text('dash');
        const lines = [label + '  ' + value];
        const level = levelOf(row);
        if (level) lines[0] += '  (' + text(level === 'negative' ? 'negativeBalance' : 'lowBalance') + ')';
        const extras = [];
        if (row && !row.synthetic) {
          const topped = row.toppedUpBalance != null ? row.toppedUpBalance : row.topUpBalance;
          if (topped != null) extras.push(text('topup', { v: money(topped, row.currency, lang) }));
          if (row.grantedBalance != null) extras.push(text('granted', { v: money(row.grantedBalance, row.currency, lang) }));
          if (Array.isArray(row.otherBalances)) {
            for (const other of row.otherBalances) {
              if (other && other.totalBalance != null) {
                extras.push(text('otherBalances') + ' ' + money(other.totalBalance, other.currency, lang));
              }
            }
          }
        }
        if (extras.length) lines.push('  ' + extras.join(' · '));
        const sub = sublineOf(row);
        if (sub) lines.push('  ' + sub);
        return lines.join('\n');
      };

      const tooltip = () => {
        const lines = [];
        for (const row of state.rows) lines.push(summarize(row));
        if (state.today && state.today.total > 0) {
          lines.push('');
          lines.push(text('totalToday', { v: money(state.today.total, 'CNY', lang) }));
          if (state.today.residual > 0.0001) {
            lines.push(text('unattributed', { v: money(state.today.residual, 'CNY', lang) }));
          }
        }
        if (state.rows.some((row) => daysOf(row) != null)) lines.push(text('estimateHint'));
        const recent = recentTopups();
        if (recent.length) {
          lines.push('');
          lines.push(text('topupHistory'));
          for (const entry of recent) lines.push('  ' + topupLine(entry));
        }
        if (state.phase === 'missing') lines.push(text('missing'));
        else if (state.phase === 'error') lines.push(text('error'));
        if (!lines.length) lines.push(state.phase === 'loading' ? text('loading') : text('empty'));
        lines.push('');
        lines.push(text('hint'));
        if (stamp) lines.push(text('updated', { time: stamp }));
        return lines.join('\n');
      };

      /** Recent top-ups (last 15 minutes) rendered as compact success lines. */
      const recentTopups = () => {
        const now = Date.now();
        return state.topups.filter((entry) => entry && Number.isFinite(entry.delta) && entry.delta > 0 && now - entry.at < TOPUP_RECENT_MS);
      };
      const topupLine = (entry) => text('topupEvent', { v: money(entry.delta, entry.currency, lang), time: clockText(entry.at) });

      // Keep the copyable summary in the module store for the context menu.
      store.summary = tooltip();

      const heading = h('div', {
        key: 'heading',
        style: {
          display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0,
          justifyContent: panel ? 'flex-end' : 'space-between',
        },
      },
        // The host already renders the section label in the side panel.
        panel ? null : h('span', {
          style: { fontSize: 11, lineHeight: '15px', letterSpacing: 0.2, color: 'var(--dsw-alias-label-tertiary, #999)' },
        }, text('title')),
        h('span', {
          style: { fontSize: 11, lineHeight: '15px', color: 'var(--dsw-alias-label-tertiary, #999)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
        }, state.refreshing ? text('refreshing') : stamp ? text('updated', { time: stamp }) : ''));

      const summary = state.today && state.today.total > 0
        ? h('div', {
          key: 'total',
          style: { fontSize: 11, lineHeight: '15px', color: 'var(--dsw-alias-label-tertiary, #999)', fontVariantNumeric: 'tabular-nums' },
        }, text('headerSpend', { v: money(state.today.total, 'CNY', lang), time: stamp }))
        : null;

      const notices = [];
      const negativeNames = [];
      const lowNames = [];
      for (const row of state.rows) {
        const level = levelOf(row);
        if (level === 'negative') negativeNames.push(walletName(row, text));
        else if (level === 'low') lowNames.push(walletName(row, text));
      }
      if (negativeNames.length) {
        notices.push(h('div', {
          key: 'alert-negative',
          style: { fontSize: 11, lineHeight: '15px', fontWeight: 600, color: 'var(--dsw-alias-state-error-primary, #d92d20)', overflow: 'hidden', textOverflow: 'ellipsis' },
        }, text('alertNegative', { names: negativeNames.join('、') })));
      }
      if (lowNames.length) {
        notices.push(h('div', {
          key: 'alert-low',
          style: { fontSize: 11, lineHeight: '15px', fontWeight: 600, color: 'var(--dsw-alias-state-warn-primary, #d97706)', overflow: 'hidden', textOverflow: 'ellipsis' },
        }, text('alertLow', { names: lowNames.join('、') })));
      }
      for (const entry of recentTopups().slice(0, 3)) {
        notices.push(h('div', {
          key: 'topup:' + entry.at + ':' + entry.key,
          style: { fontSize: 11, lineHeight: '15px', color: 'var(--dsw-alias-state-success-primary, #16a34a)', overflow: 'hidden', textOverflow: 'ellipsis' },
        }, topupLine(entry)));
      }

      const available = state.rows.filter((row) => row && (
        row.synthetic ? true : row.isAvailable && row.totalBalance != null
      ));
      const visible = expanded ? available : available.slice(0, MAX_ROWS);
      const hidden = available.length - visible.length;
      const rows = [];

      if (state.phase === 'error' || state.phase === 'missing') {
        const missing = state.phase === 'missing';
        rows.push(h('div', {
          key: state.phase,
          style: {
            color: missing
              ? 'var(--dsw-alias-label-tertiary, #999)'
              : 'var(--dsw-alias-state-error-primary, #c0392b)',
          },
        }, text(missing ? 'missing' : 'error')));
      } else if (!visible.length) {
        rows.push(h('div', { key: 'empty', style: { color: 'var(--dsw-alias-label-tertiary, #999)' } },
          state.phase === 'loading' ? text('loading') : text('none')));
      } else {
        // One wallet occupies two text lines: name + balance on top, today's spend
        // and the estimated days left (small, right-aligned under the balance)
        // below. Keeping the secondary figures off the first line is what leaves
        // the provider name its full width.
        const walletRow = (key, title, label, value, sub, color) => h('div', {
          key,
          title,
          style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
        },
          h('div', {
            style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, minWidth: 0 },
          },
            label,
            h('span', {
              style: color == null
                ? { flex: '0 0 auto', color: 'var(--dsw-alias-label-tertiary, #999)' }
                : {
                  flex: '0 0 auto', fontVariantNumeric: 'tabular-nums', fontWeight: 600,
                  color,
                },
            }, value)),
          sub
            ? h('div', {
              style: {
                textAlign: 'right', fontSize: 11, lineHeight: '14px',
                fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-tertiary, #999)',
              },
            }, sub)
            : null);

        for (const row of visible) {
          if (row.synthetic) {
            const label = row.displayName || row.provider || '?';
            const spend = spendText(row);
            rows.push(walletRow(
              'provider:' + String(row.provider || ''),
              [label, text('unknown'), spend].filter(Boolean).join('\n'),
              h('span', {
                style: {
                  color: 'var(--dsw-alias-label-secondary, #666)',
                  overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0,
                },
              }, label),
              text('unknown'),
              spend,
              null,
            ));
            continue;
          }
          const level = levelOf(row);
          const valueColor = level === 'negative'
            ? 'var(--dsw-alias-state-error-primary, #d92d20)'
            : level === 'low'
              ? 'var(--dsw-alias-state-warn-primary, #d97706)'
              : row.isAvailable && row.totalBalance != null
                ? 'var(--dsw-alias-label-primary, #111)'
                : 'var(--dsw-alias-label-tertiary, #999)';
          const value = row.isAvailable && row.totalBalance != null
            ? money(row.totalBalance, row.currency, lang)
            : reasonFor(row, text) || text('dash');
          rows.push(walletRow(
            String(row.provider || '') + ':' + String(row.walletKind || ''),
            [row.displayName || '', walletName(row, text), value, sublineOf(row)].filter(Boolean).join('\n'),
            h('span', {
              style: {
                color: 'var(--dsw-alias-label-secondary, #666)',
                overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0,
              },
            }, [
              row.displayName || row.provider || '?',
              row.walletKind
                ? h('span', { style: { marginLeft: 4, opacity: 0.6 } }, walletLabel(row.walletKind, text))
                : null,
            ]),
            value,
            sublineOf(row),
            valueColor,
          ));
        }
      }

      if (available.length > MAX_ROWS) {
        rows.push(h('button', {
          key: 'toggle',
          type: 'button',
          onClick: (event) => {
            event.stopPropagation();
            event.preventDefault();
            setExpanded((previous) => !previous);
          },
          onPointerDown: (event) => { event.stopPropagation(); },
          style: {
            alignSelf: 'flex-start', padding: 0, border: 'none', background: 'transparent',
            color: 'var(--dsw-alias-label-tertiary, #999)', font: 'inherit', fontSize: 11, lineHeight: '15px',
            cursor: 'pointer',
          },
        }, expanded ? text('collapse') : text('expandMore', { n: available.length - MAX_ROWS })));
      }

      // --- optional quota panels: subscription plans and relay sites ---
      const quotaValue = (win) => {
        const percent = Number(win && win.remainingPercent);
        if (Number.isFinite(percent)) return Math.max(0, Math.min(100, Math.round(percent))) + '%';
        const remaining = Number(win && win.remaining);
        if (Number.isFinite(remaining)) return money(remaining, '', lang).trim();
        return text('dash');
      };
      const quotaLines = (windows) => {
        if (!Array.isArray(windows)) return [];
        return windows.filter((win) => win && typeof win === 'object').map((win) => {
          const kindKey = win.kind === 'session' ? 'quotaSession'
            : win.kind === 'weekly' ? 'quotaWeekly'
              : win.kind === 'monthly' ? 'quotaMonthly'
                : win.kind === 'billing' ? 'quotaBilling' : 'quotaBilling';
          const remaining = text('quotaRemaining', { kind: text(kindKey), v: quotaValue(win) });
          const reset = resetText(win.resetsAt);
          return reset ? remaining + ' · ' + text('quotaReset', { time: reset }) : remaining;
        });
      };
      const quotaRow = (key, title, label, lines) => h('div', {
        key, title: [title, ...lines].join('\n'),
        style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
      },
        h('div', {
          style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, minWidth: 0 },
        },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary, #666)', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 } }, label),
          h('span', { style: { flex: '0 0 auto', color: 'var(--dsw-alias-label-tertiary, #999)', fontSize: 11, lineHeight: '15px' } }, lines[0] || '')),
        lines.slice(1).map((line, index) => h('div', {
          key: index, style: { textAlign: 'right', fontSize: 11, lineHeight: '14px', color: 'var(--dsw-alias-label-tertiary, #999)' },
        }, line)));

      const sections = [];
      const subscriptionRows = state.subscriptions.filter((q) => q && Array.isArray(q.windows) && q.windows.length > 0);
      if (subscriptionRows.length) {
        sections.push(h('div', {
          key: 'subs-head', style: { marginTop: 4, fontSize: 11, lineHeight: '15px', letterSpacing: 0.2, color: 'var(--dsw-alias-label-tertiary, #999)' },
        }, text('subscriptions')));
        for (const quota of subscriptionRows.slice(0, MAX_QUOTA_ROWS)) {
          const lines = quotaLines(quota.windows);
          const label = [quota.displayName || quota.provider, quota.plan].filter(Boolean).join(' · ');
          sections.push(quotaRow('sub:' + String(quota.provider || '') + ':' + String(quota.origin || ''), label, label, lines));
        }
        if (subscriptionRows.length > MAX_QUOTA_ROWS) {
          sections.push(h('div', { key: 'subs-more', style: { fontSize: 11, lineHeight: '15px', color: 'var(--dsw-alias-label-tertiary, #999)' } }, text('moreQuotas', { n: subscriptionRows.length - MAX_QUOTA_ROWS })));
        }
      }
      const relayRows = state.relays.filter((q) => q && ((q.balance != null && Number.isFinite(Number(q.balance))) || (Array.isArray(q.windows) && q.windows.length > 0)));
      if (relayRows.length) {
        sections.push(h('div', {
          key: 'relays-head', style: { marginTop: 4, fontSize: 11, lineHeight: '15px', letterSpacing: 0.2, color: 'var(--dsw-alias-label-tertiary, #999)' },
        }, text('relays')));
        for (const quota of relayRows.slice(0, MAX_QUOTA_ROWS)) {
          const lines = [];
          if (quota.balance != null && Number.isFinite(Number(quota.balance))) {
            const value = Number(quota.balance).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            lines.push(text('relayBalance', { v: value }));
          }
          for (const line of quotaLines(quota.windows)) lines.push(line);
          const label = quota.displayName || quota.route || quota.origin || '?';
          sections.push(quotaRow('relay:' + String(quota.route || '') + ':' + String(quota.origin || ''), label, label, lines));
        }
        if (relayRows.length > MAX_QUOTA_ROWS) {
          sections.push(h('div', { key: 'relays-more', style: { fontSize: 11, lineHeight: '15px', color: 'var(--dsw-alias-label-tertiary, #999)' } }, text('moreQuotas', { n: relayRows.length - MAX_QUOTA_ROWS })));
        }
      }

      const content = [];
      if (available.length) content.push(heading);
      if (summary) content.push(summary);
      for (const notice of notices) content.push(notice);
      content.push(h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } }, rows));
      for (const section of sections) content.push(section);

      const menuHandlers = props.menuHandlers || {};
      const rootStyle = panel
        ? {
          boxSizing: 'border-box', width: '100%', minWidth: 0,
          display: 'flex', flexDirection: 'column', gap: 4,
          padding: '2px 4px 0', borderRadius: 0, cursor: 'pointer', userSelect: 'none',
          background: 'transparent', border: 'none', boxShadow: 'none',
          fontSize: 13, lineHeight: '19px', whiteSpace: 'normal', overflow: 'visible',
        }
        : {
          boxSizing: 'border-box', width: '100%', minWidth: 0,
          display: 'flex', flexDirection: 'column', gap: 4,
          padding: '10px 12px', borderRadius: 12, cursor: 'pointer', userSelect: 'none',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06))',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.12)',
          maxHeight: 'min(320px, 45vh)', overflowY: 'auto', overflowX: 'hidden',
          fontSize: 13, lineHeight: '19px', whiteSpace: 'nowrap',
        };

      return h('div', {
        'data-dsh-model-balances': panel ? 'panel' : 'card',
        role: 'group',
        'aria-label': text('title'),
        title: tooltip(),
        tabIndex: menuHandlers.tabIndex,
        onContextMenu: menuHandlers.onContextMenu,
        onKeyDown: menuHandlers.onKeyDown,
        onClick: refresh,
        style: rootStyle,
      }, content);
    }

    /**
     * Viewport-fixed wrapper. It lives in the frame-wide overlay because the
     * docked composer clips fixed children. Placement is one of:
     *  - `float`: docked left of the composer, draggable anywhere, double-click
     *    returns to the dock. When there is no room for the full card (narrow
     *    window), a 36px ¥ glyph stays at the same spot and opens the card as a
     *    temporary popover instead of hiding it entirely.
     *  - `panel`: a section in the session side panel (see SideBalances); the
     *    floating layer then renders nothing.
     */
    function BalanceFloat(props) {
      const anchor = useComposerAnchor();
      const [placement, setPlacementState] = usePlacement();
      const [position, setPosition] = useState(readStoredPosition);
      const [dragging, setDragging] = useState(false);
      const [dockedTop, setDockedTop] = useState(null);
      const [compactOpen, setCompactOpen] = useState(false);
      const box = useRef(null);
      const compactRef = useRef(null);
      const popoverRef = useRef(null);
      const drag = useRef(null);
      const suppressClick = useRef(false);
      const width = anchor ? anchor.width : Math.min(FLOAT_WIDTH, (window.innerWidth || FLOAT_WIDTH) - 16);
      const compact = !position && (!anchor || anchor.compact === true);
      const shownPlacement = placement === 'float' ? 'float' : 'panel';

      useEffect(() => {
        if (placement === 'panel') setCompactOpen(false);
      }, [placement]);

      // Dismiss the compact popover on an outside press or Escape.
      useEffect(() => {
        if (!compactOpen) return undefined;
        const onDown = (event) => {
          const target = event.target;
          if (target && typeof target.closest === 'function' && target.closest('[data-dsh-model-balances]')) return;
          setCompactOpen(false);
        };
        const onKey = (event) => { if (event.key === 'Escape') setCompactOpen(false); };
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown, true);
          document.removeEventListener('keydown', onKey);
        };
      }, [compactOpen]);

      // The docked anchor is expressed as `bottom`; a dragged position needs a
      // `top`, so measure the card once it has a height.
      useEffect(() => {
        if (!anchor || position) return undefined;
        let alive = true;
        const measure = () => {
          const node = box.current;
          if (!alive || !node) return;
          const height = node.getBoundingClientRect().height;
          if (!height) return;
          const top = Math.max(8, (window.innerHeight || 0) - anchor.bottom - height);
          setDockedTop((previous) => (previous != null && Math.abs(previous - top) < 1 ? previous : top));
        };
        measure();
        const timer = setInterval(measure, 1500);
        window.addEventListener('resize', measure);
        return () => {
          alive = false;
          clearInterval(timer);
          window.removeEventListener('resize', measure);
        };
      }, [anchor, position]);

      // Keep a dragged card inside the window when it grows or shrinks.
      useEffect(() => {
        if (!position) return undefined;
        const fit = () => {
          const node = box.current;
          const height = node ? node.getBoundingClientRect().height : 0;
          const maxLeft = Math.max(8, (window.innerWidth || 0) - width - 8);
          const maxTop = Math.max(8, (window.innerHeight || 0) - height - 8);
          setPosition((previous) => {
            if (!previous) return previous;
            const left = clamp(previous.left, 8, maxLeft);
            const top = clamp(previous.top, 8, maxTop);
            return left === previous.left && top === previous.top ? previous : { left, top };
          });
        };
        fit();
        // The card has no height on first paint; re-fit once it does.
        const frame = requestAnimationFrame(fit);
        window.addEventListener('resize', fit);
        return () => {
          cancelAnimationFrame(frame);
          window.removeEventListener('resize', fit);
        };
      }, [position, width]);

      const beginDrag = (event) => {
        if (event.button != null && event.button !== 0) return;
        const node = box.current;
        if (!node) return;
        // A stale suppression flag would swallow this gesture's click.
        suppressClick.current = false;
        const rect = node.getBoundingClientRect();
        drag.current = {
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
          startX: event.clientX,
          startY: event.clientY,
          moved: false,
          pointerId: event.pointerId,
        };
        try {
          node.setPointerCapture(event.pointerId);
        } catch (error) {
          // Pointer capture is best-effort; the window listeners still work.
        }
        setDragging(true);
        event.preventDefault();
      };

      const moveDrag = (event) => {
        const current = drag.current;
        const node = box.current;
        if (!current || !node) return;
        if (!current.moved) {
          if (Math.abs(event.clientX - current.startX) < 3 && Math.abs(event.clientY - current.startY) < 3) return;
          current.moved = true;
          setDockedTop(null);
        }
        const rect = node.getBoundingClientRect();
        const maxLeft = Math.max(8, (window.innerWidth || 0) - rect.width - 8);
        const maxTop = Math.max(8, (window.innerHeight || 0) - rect.height - 8);
        setPosition({
          left: clamp(event.clientX - current.offsetX, 8, maxLeft),
          top: clamp(event.clientY - current.offsetY, 8, maxTop),
        });
        event.preventDefault();
      };

      const endDrag = (event) => {
        const current = drag.current;
        if (!current) return;
        drag.current = null;
        setDragging(false);
        const node = box.current;
        try {
          if (node && current.pointerId != null) node.releasePointerCapture(current.pointerId);
        } catch (error) {
          // Capture may already be released.
        }
        if (current.moved) {
          suppressClick.current = true;
          if (node) {
            const rect = node.getBoundingClientRect();
            storePosition({ left: rect.left, top: rect.top });
          }
        } else if (event.type === 'pointerup') {
          // A plain click still refreshes through the card's own onClick.
        }
      };

      // Swallow the click that follows a drag, and the second click of a
      // double-click (double-click re-docks instead of refreshing twice).
      const handleClickCapture = (event) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          event.stopPropagation();
          event.preventDefault();
          return;
        }
        if (event.detail > 1) {
          event.stopPropagation();
          event.preventDefault();
        }
      };

      const resetPosition = (event) => {
        event.stopPropagation();
        event.preventDefault();
        storePosition(null);
        setPosition(null);
        setDockedTop(null);
        setCompactOpen(false);
      };

      // --- context menu bindings -------------------------------------------
      const bindings = typeof props.useContextMenu === 'function' ? props.useContextMenu() : null;
      const target = { kind: MENU_TARGET, value: { from: shownPlacement } };
      const trigger = bindings && typeof bindings.getTriggerProps === 'function'
        ? bindings.getTriggerProps(target, {})
        : {};

      if (shownPlacement === 'panel') return null;

      // --- compact glyph (no room for the full card) ------------------------
      if (compact) {
        if (!anchor) return null;
        const glyphLeft = anchor.left;
        const glyphTop = Math.max(8, (window.innerHeight || 0) - anchor.bottom - COMPACT_WIDTH);
        const openPopover = (event) => {
          if (event && event.button != null && event.button !== 0) return;
          setCompactOpen((previous) => !previous);
        };
        return h(React.Fragment, null,
          h('div', {
            'data-dsh-model-balances': 'compact',
            ref: compactRef,
            role: 'button',
            tabIndex: 0,
            title: fallback('hint'),
            'aria-label': fallback('title'),
            'aria-expanded': compactOpen,
            onClick: openPopover,
            onContextMenu: trigger.onContextMenu,
            onKeyDown: (event) => {
              if (trigger.onKeyDown) trigger.onKeyDown(event);
              if (event.defaultPrevented) return;
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPopover(event); }
            },
            style: {
              position: 'fixed', left: glyphLeft, top: glyphTop, width: COMPACT_WIDTH, height: COMPACT_WIDTH,
              zIndex: 60, pointerEvents: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center',
              borderRadius: 10, cursor: 'pointer', userSelect: 'none',
              border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1))',
              background: 'var(--dsw-alias-bg-layer-1, #fff)',
              boxShadow: '0 6px 18px rgba(0, 0, 0, 0.14)',
              color: 'var(--dsw-alias-label-secondary, #666)', fontSize: 15, fontWeight: 700,
            },
          }, '¥'),
          compactOpen
            ? h('div', {
              ref: popoverRef,
              style: {
                position: 'fixed', left: clamp(glyphLeft, 8, Math.max(8, (window.innerWidth || 0) - FLOAT_WIDTH - 8)),
                bottom: Math.max(8, (window.innerHeight || 0) - glyphTop + 8),
                width: FLOAT_WIDTH, zIndex: 61, pointerEvents: 'auto',
              },
            }, h(BalanceCell, { wide: true, t: props.t, ctx: props.ctx, menuHandlers: trigger }))
            : null);
      }

      const style = {
        position: 'fixed',
        left: position ? position.left : anchor.left,
        width,
        zIndex: 60,
        pointerEvents: 'auto',
        cursor: dragging ? 'grabbing' : 'grab',
        touchAction: 'none',
        userSelect: 'none',
      };
      if (position) style.top = position.top;
      else if (dockedTop != null) style.top = dockedTop;
      else style.bottom = anchor.bottom;

      return h('div', {
        'data-dsh-model-balances': 'float',
        ref: box,
        style,
        onPointerDown: beginDrag,
        onPointerMove: moveDrag,
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        onClickCapture: handleClickCapture,
        onDoubleClick: resetPosition,
      }, h(BalanceCell, { wide: true, t: props.t, ctx: props.ctx, menuHandlers: trigger }));
    }

    /**
     * The same balance cell as a section of the host's session side panel.
     * Rendered only while the placement is `panel`; otherwise it renders
     * nothing and the host hides the empty section.
     */
    function SideBalances(props) {
      const [placement] = usePlacement();
      const bindings = typeof props.useContextMenu === 'function' ? props.useContextMenu() : null;
      const trigger = bindings && typeof bindings.getTriggerProps === 'function'
        ? bindings.getTriggerProps({ kind: MENU_TARGET, value: { from: 'panel' } }, {})
        : {};
      if (placement !== 'panel') return null;
      return h(BalanceCell, { wide: true, variant: 'panel', t: props.t, ctx: props.ctx, menuHandlers: trigger });
    }

    /**
     * Move between the floating card and the session side panel. Persists the
     * choice and confirms with the host's shared toast (with Undo). `dock`
     * forgets a dragged position and returns the card to the composer's left.
     */
    function setPlacement(next, options) {
      const value = next === 'panel' ? 'panel' : 'float';
      if (value === 'float' && options && options.dock) storePosition(null);
      try {
        if (typeof localStorage !== 'undefined') {
          if (value === 'panel') localStorage.setItem(PLACEMENT_KEY, 'panel');
          else localStorage.removeItem(PLACEMENT_KEY);
        }
      } catch (error) {
        // Persistence is optional; the in-page event below still applies the move.
      }
      // Storage events only fire in other documents; notify this page's cells.
      try {
        window.dispatchEvent(new CustomEvent('dsh-model-balances:placement', { detail: value }));
      } catch (error) {
        // CustomEvent unavailable in a minimal host: cells still re-read on next render.
      }
    }

    function movePlacement(next) {
      const previous = readPlacement();
      if (previous === next) return;
      setPlacement(next);
      const menus = store.menus;
      if (!menus || typeof menus.notify !== 'function') return;
      const message = next === 'panel' ? fallback('movedPanel') : fallback('movedFloat');
      try {
        menus.notify(message, true, {
          label: fallback('undo'),
          run: () => { movePlacement(previous); },
          failureLabel: fallback('moveFailed'),
        });
      } catch (error) {
        // A missing toast renderer never undoes the move itself.
      }
    }

    function copySummary() {
      const summary = store.summary || '';
      const menus = store.menus;
      const done = (ok) => {
        try {
          if (menus && typeof menus.notify === 'function') menus.notify(fallback(ok ? 'copied' : 'copyFailed'), ok);
        } catch (error) {
          // Feedback is best-effort.
        }
      };
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(summary).then(() => done(true), () => done(false));
          return;
        }
        const area = document.createElement('textarea');
        area.value = summary;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand && document.execCommand('copy');
        document.body.removeChild(area);
        done(!!ok);
      } catch (error) {
        done(false);
      }
    }

    /** Actions for the balances-owned right-click target. */
    function resolveMenu(value) {
      const from = value && value.from;
      if (from !== 'float' && from !== 'panel') return [];
      const actions = [];
      if (from === 'panel') {
        actions.push({ id: 'to-float', label: fallback('menuFloat'), run: () => { movePlacement('float'); } });
      } else {
        actions.push({ id: 'to-dock', label: fallback('menuDock'), run: () => { setPlacement('float', { dock: true }); } });
        actions.push({ id: 'to-panel', label: fallback('menuPanel'), run: () => { movePlacement('panel'); } });
      }
      actions.push({ id: 'refresh', label: fallback('refresh'), run: () => { if (typeof store.refresh === 'function') store.refresh(); } });
      actions.push({ id: 'copy', label: fallback('menuCopy'), run: () => { copySummary(); } });
      return actions;
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        try {
          if (ctx.locale && typeof ctx.locale.register === 'function') {
            const register = () => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en });
            if (typeof ctx.effect === 'function') ctx.effect(register, NS + ':dictionary');
            else register();
          }
        } catch (error) {
          // A missing dictionary only degrades the label, never the card.
        }

        // Right-click menu: a balances-owned target family, injected optionally
        // so hosts without the context-menu service keep the plain card.
        const attachMenus = (menus) => {
          if (!menus || typeof menus.register !== 'function') return undefined;
          store.menus = menus;
          let unregister = null;
          try {
            unregister = menus.register({
              id: MENU_ID,
              target: MENU_TARGET,
              order: 0,
              resolve: (value) => resolveMenu(value),
            });
          } catch (error) {
            if (store.menus === menus) store.menus = null;
            return undefined;
          }
          return () => {
            if (store.menus === menus) store.menus = null;
            if (typeof unregister === 'function') unregister();
          };
        };
        try {
          if (typeof ctx.inject === 'function') {
            ctx.inject(['contextMenus'], (sub) => {
              const release = attachMenus(sub.contextMenus);
              if (release && typeof sub.effect === 'function') {
                sub.effect(() => release, NS + ':context-menu');
              } else if (release && typeof ctx.effect === 'function') {
                ctx.effect(() => release, NS + ':context-menu');
              }
            });
          } else if (ctx.contextMenus) {
            const release = attachMenus(ctx.contextMenus);
            if (release && typeof ctx.effect === 'function') ctx.effect(() => release, NS + ':context-menu');
          }
        } catch (error) {
          // Without the menu service the card still works.
        }

        // The card lives in the frame-wide overlay, pinned left of the composer
        // (or wherever it was dragged). That frees `sidebar.footer.action` for
        // the plugins that own it.
        try {
          ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: 'model-balances.floating',
            order: 110,
            locale: NS,
            label: () => fallback('title'),
          }, (props) => h(BalanceFloat, { t: props.t, ctx, useContextMenu: props.useContextMenu })));
        } catch (error) {
          // Overlay unavailable: the side-panel section below may still register.
        }

        // Optional side-panel section; its own id and an order after the shipped
        // sections keep Environment, dsh-context and sysline untouched.
        try {
          ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
            name: 'conversation.session.panel.section',
            id: 'model-balances',
            order: 30,
            locale: NS,
            label: () => fallback('title'),
          }, (props) => h(SideBalances, { t: props.t, ctx, useContextMenu: props.useContextMenu })));
        } catch (error) {
          // No side panel on this host: the floating card remains.
        }
      },
    };
  },
});
