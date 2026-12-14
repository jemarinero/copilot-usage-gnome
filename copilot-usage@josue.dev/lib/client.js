// Cliente de GitHub con dos origenes de datos:
//  - billing-api: API oficial de facturacion (solo planes de Copilot pagados por el usuario).
//  - copilot-internal: /copilot_internal/user, lo que consulta el indicador de los IDE.
//    Sirve tambien para licencias de empresa, pero no esta documentado.
// Solo usa GLib/Gio/Soup, asi que sirve tanto en la extension como en las preferencias.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

import {
    API_VERSION, SOURCE_COPILOT, BILLING_PREMIUM_REQUESTS,
    apiBaseFor, reportPath, summarizeUsage, currentPeriod, parseCopilotUser, fromBillingSummary,
} from './usage.js';
import {lookupToken} from './secret.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

export class GitHubUsageClient {
    constructor(settings) {
        this._settings = settings;
        // GitHub exige User-Agent en todas las peticiones.
        this._session = new Soup.Session({timeout: 20, user_agent: 'copilot-usage-gnome/3'});
    }

    get source() {
        return this._settings.get_string('data-source');
    }

    get billingType() {
        return this._settings.get_string('billing-type');
    }

    /** Devuelve el uso normalizado (ver parseCopilotUser). Lanza Error con un mensaje para el usuario. */
    async fetch(cancellable = null) {
        const token = await lookupToken(cancellable);
        if (!token)
            throw new Error('No hay token de GitHub. Configuralo en Preferencias.');

        return this.source === SOURCE_COPILOT
            ? this._fetchCopilot(token, cancellable)
            : this._fetchBilling(token, cancellable);
    }

    destroy() {
        this._session?.abort();
        this._session = null;
    }

    // ---------- Como el IDE ----------

    async _fetchCopilot(token, cancellable) {
        const body = await this._get('/copilot_internal/user', token, cancellable, {official: false});
        const usage = parseCopilotUser(body);
        if (usage.login)
            this._settings.set_string('github-login', usage.login);
        return usage;
    }

    // ---------- API oficial de facturacion ----------

    async _fetchBilling(token, cancellable) {
        let login = this._settings.get_string('github-login');
        if (!login) {
            const me = await this._get('/user', token, cancellable);
            login = me?.login;
            if (!login)
                throw new Error('GitHub no ha devuelto el nombre de usuario');
            this._settings.set_string('github-login', login);
        }

        const {year, month} = currentPeriod();
        const path = `/users/${encodeURIComponent(login)}/settings/billing/${reportPath(this.billingType)}/usage?year=${year}&month=${month}`;
        const body = await this._get(path, token, cancellable);
        return fromBillingSummary(summarizeUsage(body), {
            login,
            allowance: this._settings.get_int('monthly-allowance'),
            billingType: this.billingType,
        });
    }

    // ---------- HTTP ----------

    async _get(path, token, cancellable, {official = true} = {}) {
        const base = apiBaseFor(this._settings.get_string('github-host'));
        const msg = Soup.Message.new('GET', `${base}${path}`);
        if (!msg)
            throw new Error(`URL no valida: ${base}${path}. Revisa el servidor en Preferencias.`);
        const h = msg.get_request_headers();
        h.append('Authorization', `Bearer ${token}`);
        h.append('Accept', 'application/json');
        if (official)
            h.append('X-GitHub-Api-Version', API_VERSION);

        let bytes;
        try {
            bytes = await this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw e;
            if (e.matches?.(Gio.ResolverError, Gio.ResolverError.NOT_FOUND))
                throw new Error(`No se encuentra el servidor ${base}. Revisa el servidor en Preferencias.`);
            throw new Error(`No se puede conectar con ${base}: ${e.message}`);
        }
        const status = msg.get_status();
        const text = new TextDecoder().decode(bytes.get_data() ?? new Uint8Array());
        let json = null;
        try {
            json = JSON.parse(text);
        } catch {
            // Se trata abajo segun el codigo de estado.
        }

        if (status === 200 && json)
            return json;
        throw new Error(this._explain(status, json?.message, msg));
    }

    _explain(status, apiMessage, msg) {
        const ide = this.source === SOURCE_COPILOT;
        switch (status) {
        case 401:
            return 'Token de GitHub no valido o caducado. Configura uno nuevo en Preferencias.';
        case 403: {
            const remaining = msg.get_response_headers().get_one('x-ratelimit-remaining');
            if (remaining === '0')
                return 'Limite de peticiones de GitHub alcanzado. Se reintentara mas tarde.';
            return ide
                ? 'Sin acceso a los datos de Copilot con este token. En Preferencias, inicia sesion con GitHub CLI e importa su token.'
                : 'Sin permiso. El token necesita el permiso de cuenta "Plan" (lectura), y tu plan de Copilot debe estar pagado por ti. Si te lo da tu empresa, cambia el origen de datos a "Como el IDE".';
        }
        case 404:
            if (ide)
                return 'Esta cuenta no tiene Copilot en este servidor, o el servidor no es correcto.';
            return this.billingType === BILLING_PREMIUM_REQUESTS
                ? 'No hay informe de peticiones premium. Si tu plan ya usa AI credits, cambia el tipo de facturacion en Preferencias.'
                : 'No hay informe de AI credits para esta cuenta. Si tu Copilot lo gestiona una empresa, cambia el origen de datos a "Como el IDE".';
        case 429:
            return 'Demasiadas peticiones (429). Se reintentara en el siguiente ciclo.';
        default:
            return `Error HTTP ${status}${apiMessage ? `: ${apiMessage}` : ''}`;
        }
    }
}
