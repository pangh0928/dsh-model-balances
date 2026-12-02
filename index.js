/**
 * dsh-model-balances — host half.
 *
 * The plugin is a client-side aggregation view: it reads the balance snapshot
 * that the usage-billing plugin already exposes on `/api/billing/balance`.
 * No host route, service or schema is registered here, but the bundle keeps a
 * host entry so it can be installed and toggled like any other plugin.
 */
export const name = 'dsh-model-balances'

export const inject = []

export function apply() {}
