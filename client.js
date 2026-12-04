/**
 * dsh-model-balances — browser half.
 *
 * A compact balance list floating at the left edge of the composer
 * (`shell.overlay`, pinned by runtime measurement of the composer card).
 * One row per wallet: the DeepSeek account wallet and the API-key wallet are two
 * separate rows, and every other configured provider with a readable balance
 * follows. Data comes from two anonymous, loopback-guarded routes of the
 * usage-billing plugin: `/api/billing/balance` (the remaining balance, cached
 * 5 minutes) and `/api/billing/usage-stats` (today's spend per route). Each row
 * therefore shows `name  today ¥x.xx  ¥remaining`.
 *
 * Spend attribution cannot rely on the balance rows' own route claims: the
 * DeepSeek api-key and account rows both report `sourceRoute: "deepseek"`, and
 * the account row reports no attributed route at all. So today's cost is read
 * from the model×day×site dimension and re-bucketed with the harness's
 * `<route>` / `<route>-official` (api key) and `<route>-account` (account
 * wallet) split. Sites no wallet claims are reported as a residual in the
 * tooltip rather than dropped.
 *
 * Providers that are registered but expose no balance are still listed, so the
 * card mirrors what is actually usable: a provider without a readable balance
 * says "quota unknown" instead of inventing a number.
 *
 * Behaviour: poll every 30s, refresh on click and when the tab becomes visible
 * again, never invent numbers (unavailable wallets render as "—" with the reason
 * in the tooltip). Narrow (collapsed) sidebar keeps a single glyph whose tooltip
 * lists every wallet.
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-balances',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'dsh-model-balances';
    const BALANCE_PATH = '/api/billing/balance';
    const USAGE_PATH = '/api/billing/usage-stats';
    const POLL_MS = 30 * 1000;
    const MAX_ROWS = 5;
    const FLOAT_WIDTH = 268;
    const FLOAT_GAP = 12;
    const FLOAT_MIN_WIDTH = 180;
    const POSITION_KEY = 'dsh-model-balances:position:v1';

    const DICT = {
      zh: {
        title: '余额',
        dash: '—',
        empty: '暂无余额数据',
        none: '暂无可显示的余额',
        error: '余额获取失败 · 点击重试',
        missing: '需先安装 usage-billing 插件',
        loading: '载入中…',
        more: '还有 {n} 项',
        account: '账号',
        api: 'Key',
        signedOut: '未登录',
        notConfigured: '未配置',
        unavailable: '不可用',
        unknown: '额度未知',
        updated: '更新于 {time}',
        hint: '拖动可移到窗口任意位置 · 双击回到输入框左侧 · 点击刷新',
        topup: '充值 {v}',
        granted: '赠金 {v}',
        today: '今日 {v}',
        totalToday: '今日合计 {v}',
        unattributed: '未归属 {v}',
      },
      en: {
        title: 'Balance',
        dash: '—',
        empty: 'No balance data',
        none: 'No balance to show',
        error: 'Failed to load balances · click to retry',
        missing: 'Install the usage-billing plugin first',
        loading: 'Loading…',
        more: '{n} more',
        account: 'Account',
        api: 'API key',
        signedOut: 'Signed out',
        notConfigured: 'Not configured',
        unavailable: 'Unavailable',
        unknown: 'Quota unknown',
        updated: 'Updated {time}',
        hint: 'Drag to move it anywhere · double-click to dock left of the composer · click to refresh',
        topup: 'Top-up {v}',
        granted: 'Granted {v}',
        today: 'Today {v}',
        totalToday: 'Today total {v}',
        unattributed: 'Unattributed {v}',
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
      const body = Number.isFinite(value)
        ? value.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : '—';
      return currencySymbol(currency) + body;
    }

    function walletLabel(walletKind, text) {
      if (walletKind === 'account') return text('account');
      if (walletKind === 'api' || walletKind === 'api-key') return text('api');
      return '';
    }

    function reasonFor(row, text) {
      if (!row || row.isAvailable) return '';
      if (row.error === 'signed-out') return text('signedOut');
      if (row.error === 'no-service' || row.error === 'no-metadata') return text('unavailable');
      return text('notConfigured');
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
     * Daily spend per route, served by the same aggregation the billing
     * dashboard reads. The payload is heavy but the host keeps a
     * stale-while-revalidate cache, so a 30s poll is cheap.
     */
    async function requestUsage(signal) {
      const response = await fetch(USAGE_PATH, { cache: 'no-store', signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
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
    function attributeToday(rows, stats) {
      const result = { day: '', byRow: new Map(), residual: 0, total: 0 };
      const dimension = stats && stats.byDayModelsSite;
      if (!dimension || typeof dimension !== 'object') return result;
      const day = dayKey(stats);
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
          // No room left of the composer (narrow window): hide instead of
          // covering the input.
          if (room < FLOAT_MIN_WIDTH) {
            setAnchor(null);
            return;
          }
          const width = Math.min(FLOAT_WIDTH, room);
          const left = Math.max(8, box.left - width - FLOAT_GAP);
          const bottom = Math.max(8, height - box.bottom);
          setAnchor((previous) => (
            previous
              && Math.abs(previous.left - left) < 1
              && Math.abs(previous.bottom - bottom) < 1
              && Math.abs(previous.width - width) < 1
              ? previous
              : { left, bottom, width }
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
      const translate = props.t;
      const ctx = props.ctx;
      const [state, setState] = useState({ phase: 'loading', rows: [], today: null, updatedAt: 0 });
      const sequence = useRef(0);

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

      const load = useCallback(async () => {
        const mine = ++sequence.current;
        try {
          const [balances, providers, usage] = await Promise.allSettled([
            requestBalances(), requestProviders(ctx), requestUsage(),
          ]);
          if (mine !== sequence.current) return;
          if (balances.status === 'rejected') throw balances.reason;
          const data = balances.value;
          const rows = data && Array.isArray(data.balances) ? data.balances : [];
          const usable = providers.status === 'fulfilled' ? providers.value : [];
          // A missing usage payload only drops the spend column; the balances
          // above it stay exactly as they were.
          const stats = usage.status === 'fulfilled' ? usage.value : null;
          const merged = order(mergeProviders(rows, usable));
          const today = stats ? attributeToday(merged, stats) : null;
          setState({ phase: 'ready', rows: merged, today, updatedAt: Date.now() });
        } catch (error) {
          if (mine !== sequence.current) return;
          const missing = /^HTTP 404$/.test(String(error && error.message));
          setState((previous) => ({ ...previous, phase: missing ? 'missing' : 'error' }));
        }
      }, [ctx]);

      useEffect(() => {
        load();
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load();
        }, POLL_MS);
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') load();
        };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
        return () => {
          clearInterval(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
        };
      }, [load]);

      const refresh = useCallback((event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        load();
      }, [load]);

      const stamp = state.updatedAt
        ? new Date(state.updatedAt).toLocaleTimeString(currentLang() === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' })
        : '';

      const lang = currentLang();

      const spendOf = (row) => {
        const map = state.today && state.today.byRow;
        const value = map && row ? map.get(row) : 0;
        return Number.isFinite(value) && value > 0 ? value : 0;
      };

      // Today's spend is always CNY: the aggregation reports costs in 元.
      const spendText = (row) => {
        const value = spendOf(row);
        return value > 0 ? text('today', { v: money(value, 'CNY', lang) }) : '';
      };

      const summarize = (row) => {
        const label = [row && row.displayName, walletLabel(row && row.walletKind, text)].filter(Boolean).join(' · ');
        let value;
        if (row && row.synthetic) value = text('unknown');
        else if (row && row.isAvailable && row.totalBalance != null) value = money(row.totalBalance, row.currency, lang);
        else value = reasonFor(row, text) || text('dash');
        return [label + '  ' + value, spendText(row)].filter(Boolean).join('  ');
      };

      const tooltip = () => {
        const lines = state.rows.map(summarize);
        if (state.today && state.today.total > 0) {
          lines.push('');
          lines.push(text('totalToday', { v: money(state.today.total, 'CNY', lang) }));
          if (state.today.residual > 0.0001) {
            lines.push(text('unattributed', { v: money(state.today.residual, 'CNY', lang) }));
          }
        }
        if (state.phase === 'missing') lines.push(text('missing'));
        else if (state.phase === 'error') lines.push(text('error'));
        if (!lines.length) lines.push(state.phase === 'loading' ? text('loading') : text('empty'));
        lines.push('');
        lines.push(text('hint'));
        if (stamp) lines.push(text('updated', { time: stamp }));
        return lines.join('\n');
      };

      if (!wide) {
        return h('button', {
          type: 'button',
          title: tooltip(),
          onClick: refresh,
          style: {
            width: 36, height: 36, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
            border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))', borderRadius: 8,
            background: 'transparent', color: 'var(--dsw-alias-label-secondary, #666)',
            cursor: 'pointer', fontSize: 12, fontWeight: 600,
          },
        }, '¥');
      }

      const available = state.rows.filter((row) => row && (
        row.synthetic ? true : row.isAvailable && row.totalBalance != null
      ));
      const visible = available.slice(0, MAX_ROWS);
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
        // (small, right-aligned under the balance) below. Keeping the spend off the
        // first line is what leaves the provider name its full width.
        const walletRow = (key, title, label, value, spend, muted) => h('div', {
          key,
          title,
          style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
        },
          h('div', {
            style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, minWidth: 0 },
          },
            label,
            h('span', {
              style: muted
                ? { flex: '0 0 auto', color: 'var(--dsw-alias-label-tertiary, #999)' }
                : {
                  flex: '0 0 auto', fontVariantNumeric: 'tabular-nums', fontWeight: 600,
                  color: 'var(--dsw-alias-label-primary, #111)',
                },
            }, value)),
          spend
            ? h('div', {
              style: {
                textAlign: 'right', fontSize: 11, lineHeight: '14px',
                fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-tertiary, #999)',
              },
            }, spend)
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
              true,
            ));
            continue;
          }
          const detail = [];
          if (row.walletKind) detail.push(walletLabel(row.walletKind, text));
          if (row.topUpBalance != null) detail.push(text('topup', { v: money(row.topUpBalance, row.currency, lang) }));
          if (row.grantedBalance != null) detail.push(text('granted', { v: money(row.grantedBalance, row.currency, lang) }));
          const spend = spendText(row);
          rows.push(walletRow(
            String(row.provider || '') + ':' + String(row.walletKind || ''),
            [row.displayName || '', detail.filter(Boolean).join(' · '), spend].filter(Boolean).join('\n'),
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
            money(row.totalBalance, row.currency, lang),
            spend,
          ));
        }
        if (hidden > 0) {
          rows.push(h('div', { key: 'more', style: { color: 'var(--dsw-alias-label-tertiary, #999)' } }, text('more', { n: hidden })));
        }
      }

      if (available.length) {
        rows.unshift(h('div', {
          key: 'heading',
          style: { fontSize: 11, lineHeight: '15px', letterSpacing: 0.2, color: 'var(--dsw-alias-label-tertiary, #999)' },
        }, text('title')));
      }

      return h('div', {
        role: 'group',
        title: tooltip(),
        onClick: refresh,
        style: {
          // Floating over the frame, left of the composer: the width comes from
          // the anchor wrapper, never from the footer row.
          boxSizing: 'border-box', width: '100%', minWidth: 0,
          display: 'flex', flexDirection: 'column', gap: 4,
          padding: '10px 12px', borderRadius: 12, cursor: 'pointer', userSelect: 'none',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06))',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.12)',
          maxHeight: 'min(320px, 45vh)', overflowY: 'auto', overflowX: 'hidden',
          fontSize: 13, lineHeight: '19px', whiteSpace: 'nowrap',
        },
      }, rows);
    }

    /**
     * The card sits left of the composer by default, but it can be dragged to any
     * spot in the window. `shell.overlay` is viewport-fixed and knows nothing
     * about the composer, so the docked position is measured from the composer
     * card and the dragged position is kept in viewport coordinates.
     */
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

    /**
     * Viewport-fixed wrapper: docked left of the composer until dragged, hidden
     * when the window is too narrow to hold it beside the input. Double-click
     * forgets the dragged position and docks it again.
     */
    function BalanceFloat(props) {
      const anchor = useComposerAnchor();
      const [position, setPosition] = useState(readStoredPosition);
      const [dragging, setDragging] = useState(false);
      const [dockedTop, setDockedTop] = useState(null);
      const box = useRef(null);
      const drag = useRef(null);
      const suppressClick = useRef(false);
      const width = anchor ? anchor.width : Math.min(FLOAT_WIDTH, (window.innerWidth || FLOAT_WIDTH) - 16);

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
      };

      if (!anchor && !position) return null;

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
      }, h(BalanceCell, { wide: true, t: props.t, ctx: props.ctx }));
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

        // The card no longer competes for the sidebar footer row: it lives in the
        // frame-wide overlay, pinned left of the composer. That frees
        // `sidebar.footer.action` for the plugins that own it.
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'model-balances.floating',
          order: 110,
          locale: NS,
          label: () => fallback('title'),
        }, (props) => h(BalanceFloat, { t: props.t, ctx })));
      },
    };
  },
});
