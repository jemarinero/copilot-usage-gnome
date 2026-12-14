import assert from 'node:assert/strict';
import {
    summarizeUsage, percentOf, nextMonthlyReset, currentPeriod, reportPath,
    formatNumber, formatMoney, formatPct, formatRemaining, formatRemainingShort, levelFor,
    BILLING_AI_CREDITS, BILLING_PREMIUM_REQUESTS, PLAN_PRESETS,
} from '../copilot-usage@josue.dev/lib/usage.js';

// Ejemplo de la documentacion de GitHub, ampliado con varios modelos y exceso
const body = {
    timePeriod: {year: 2026, month: 11},
    user: 'monalisa',
    usageItems: [
        {product: 'Copilot AI Credits', sku: 'AI Credit', model: 'GPT-5', unitType: 'ai-credits', pricePerUnit: 0.01,
            grossQuantity: 100, grossAmount: 1, discountQuantity: 100, discountAmount: 1, netQuantity: 0, netAmount: 0},
        {product: 'Copilot AI Credits', sku: 'AI Credit', model: 'Claude Sonnet 4.5', unitType: 'ai-credits', pricePerUnit: 0.01,
            grossQuantity: 1450, grossAmount: 14.5, discountQuantity: 1400, discountAmount: 14, netQuantity: 50, netAmount: 0.5},
        {product: 'Copilot AI Credits', sku: 'AI Credit', model: 'gpt-5', unitType: 'ai-credits', pricePerUnit: 0.01,
            grossQuantity: 0, discountQuantity: 0, netQuantity: 0, netAmount: 0},
    ],
};
const s = summarizeUsage(body);
assert.equal(s.used, 1550);
assert.equal(s.included, 1500);
assert.equal(s.overage, 50);
assert.equal(s.overageAmount, 0.5);
assert.deepEqual(s.byModel.map(m => m.model), ['Claude Sonnet 4.5', 'GPT-5']);

assert.deepEqual(summarizeUsage({usageItems: []}), {used: 0, included: 0, overage: 0, overageAmount: 0, byModel: []});
assert.throws(() => summarizeUsage({message: 'Not Found'}));

// Porcentaje
assert.equal(percentOf(750, 1500), 50);
assert.equal(percentOf(10, 0), null);

// Periodo y reinicio (UTC)
assert.equal(nextMonthlyReset(new Date('2026-11-10T10:00:00Z')).toISOString(), '2026-12-01T00:00:00.000Z');
assert.equal(nextMonthlyReset(new Date('2026-12-31T23:59:00Z')).toISOString(), '2027-01-01T00:00:00.000Z');
assert.deepEqual(currentPeriod(new Date('2026-11-30T23:30:00Z')), {year: 2026, month: 11});
assert.deepEqual(currentPeriod(new Date('2027-01-01T00:00:00Z')), {year: 2027, month: 1});

assert.equal(reportPath(BILLING_AI_CREDITS), 'ai_credit');
assert.equal(reportPath(BILLING_PREMIUM_REQUESTS), 'premium_request');
assert.ok(PLAN_PRESETS[BILLING_AI_CREDITS].length > 0 && PLAN_PRESETS[BILLING_PREMIUM_REQUESTS].length > 0);

// Formato
assert.equal(formatNumber(1234.6), '1.235');
assert.equal(formatNumber(20000), '20.000');
assert.equal(formatNumber(999), '999');
assert.equal(formatMoney(1.2), '1,20 $');
assert.equal(formatPct(49.6), '50%');
assert.equal(formatPct(null), '--');
const now = new Date('2026-11-10T12:00:00Z');
assert.equal(formatRemaining(new Date('2026-12-01T00:00:00Z'), now), '20d 12h');
assert.equal(formatRemainingShort(new Date('2026-12-01T00:00:00Z'), now), '20d');
assert.equal(formatRemainingShort(new Date('2026-11-10T17:30:00Z'), now), '5h');
assert.equal(levelFor(80, 75, 90), 'warning');
assert.equal(levelFor(null, 75, 90), 'normal');

// ---------- Servidor ----------
const u = await import('../copilot-usage@josue.dev/lib/usage.js');
for (const [input, host] of [
    ['', ''], ['github.com', ''], ['https://github.com/', ''], ['api.github.com', ''],
    ['empresa.ghe.com', 'empresa.ghe.com'], ['https://Empresa.GHE.com/settings', 'empresa.ghe.com'],
    ['api.empresa.ghe.com', 'empresa.ghe.com'], ['github.corp.local:8443', 'github.corp.local'],
])
    assert.equal(u.normalizeHost(input), host, input);
assert.equal(u.apiBaseFor(''), 'https://api.github.com');
assert.equal(u.apiBaseFor('empresa.ghe.com'), 'https://api.empresa.ghe.com');
assert.equal(u.apiBaseFor('https://empresa.ghe.com'), 'https://api.empresa.ghe.com');
assert.equal(u.apiBaseFor('github.empresa.com'), 'https://github.empresa.com/api/v3');
assert.equal(u.webBaseFor('empresa.ghe.com'), 'https://empresa.ghe.com');
assert.equal(u.webBaseFor(''), 'https://github.com');

// ---------- Como el IDE: /copilot_internal/user ----------
const nowIde = new Date('2026-11-10T12:00:00Z');

