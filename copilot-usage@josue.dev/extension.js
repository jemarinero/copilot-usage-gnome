import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    SOURCE_BILLING, nextMonthlyReset, webBaseFor,
    formatPct, formatNumber, formatMoney, formatRemaining, formatRemainingShort, levelFor,
} from './lib/usage.js';
import {GitHubUsageClient} from './lib/client.js';
import {ProgressBar} from './lib/bar.js';

const BAR_COLOR = '#8957e5';

const MIN_INTERVAL = 300;
const DEFAULT_ICON = 'copilot-symbolic.svg';
const TOP_MODELS = 3;

/**
 * Caja vertical compatible con todas las versiones: GNOME 48+ usa "orientation"
 * y GNOME 51 elimino la antigua propiedad "vertical".
 */
function verticalBox(params) {
    const box = new St.BoxLayout(params);
    if ('orientation' in box)
        box.orientation = Clutter.Orientation.VERTICAL;
    else
        box.vertical = true;
    return box;
}

const CopilotUsageIndicator = GObject.registerClass(
class CopilotUsageIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, 'Copilot Usage');
        this._ext = ext;
        this._settings = ext.getSettings();
        this._client = new GitHubUsageClient(this._settings);
        this._cancellable = new Gio.Cancellable();
        this._timerId = 0;
        this._data = null;
        this._lastUpdate = null;
        this._error = null;
        this._busy = false;

        this._buildPanel();
        this._buildMenu();

        this._settingsIds = [
            'refresh-interval', 'billing-type', 'token-serial', 'github-host', 'data-source', 'monthly-allowance',
        ].map(k => this._settings.connect(`changed::${k}`, () => this._restart()));
        this._settingsIds.push(...[
            'warn-threshold', 'critical-threshold', 'show-reset-in-panel', 'icon-path',
        ].map(k => this._settings.connect(`changed::${k}`, () => {
            this._updateIcon();
            this._render();
        })));

        this._restart();
    }

    // ---------- UI ----------

    _buildPanel() {
        const box = new St.BoxLayout({style_class: 'panel-status-menu-box copilot-usage-box'});
        this._icon = new St.Icon({style_class: 'system-status-icon copilot-usage-icon'});
        this._updateIcon();
        this._label = new St.Label({text: '--', y_align: Clutter.ActorAlign.CENTER, style_class: 'copilot-usage-label'});
        this._resetLabel = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER, style_class: 'copilot-usage-label'});
        box.add_child(this._icon);
        box.add_child(this._label);
        box.add_child(this._resetLabel);
        this.add_child(box);
    }

    _updateIcon() {
        const custom = this._settings.get_string('icon-path');
        let file = custom ? Gio.File.new_for_path(custom) : null;
        if (!file || !file.query_exists(null))
            file = this._ext.dir.get_child('icons').get_child(DEFAULT_ICON);
        this._icon.gicon = new Gio.FileIcon({file});
    }

    _buildMenu() {
        this._main = this._addInfoItem('Ciclo actual');
        this._overage = this._addInfoItem('Fuera de la asignacion', false);

        this._modelsHeader = new PopupMenu.PopupMenuItem('Consumo por modelo', {reactive: false});
        this._modelsHeader.label.add_style_class_name('copilot-usage-item-title');
        this.menu.addMenuItem(this._modelsHeader);
        this._modelsSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._modelsSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._statusItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._statusItem.label.add_style_class_name('copilot-usage-status');
        this._statusItem.label.clutter_text.line_wrap = true;
        this.menu.addMenuItem(this._statusItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const refresh = new PopupMenu.PopupMenuItem('Actualizar ahora');
        refresh.connect('activate', () => this._refresh());
        this.menu.addMenuItem(refresh);

        const open = new PopupMenu.PopupMenuItem('Abrir uso en GitHub');
        open.connect('activate', () => {
            // Planes personales: pagina de facturacion. Licencias de empresa: ajustes de Copilot (seccion Uso).
            const base = webBaseFor(this._settings.get_string('github-host'));
            const page = this._settings.get_string('data-source') === SOURCE_BILLING
                ? '/settings/billing/usage' : '/settings/copilot';
            Gio.AppInfo.launch_default_for_uri(`${base}${page}`, null);
        });
        this.menu.addMenuItem(open);

        const prefs = new PopupMenu.PopupMenuItem('Preferencias');
        prefs.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(prefs);

        this.menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen)
                this._render();
        });
    }

    _addInfoItem(title, withBar = true) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false});
        const box = verticalBox({x_expand: true, style_class: 'copilot-usage-item'});
        const row = new St.BoxLayout({x_expand: true});
        row.add_child(new St.Label({text: title, x_expand: true, style_class: 'copilot-usage-item-title'}));
        const value = new St.Label({text: '--', style_class: 'copilot-usage-item-value'});
        row.add_child(value);
        box.add_child(row);

        const bar = new ProgressBar('copilot-usage-bar', BAR_COLOR);
        bar.visible = withBar;
        box.add_child(bar.actor);

        const sub = new St.Label({text: '', style_class: 'copilot-usage-item-sub'});
        box.add_child(sub);
        item.add_child(box);
        this.menu.addMenuItem(item);

        return {item, value, bar, sub};
    }

    _setLevelClass(actor, level) {
        for (const l of ['normal', 'warning', 'critical'])
            actor.remove_style_class_name(`copilot-usage-${l}`);
        actor.add_style_class_name(`copilot-usage-${level}`);
    }

    _render() {
        const warn = this._settings.get_int('warn-threshold');
        const crit = this._settings.get_int('critical-threshold');
        const d = this._data;
        const unit = d?.unit ?? 'creditos';
        const reset = d?.resetAt ?? nextMonthlyReset();
        const pct = d?.pct ?? null;
        const level = levelFor(pct, warn, crit);

        // Panel: porcentaje si hay limite; si no, lo consumido.
        let panelText = '--';
        if (d)
            panelText = pct !== null ? formatPct(pct) : (d.used !== null ? formatNumber(d.used) : '--');
        this._label.text = panelText;
        this._setLevelClass(this._label, level);
        this._resetLabel.visible = this._settings.get_boolean('show-reset-in-panel');
        this._resetLabel.text = formatRemainingShort(reset);

        // Principal
        let value = '--';
        if (d && d.used !== null) {
            value = d.allowance
                ? `${formatNumber(d.used)} / ${formatNumber(d.allowance)} ${unit}`
                : `${formatNumber(d.used)} ${unit}`;
        } else if (d && pct !== null) {
            value = formatPct(pct);
        }
        this._main.value.text = value;
        this._setLevelClass(this._main.value, level);
        this._main.bar.visible = pct !== null;
        this._main.bar.set(pct ?? 0, level);
        const resetTime = GLib.DateTime.new_from_unix_local(Math.floor(reset.getTime() / 1000));
        const head = pct !== null ? `${formatPct(pct)} usado. ` : (d?.unlimited ? 'Sin limite individual. ' : '');
        this._main.sub.text = `${head}Se reinicia en ${formatRemaining(reset)} (${resetTime.format('%e %b %H:%M').trim()})`;

        // Exceso
        if (d && d.overage > 0) {
            this._overage.item.visible = true;
            this._overage.value.text = `${formatNumber(d.overage)} ${unit}`;
            this._setLevelClass(this._overage.value, 'critical');
            this._overage.sub.text = d.overageAmount !== null
                ? `Facturado aparte: ${formatMoney(d.overageAmount)}`
                : 'Por encima de tu asignacion';
        } else {
            this._overage.item.visible = false;
        }

        // Modelos (solo con la API de facturacion)
        this._modelsSection.removeAll();
        const top = d?.byModel?.slice(0, TOP_MODELS) ?? [];
        this._modelsHeader.visible = top.length > 0;
        for (const m of top) {
            const it = new PopupMenu.PopupBaseMenuItem({reactive: false});
            it.add_child(new St.Label({text: m.model, x_expand: true, style_class: 'copilot-usage-item-sub'}));
            it.add_child(new St.Label({text: formatNumber(m.qty), style_class: 'copilot-usage-item-value'}));
            this._modelsSection.addMenuItem(it);
        }

        // Estado
        let status;
        if (this._error)
            status = this._error;
        else if (this._lastUpdate)
            status = `Actualizado a las ${this._lastUpdate.format('%H:%M')}${this._data?.login ? ` - ${this._data.login}` : ''}`;
        else
            status = 'Cargando...';
        if (this._error && this._lastUpdate)
            status += `\nUltimo dato bueno: ${this._lastUpdate.format('%H:%M')}`;
        if (d?.plan)
            status += `\nPlan: ${d.plan}`;
        if (d && d.unlimited && !this._error)
            status += '\nTu empresa no te ha fijado un limite: consumes de la bolsa comun.';
        else if (d && pct === null && !this._error && this._settings.get_string('data-source') === SOURCE_BILLING)
            status += '\nIndica tu asignacion mensual en Preferencias para ver el porcentaje.';
        this._statusItem.label.text = status;
    }

    // ---------- Datos ----------

    _restart() {
        // Al cambiar de servidor, token u origen no se muestran datos de la configuracion anterior.
        this._data = null;
        this._lastUpdate = null;
        this._error = null;
        this._render();
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        const interval = Math.max(MIN_INTERVAL, this._settings.get_int('refresh-interval'));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._refresh();
    }

    async _refresh() {
        if (this._busy)
            return;
        this._busy = true;
        try {
            this._data = await this._client.fetch(this._cancellable);
            this._lastUpdate = GLib.DateTime.new_now_local();
            this._error = null;
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            this._error = e.message;
            console.warn(`[copilot-usage] ${e.message}`);
        } finally {
            this._busy = false;
        }
        if (!this._cancellable.is_cancelled())
            this._render();
    }

    destroy() {
        this._cancellable.cancel();
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._client.destroy();
        this._client = null;
        this._settings = null;
        super.destroy();
    }
});

export default class CopilotUsageExtension extends Extension {
    enable() {
        this._indicator = new CopilotUsageIndicator(this);
        const settings = this.getSettings();
        const pos = settings.get_string('panel-position');
        const box = ['left', 'center', 'right'].includes(pos) ? pos : 'right';
        Main.panel.addToStatusArea(this.uuid, this._indicator, box === 'right' ? 0 : -1, box);
        this._posSettings = settings;
        this._posId = settings.connect('changed::panel-position', () => {
            this.disable();
            this.enable();
        });
    }

    disable() {
        if (this._posId) {
            this._posSettings.disconnect(this._posId);
            this._posId = 0;
            this._posSettings = null;
        }
        this._indicator?.destroy();
        this._indicator = null;
    }
}
