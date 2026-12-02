/**
 * dsh-model-balances — browser half.
 *
 * A compact balance list pinned above the sidebar avatar (`sidebar.footer.action`).
 * One row per wallet: the DeepSeek account wallet and the API-key wallet are two
 * separate rows, and every other configured provider with a readable balance
 * follows. Data comes from the usage-billing plugin's aggregated route
 * `/api/billing/balance` (anonymous, loopback-guarded, 5-minute cache).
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
    const POLL_MS = 30 * 1000;
    const MAX_ROWS = 5;

    const DICT = {
      zh: {
        title: '余额',
        dash: '—',
        empty: '暂无余额数据',
        none: '暂无可显示的余额',
        error: '余额获取失败 · 点击重试',
        loading: '载入中…',
        more: '还有 {n} 项',
        account: '账号',
        api: 'Key',
        signedOut: '未登录',
        notConfigured: '未配置',
        unavailable: '不可用',
        updated: '更新于 {time}',
        hint: '点击刷新 · 每 30 秒自动更新',
        topup: '充值 {v}',
        granted: '赠金 {v}',
      },
      en: {
        title: 'Balance',
        dash: '—',
        empty: 'No balance data',
        none: 'No balance to show',
        error: 'Failed to load balances · click to retry',
        loading: 'Loading…',
        more: '{n} more',
        account: 'Account',
        api: 'API key',
        signedOut: 'Signed out',
        notConfigured: 'Not configured',
        unavailable: 'Unavailable',
        updated: 'Updated {time}',
        hint: 'Click to refresh · auto every 30s',
        topup: 'Top-up {v}',
        granted: 'Granted {v}',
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

    function order(rows) {
      return rows.slice().sort((left, right) => {
        const leftAccount = left && left.walletKind === 'account' ? 0 : 1;
        const rightAccount = right && right.walletKind === 'account' ? 0 : 1;
        if (leftAccount !== rightAccount) return leftAccount - rightAccount;
        return String((left && left.displayName) || '').localeCompare(String((right && right.displayName) || ''));
      });
    }

    function BalanceCell(props) {
      const wide = props.wide !== false;
      const translate = props.t;
      const [state, setState] = useState({ phase: 'loading', rows: [], updatedAt: 0 });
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
          const data = await requestBalances();
          if (mine !== sequence.current) return;
          const rows = data && Array.isArray(data.balances) ? data.balances : [];
          setState({ phase: 'ready', rows: order(rows), updatedAt: Date.now() });
        } catch (error) {
          if (mine !== sequence.current) return;
          setState((previous) => ({ phase: 'error', rows: previous.rows, updatedAt: previous.updatedAt }));
        }
      }, []);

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

      const summarize = (row) => {
        const label = [row && row.displayName, walletLabel(row && row.walletKind, text)].filter(Boolean).join(' · ');
        const value = row && row.isAvailable && row.totalBalance != null
          ? money(row.totalBalance, row.currency, currentLang())
          : reasonFor(row, text) || text('dash');
        return label + '  ' + value;
      };

      const tooltip = () => {
        const lines = state.rows.map(summarize);
        if (state.phase === 'error') lines.push(text('error'));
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

      const available = state.rows.filter((row) => row && row.isAvailable && row.totalBalance != null);
      const visible = available.slice(0, MAX_ROWS);
      const hidden = available.length - visible.length;
      const rows = [];

      if (state.phase === 'error') {
        rows.push(h('div', { key: 'error', style: { color: 'var(--dsw-alias-state-error-primary, #c0392b)' } }, text('error')));
      } else if (!visible.length) {
        rows.push(h('div', { key: 'empty', style: { color: 'var(--dsw-alias-label-tertiary, #999)' } },
          state.phase === 'loading' ? text('loading') : text('none')));
      } else {
        for (const row of visible) {
          const detail = [];
          if (row.walletKind) detail.push(walletLabel(row.walletKind, text));
          if (row.topUpBalance != null) detail.push(text('topup', { v: money(row.topUpBalance, row.currency, currentLang()) }));
          if (row.grantedBalance != null) detail.push(text('granted', { v: money(row.grantedBalance, row.currency, currentLang()) }));
          rows.push(h('div', {
            key: String(row.provider || '') + ':' + String(row.walletKind || ''),
            title: [row.displayName || '', detail.filter(Boolean).join(' · ')].filter(Boolean).join('\n'),
            style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
          },
            h('span', {
              style: { color: 'var(--dsw-alias-label-secondary, #666)', whiteSpace: 'nowrap' },
            }, [
              row.displayName || row.provider || '?',
              row.walletKind
                ? h('span', { style: { marginLeft: 4, opacity: 0.6 } }, walletLabel(row.walletKind, text))
                : null,
            ]),
            h('span', {
              style: {
                fontVariantNumeric: 'tabular-nums', fontWeight: 600,
                color: 'var(--dsw-alias-label-primary, #111)',
              },
            }, money(row.totalBalance, row.currency, currentLang())),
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
          boxSizing: 'border-box', flex: '1 1 0%', minWidth: 0, alignSelf: 'stretch',
          display: 'flex', flexDirection: 'column', gap: 4,
          padding: '10px 12px', borderRadius: 12, cursor: 'pointer', userSelect: 'none',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06))',
          background: 'var(--dsw-alias-bg-layer-1, transparent)',
          fontSize: 13, lineHeight: '19px', whiteSpace: 'nowrap',
        },
      }, rows);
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

        // No host container mutation on purpose: `sidebar.footer.action` is a plain
        // horizontal flex row shared with other plugins, and the community footer
        // convention forbids injecting `flex-direction` / `flex-wrap` / `order` into
        // it. Instead this card simply claims the remaining width with `flex: 1 1 0`
        // and lets its neighbours keep their own seat (the usage-billing card turns
        // itself into a 36px icon when it detects a neighbour — that is its own call).
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'model-balances',
          order: 100,
          locale: NS,
          label: () => fallback('title'),
        }, (props) => h(BalanceCell, { wide: props.wide, t: props.t })));
      },
    };
  },
});