// Licencia de empresa sin limite individual (ejemplo observado: credits_used con unlimited=true)
const ent = u.parseCopilotUser({
    login: 'josue', copilot_plan: 'enterprise', access_type_sku: 'copilot_enterprise_seat_quota',
    token_based_billing: true, quota_reset_date: '2026-12-01',
    quota_snapshots: {
        chat: {credits_used: 0, unlimited: true},
        completions: {credits_used: 0, unlimited: true},
        premium_interactions: {credits_used: 15649, unlimited: true, entitlement: 0, percent_remaining: 100, overage_permitted: true},
    },
}, nowIde);
assert.equal(ent.used, 15649);
assert.equal(ent.pct, null);
assert.equal(ent.allowance, null);
assert.equal(ent.unlimited, true);
assert.equal(ent.unit, 'creditos');
assert.equal(ent.plan, 'enterprise');
assert.equal(ent.resetAt.toISOString(), '2026-12-01T00:00:00.000Z');

// Con presupuesto individual: entitlement + quota_remaining
const budget = u.parseCopilotUser({
    quota_reset_date_utc: '2026-12-01T00:00:00Z',
    quota_snapshots: {premium_interactions: {unlimited: false, entitlement: 3000, quota_remaining: 750, percent_remaining: 25}},
}, nowIde);
assert.equal(budget.used, 2250);
assert.equal(budget.allowance, 3000);
assert.equal(budget.pct, 75);

// Solo percent_remaining, sin restante
const onlyPct = u.parseCopilotUser({
    quota_snapshots: {premium_interactions: {unlimited: false, entitlement: 300, percent_remaining: 40}},
}, nowIde);
assert.equal(onlyPct.pct, 60);
assert.equal(onlyPct.used, 180);

// Modelo antiguo de peticiones y fecha de reinicio pasada -> proximo dia 1
const legacy = u.parseCopilotUser({
    token_based_billing: false, quota_reset_date: '2026-11-01',
    quota_snapshots: {premium_interactions: {unlimited: false, entitlement: 300, remaining: 280, overage_count: 0}},
}, nowIde);
assert.equal(legacy.unit, 'peticiones');
assert.equal(legacy.used, 20);
assert.equal(legacy.resetAt.toISOString(), '2026-12-01T00:00:00.000Z');

assert.throws(() => u.parseCopilotUser({login: 'x'}, nowIde));

// ---------- Facturacion normalizada ----------
const norm = u.fromBillingSummary(s, {login: 'monalisa', allowance: 1500, billingType: BILLING_AI_CREDITS}, nowIde);
assert.equal(norm.used, 1550);
assert.equal(Math.round(norm.pct), 103);
assert.equal(norm.overage, 50);
assert.equal(norm.resetAt.toISOString(), '2026-12-01T00:00:00.000Z');
assert.equal(u.fromBillingSummary(s, {login: 'm', allowance: 0, billingType: BILLING_PREMIUM_REQUESTS}).pct, null);

// ---------- GitHub CLI ----------
assert.deepEqual(u.parseGhAuthStatus({hosts: {}}, 'empresa.ghe.com'), {loggedIn: false, login: '', error: ''});
assert.deepEqual(u.parseGhAuthStatus({hosts: {'empresa.ghe.com': [
    {state: 'success', active: false, login: 'otra'},
    {state: 'success', active: true, login: 'josue', host: 'empresa.ghe.com'},
]}}, 'https://empresa.ghe.com/'), {loggedIn: true, login: 'josue', error: ''});
assert.deepEqual(u.parseGhAuthStatus({hosts: {'github.com': [{state: 'success', active: true, login: 'yo'}]}}, ''),
    {loggedIn: true, login: 'yo', error: ''});
assert.equal(u.parseGhAuthStatus({hosts: {'empresa.ghe.com': [{state: 'error', error: 'token caducado'}]}}, 'empresa.ghe.com').error, 'token caducado');

assert.deepEqual(u.parseDeviceLine('! First copy your one-time code: ABCD-12EF'), {code: 'ABCD-12EF', url: null});
assert.deepEqual(u.parseDeviceLine('\x1b[0;33m!\x1b[0m First copy your one-time code: \x1b[1mab12-cd34\x1b[0m'), {code: 'AB12-CD34', url: null});
assert.deepEqual(u.parseDeviceLine('Open this URL to continue in your web browser: https://empresa.ghe.com/login/device'),
    {code: null, url: 'https://empresa.ghe.com/login/device'});
assert.deepEqual(u.parseDeviceLine('- Logged in as josue'), {code: null, url: null});
assert.equal(u.parseDeviceLine('First, copy your one-time code: 9F3A-B21C').code, '9F3A-B21C');
assert.equal(u.parseDeviceLine('! One-time code (7K2M-X9QP) copied to clipboard').code, '7K2M-X9QP');
assert.equal(u.parseDeviceLine('Code: WXYZ-0001').code, 'WXYZ-0001');
assert.equal(u.parseDeviceLine('Open this URL to continue in your web browser: https://empresa.ghe.com/login/device').code, null);
assert.equal(u.parseDeviceLine('Authenticating with abcd-efgh.ghe.com').code, null);

console.log('OK: todas las pruebas pasan');
