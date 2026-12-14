// Logica pura (sin imports de GNOME) para poder probarla con node.

export const API_VERSION = '2026-03-10';

export const SOURCE_BILLING = 'billing-api';
export const SOURCE_COPILOT = 'copilot-internal';

export const BILLING_AI_CREDITS = 'ai-credits';
export const BILLING_PREMIUM_REQUESTS = 'premium-requests';

/** Ruta del informe segun el tipo de facturacion. */
export function reportPath(billingType) {
    return billingType === BILLING_PREMIUM_REQUESTS ? 'premium_request' : 'ai_credit';
}

/**
 * Asignaciones mensuales conocidas (noviembre de 2026). Son solo valores de partida:
 * el usuario puede ajustar la cifra en Preferencias si su plan cambia.
 */
export const PLAN_PRESETS = {
    [BILLING_AI_CREDITS]: [
        {id: 'pro', label: 'Copilot Pro (1.500 creditos)', allowance: 1500},
        {id: 'pro-plus', label: 'Copilot Pro+ (7.000 creditos)', allowance: 7000},
        {id: 'max', label: 'Copilot Max (20.000 creditos)', allowance: 20000},
    ],
    [BILLING_PREMIUM_REQUESTS]: [
        {id: 'pro', label: 'Copilot Pro anual (300 peticiones)', allowance: 300},
        {id: 'pro-plus', label: 'Copilot Pro+ anual (1.500 peticiones)', allowance: 1500},
    ],
};

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

function numOrNull(v) {
    if (v === null || v === undefined || v === '')
        return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// ---------- Servidor ----------

/**
 * Acepta "empresa.ghe.com", "https://empresa.ghe.com/", "api.empresa.ghe.com", etc.
 * Devuelve solo el nombre del servidor web en minusculas ("" = github.com).
 */
export function normalizeHost(input) {
    let h = String(input ?? '').trim().toLowerCase();
    h = h.replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    if (h.startsWith('api.'))
        h = h.slice(4);
    if (h === 'github.com' || h === 'www.github.com')
        return '';
    return h;
}

/** URL base de la API REST para el servidor. */
export function apiBaseFor(host) {
    const h = normalizeHost(host);
    if (!h)
        return 'https://api.github.com';
    if (h.endsWith('.ghe.com'))
        return `https://api.${h}`;
    // GitHub Enterprise Server
    return `https://${h}/api/v3`;
}

/** URL base de la web para el servidor. */
export function webBaseFor(host) {
    const h = normalizeHost(host);
    return h ? `https://${h}` : 'https://github.com';
}

// ---------- GitHub CLI (gh) ----------

/**
 * Interpreta "gh auth status --hostname H --json hosts".
 * Formato: {"hosts": {"empresa.ghe.com": [{"state": "success", "active": true, "login": "..."}]}}
 */
export function parseGhAuthStatus(json, host) {
    const h = normalizeHost(host) || 'github.com';
    const entries = Array.isArray(json?.hosts?.[h]) ? json.hosts[h] : [];
    const ok = entries.find(e => e?.state === 'success' && e?.active !== false) ??
        entries.find(e => e?.state === 'success');
    if (ok)
        return {loggedIn: true, login: ok.login ?? '', error: ''};
    return {loggedIn: false, login: '', error: entries.find(e => e?.error)?.error ?? ''};
}

/**
 * Busca el codigo de un solo uso y la URL de autorizacion en una linea de "gh auth login --web".
 * gh tiene varios formatos segun la version y las opciones:
 *   "! First copy your one-time code: ABCD-1234"
 *   "First, copy your one-time code: ABCD-1234"
 *   "! One-time code (ABCD-1234) copied to clipboard"
 * Por eso, ademas de la frase, se acepta cualquier "XXXX-XXXX" en mayusculas.
 */
export function parseDeviceLine(line) {
    // eslint-disable-next-line no-control-regex
    const text = String(line ?? '').replace(/\x1b\[[0-9;]*m/g, '');
    const labeled = text.match(/one-time code[^A-Za-z0-9]*([A-Za-z0-9]{4}-[A-Za-z0-9]{4})/i)?.[1];
    const bare = text.match(/(?<![A-Za-z0-9-])([A-Z0-9]{4}-[A-Z0-9]{4})(?![A-Za-z0-9-])/)?.[1];
    const code = (labeled ?? bare)?.toUpperCase() ?? null;
    const url = text.match(/(https?:\/\/\S+\/login\/device)\b/)?.[1] ?? null;
    return {code, url};
}

// ---------- Origen "como el IDE": /copilot_internal/user ----------

function parseResetDate(value, now) {
    let d = null;
    if (typeof value === 'number' && value > 0)
        d = new Date(value < 1e12 ? value * 1000 : value);
    else if (typeof value === 'string' && value) {
        // "2026-12-01" se interpreta como medianoche UTC
        d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
    }
    if (!d || Number.isNaN(d.getTime()) || d.getTime() <= now.getTime())
        return nextMonthlyReset(now);
    return d;
}

/**
 * Normaliza la respuesta de /copilot_internal/user (lo que consulta el indicador de los IDE).
 * Endpoint interno: se leen los campos con tolerancia porque pueden cambiar.
 */
export function parseCopilotUser(body, now = new Date()) {
    const q = body?.quota_snapshots?.premium_interactions;
    if (!q || typeof q !== 'object')
        throw new Error('La respuesta no trae datos de cuota. Puede que tu cuenta no tenga Copilot en este servidor.');

    const unlimited = Boolean(q.unlimited);
    const entitlement = numOrNull(q.entitlement);
    const remaining = numOrNull(q.quota_remaining ?? q.remaining);
    const percentRemaining = numOrNull(q.percent_remaining);

    let used = numOrNull(q.credits_used);
    if (used === null && entitlement && remaining !== null)
        used = entitlement - remaining;

    let pct = null;
    if (!unlimited) {
        if (percentRemaining !== null)
            pct = 100 - percentRemaining;
        else if (entitlement && used !== null)
            pct = (used / entitlement) * 100;
        if (used === null && entitlement && pct !== null)
            used = (entitlement * pct) / 100;
    }

    const tokenBased = body.token_based_billing ?? q.token_based_billing;
    return {
        login: body.login ?? '',
        plan: body.copilot_plan ?? body.access_type_sku ?? '',
        unit: tokenBased === false ? 'peticiones' : 'creditos',
        used,
        allowance: unlimited ? null : (entitlement && entitlement > 0 ? entitlement : null),
        pct,
        unlimited,
        resetAt: parseResetDate(body.quota_reset_date_utc ?? body.quota_reset_date ?? q.quota_reset_at, now),
        overage: numOrNull(q.overage_count) ?? 0,
        overageAmount: null,
        byModel: [],
    };
}

/** Convierte el resumen del informe de facturacion al mismo formato que parseCopilotUser. */
export function fromBillingSummary(summary, {login, allowance, billingType}, now = new Date()) {
    const cap = allowance > 0 ? allowance : null;
    return {
        login,
        plan: '',
        unit: billingType === BILLING_PREMIUM_REQUESTS ? 'peticiones' : 'creditos',
        used: summary.used,
        allowance: cap,
        pct: percentOf(summary.used, cap),
        unlimited: false,
        resetAt: nextMonthlyReset(now),
        overage: summary.overage,
        overageAmount: summary.overageAmount,
        byModel: summary.byModel,
    };
}

/**
 * Resume la respuesta de /users/{user}/settings/billing/{ai_credit|premium_request}/usage.
 *  used      = suma de grossQuantity (todo lo consumido en el mes)
 *  included  = suma de discountQuantity (cubierto por la asignacion del plan)
 *  overage   = suma de netQuantity (lo que se factura aparte)
 */
export function summarizeUsage(body) {
    const items = Array.isArray(body?.usageItems) ? body.usageItems : null;
    if (!items)
        throw new Error('La respuesta de GitHub no trae usageItems');

    let used = 0, included = 0, overage = 0, overageAmount = 0;
    const models = new Map();
    for (const it of items) {
        const q = num(it.grossQuantity ?? it.quantity);
        used += q;
        included += num(it.discountQuantity);
        overage += num(it.netQuantity);
        overageAmount += num(it.netAmount);
        const name = it.model || it.sku || it.product || 'Otros';
        models.set(name, (models.get(name) ?? 0) + q);
    }
    const byModel = [...models.entries()]
        .map(([model, qty]) => ({model, qty}))
        .filter(m => m.qty > 0)
        .sort((a, b) => b.qty - a.qty);

    return {used, included, overage, overageAmount, byModel};
}

/** Porcentaje de la asignacion mensual, o null si no hay asignacion configurada. */
export function percentOf(used, allowance) {
    if (!allowance || allowance <= 0)
        return null;
    return (used / allowance) * 100;
}

/** Proximo reinicio: dia 1 del mes siguiente a las 00:00 UTC. */
export function nextMonthlyReset(now = new Date()) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** Ano y mes actuales en UTC, que es como GitHub agrupa la facturacion. */
export function currentPeriod(now = new Date()) {
    return {year: now.getUTCFullYear(), month: now.getUTCMonth() + 1};
}

/** 1234.5 -> "1.235" (separador de miles espanol, sin depender de la locale del sistema). */
export function formatNumber(n) {
    const rounded = Math.round(num(n));
    const sign = rounded < 0 ? '-' : '';
    return sign + String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** 1.2 -> "1,20 $" */
export function formatMoney(n) {
    return `${num(n).toFixed(2).replace('.', ',')} $`;
}

export function formatPct(pct) {
    return pct === null || pct === undefined ? '--' : `${Math.round(pct)}%`;
}

/** "2h 15m", "3d 4h", "12m" */
export function formatRemaining(date, now = new Date()) {
    if (!date)
        return '';
    let s = Math.max(0, Math.floor((date.getTime() - now.getTime()) / 1000));
    const d = Math.floor(s / 86400);
    s -= d * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    if (d > 0)
        return `${d}d ${h}h`;
    if (h > 0)
        return `${h}h ${m}m`;
    return `${m}m`;
}

/** Version corta para el panel: "20d", "5h", "12m". */
export function formatRemainingShort(date, now = new Date()) {
    return formatRemaining(date, now).split(' ')[0];
}

export function levelFor(pct, warn, crit) {
    if (pct === null || pct === undefined)
        return 'normal';
    if (pct >= crit)
        return 'critical';
    if (pct >= warn)
        return 'warning';
    return 'normal';
}
