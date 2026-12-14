import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    BILLING_AI_CREDITS, BILLING_PREMIUM_REQUESTS, PLAN_PRESETS, SOURCE_BILLING, SOURCE_COPILOT,
    normalizeHost, webBaseFor, formatPct, formatNumber,
} from './lib/usage.js';
import {lookupToken, storeToken, clearToken} from './lib/secret.js';
import {GitHubUsageClient} from './lib/client.js';
import {tokenFromGhCli, ghAuthStatus, ghLogin} from './lib/gh.js';

const BILLING_TYPES = [BILLING_AI_CREDITS, BILLING_PREMIUM_REQUESTS];
const SOURCES = [SOURCE_COPILOT, SOURCE_BILLING];

export default class CopilotUsagePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const client = new GitHubUsageClient(settings);
        const handlerIds = [];
        window.connect('close-request', () => {
            client.destroy();
            handlerIds.forEach(id => settings.disconnect(id));
            return false;
        });

        const toast = title => window.add_toast(new Adw.Toast({title, timeout: 4}));
        const bumpSerial = () => settings.set_int('token-serial', settings.get_int('token-serial') + 1);

        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'preferences-system-symbolic'});
        window.add(page);

        // ---------- Servidor y origen ----------
        const server = new Adw.PreferencesGroup({title: 'Servidor'});
        page.add(server);

        const hostRow = new Adw.EntryRow({
            title: 'Servidor de GitHub (vacio = github.com, p. ej. empresa.ghe.com)',
            text: settings.get_string('github-host'),
            show_apply_button: true,
        });
        hostRow.connect('apply', () => {
            const host = normalizeHost(hostRow.text);
            hostRow.text = host;
            if (host !== settings.get_string('github-host')) {
                settings.set_string('github-host', host);
                settings.set_string('github-login', '');
                status.subtitle = 'Sin comprobar';
                toast(host ? `Servidor: ${host}` : 'Servidor: github.com');
            }
        });
        server.add(hostRow);

        const sourceRow = new Adw.ComboRow({
            title: 'Origen de los datos',
            model: Gtk.StringList.new([
                'Como el IDE (licencias de empresa o personales)',
                'API oficial de facturacion (solo planes personales)',
            ]),
            selected: Math.max(0, SOURCES.indexOf(settings.get_string('data-source'))),
        });
        server.add(sourceRow);

        // ---------- Cuenta de GitHub ----------
        const account = new Adw.PreferencesGroup({title: 'Cuenta de GitHub'});
        page.add(account);

        const ghRow = new Adw.ActionRow({title: 'GitHub CLI (gh)', subtitle: 'Comprobando...'});
        ghRow.subtitle_lines = 3;
        const ghLoginBtn = new Gtk.Button({label: 'Iniciar sesion', valign: Gtk.Align.CENTER});
        const ghBtn = new Gtk.Button({label: 'Importar', valign: Gtk.Align.CENTER, css_classes: ['suggested-action']});
        ghRow.add_suffix(ghLoginBtn);
        ghRow.add_suffix(ghBtn);
        account.add(ghRow);

        const createRow = new Adw.ActionRow({title: 'Crear token en GitHub', activatable: true});
        createRow.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
        createRow.connect('activated', () => Gio.AppInfo.launch_default_for_uri(
            `${webBaseFor(settings.get_string('github-host'))}/settings/personal-access-tokens/new`, null));
        account.add(createRow);

        const tokenRow = new Adw.PasswordEntryRow({title: 'O pega aqui un token y pulsa Intro', show_apply_button: true});
        account.add(tokenRow);

        const tokenState = new Adw.ActionRow({title: 'Token guardado', subtitle: '...'});
        const clearBtn = new Gtk.Button({label: 'Borrar', valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        tokenState.add_suffix(clearBtn);
        account.add(tokenState);

        const status = new Adw.ActionRow({title: 'Estado', subtitle: 'Sin comprobar'});
        const testBtn = new Gtk.Button({label: 'Comprobar', valign: Gtk.Align.CENTER});
        status.add_suffix(testBtn);
        account.add(status);

        const refreshTokenState = async () => {
            try {
                const token = await lookupToken(null);
                const login = settings.get_string('github-login');
                tokenState.subtitle = token
                    ? `Si (termina en ...${token.slice(-4)})${login ? ` - ${login}` : ''}`
                    : 'No';
                clearBtn.sensitive = Boolean(token);
            } catch (e) {
                tokenState.subtitle = e.message;
                clearBtn.sensitive = false;
            }
        };

        const runCheck = async () => {
            testBtn.sensitive = false;
            status.subtitle = 'Comprobando...';
            try {
                const u = await client.fetch(null);
                const used = u.used !== null ? `${formatNumber(u.used)} ${u.unit}` : '';
                const pct = u.pct !== null ? formatPct(u.pct) : (u.unlimited ? 'sin limite individual' : '');
                status.subtitle = `Conectado${u.login ? ` como ${u.login}` : ''}. Ciclo actual: ` +
                    [used, pct].filter(Boolean).join(', ');
            } catch (e) {
                status.subtitle = e.message;
            } finally {
                testBtn.sensitive = true;
                refreshTokenState();
            }
        };
        testBtn.connect('clicked', runCheck);

        const saveToken = async value => {
            await storeToken(value, null);
            settings.set_string('github-login', '');
            bumpSerial();
            toast('Token guardado en el llavero');
            await runCheck();
        };

        tokenRow.connect('apply', async () => {
            const value = tokenRow.text.trim();
            if (!/^[A-Za-z0-9_]{20,}$/.test(value)) {
                toast('Eso no parece un token de GitHub');
                return;
            }
            try {
                tokenRow.text = '';
                await saveToken(value);
            } catch (e) {
                toast(e.message);
            }
        });

        // ---------- GitHub CLI ----------
        const ghHost = () => settings.get_string('github-host') || 'github.com';
        let loginCancellable = null;

        const refreshGh = async () => {
            if (loginCancellable)
                return;
            ghRow.subtitle = 'Comprobando...';
            const st = await ghAuthStatus(ghHost());
            if (!st.installed) {
                ghRow.subtitle = st.error;
                ghLoginBtn.visible = false;
                ghBtn.sensitive = false;
                return;
            }
            ghLoginBtn.visible = true;
            ghLoginBtn.label = st.loggedIn ? 'Cambiar cuenta' : 'Iniciar sesion';
            ghBtn.sensitive = st.loggedIn;
            ghRow.subtitle = st.loggedIn
                ? `Sesion iniciada en ${ghHost()}${st.login ? ` como ${st.login}` : ''}`
                : `Sin sesion en ${ghHost()}${st.error ? ` (${st.error})` : ''}`;
        };

        const importFromGh = async () => {
            await saveToken(await tokenFromGhCli(ghHost()));
        };

        ghBtn.connect('clicked', async () => {
            ghBtn.sensitive = false;
            try {
                await importFromGh();
            } catch (e) {
                status.subtitle = e.message;
            } finally {
                ghBtn.sensitive = true;
            }
        });

        ghLoginBtn.connect('clicked', async () => {
            // Segundo clic durante el inicio de sesion = cancelar.
            if (loginCancellable) {
                loginCancellable.cancel();
                return;
            }
            loginCancellable = new Gio.Cancellable();
            ghLoginBtn.label = 'Cancelar';
            ghBtn.sensitive = false;
            ghRow.subtitle = 'Pidiendo codigo a GitHub...';
            try {
                await ghLogin(ghHost(), {
                    cancellable: loginCancellable,
                    onCode: (code, url) => {
                        let copied = true;
                        try {
                            // En GJS el metodo es set(); set_text() no esta expuesto.
                            window.get_clipboard().set(code);
                        } catch {
                            copied = false;
                        }
                        let opened = true;
                        try {
                            Gio.AppInfo.launch_default_for_uri(url, null);
                        } catch {
                            opened = false;
                        }
                        ghRow.subtitle = `Codigo ${code}${copied ? ' (copiado)' : ''}. ` +
                            (opened ? 'Pegalo en el navegador y autoriza el acceso.' : `Abre ${url}, pegalo y autoriza el acceso.`);
                    },
                });
                loginCancellable = null;
                toast(`Sesion iniciada en ${ghHost()}`);
                await importFromGh();
            } catch (e) {
                toast(e.message);
            } finally {
                loginCancellable = null;
                await refreshGh();
            }
        });

        handlerIds.push(settings.connect('changed::github-host', refreshGh));
        window.connect('close-request', () => {
            loginCancellable?.cancel();
            return false;
        });
        refreshGh();

        clearBtn.connect('clicked', async () => {
            try {
                await clearToken(null);
                settings.set_string('github-login', '');
                bumpSerial();
                status.subtitle = 'Sin comprobar';
                await refreshTokenState();
                toast('Token borrado del llavero');
            } catch (e) {
                toast(e.message);
            }
        });
        refreshTokenState();

        // ---------- Plan ----------
        const plan = new Adw.PreferencesGroup({
            title: 'Plan',
            description: 'La API de GitHub da lo consumido pero no la asignacion del plan, asi que se indica aqui. ' +
                'Las cifras de los planes son las de noviembre de 2026; si tu pagina de facturacion muestra otra, ajustala.',
        });
        page.add(plan);

        const billing = new Adw.ComboRow({
            title: 'Tipo de facturacion',
            subtitle: 'AI credits desde junio de 2026. Peticiones premium solo en planes anuales antiguos.',
            model: Gtk.StringList.new(['AI credits', 'Peticiones premium (plan anual antiguo)']),
            selected: Math.max(0, BILLING_TYPES.indexOf(settings.get_string('billing-type'))),
        });
        plan.add(billing);

        const presetRow = new Adw.ComboRow({title: 'Plan'});
        plan.add(presetRow);

        const allowanceRow = new Adw.SpinRow({
            title: 'Asignacion mensual',
            subtitle: '0 = mostrar solo lo consumido, sin porcentaje',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 1000000, step_increment: 100, page_increment: 1000}),
        });
        settings.bind('monthly-allowance', allowanceRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        plan.add(allowanceRow);

        let syncing = false;
        const presets = () => PLAN_PRESETS[settings.get_string('billing-type')] ?? [];
        const syncPresets = () => {
            syncing = true;
            const list = presets();
            presetRow.model = Gtk.StringList.new([...list.map(p => p.label), 'Personalizado']);
            const idx = list.findIndex(p => p.allowance === settings.get_int('monthly-allowance'));
            presetRow.selected = idx >= 0 ? idx : list.length;
            syncing = false;
        };
        presetRow.connect('notify::selected', () => {
            if (syncing)
                return;
            const p = presets()[presetRow.selected];
            if (p)
                settings.set_int('monthly-allowance', p.allowance);
        });
        billing.connect('notify::selected', () => {
            settings.set_string('billing-type', BILLING_TYPES[billing.selected]);
            const first = presets()[0];
            if (first && !presets().some(p => p.allowance === settings.get_int('monthly-allowance')))
                settings.set_int('monthly-allowance', first.allowance);
            syncPresets();
            status.subtitle = 'Sin comprobar';
        });
        handlerIds.push(settings.connect('changed::monthly-allowance', syncPresets));
        syncPresets();

        // El grupo "Plan" y el enlace para crear token solo aplican a la API de facturacion:
        // con el origen del IDE, GitHub ya devuelve el limite y la fecha de reinicio.
        const syncSource = () => {
            const billingSource = settings.get_string('data-source') === SOURCE_BILLING;
            plan.visible = billingSource;
            createRow.subtitle = billingSource
                ? 'Fine-grained, Account permissions > Plan > Read-only'
                : 'Fine-grained, Account permissions > Copilot Requests. Si no funciona, usa GitHub CLI';
        };
        sourceRow.connect('notify::selected', () => {
            settings.set_string('data-source', SOURCES[sourceRow.selected]);
            status.subtitle = 'Sin comprobar';
        });
        handlerIds.push(settings.connect('changed::data-source', syncSource));
        syncSource();

        // ---------- Actualizacion y panel ----------
        const panel = new Adw.PreferencesGroup({title: 'Panel'});
        page.add(panel);

        const interval = new Adw.SpinRow({
            title: 'Intervalo de actualizacion',
            subtitle: 'Segundos. Los datos de facturacion de GitHub se actualizan con cierto retraso.',
            adjustment: new Gtk.Adjustment({lower: 300, upper: 7200, step_increment: 60, page_increment: 600}),
        });
        settings.bind('refresh-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        panel.add(interval);

        const positions = ['left', 'center', 'right'];
        const pos = new Adw.ComboRow({
            title: 'Posicion',
            model: Gtk.StringList.new(['Izquierda', 'Centro', 'Derecha']),
            selected: Math.max(0, positions.indexOf(settings.get_string('panel-position'))),
        });
        pos.connect('notify::selected', () => settings.set_string('panel-position', positions[pos.selected]));
        panel.add(pos);

        const reset = new Adw.SwitchRow({title: 'Mostrar dias hasta el reinicio'});
        settings.bind('show-reset-in-panel', reset, 'active', Gio.SettingsBindFlags.DEFAULT);
        panel.add(reset);

        const icon = new Adw.EntryRow({title: 'Icono personalizado (ruta a SVG/PNG, vacio = logo de Copilot)'});
        settings.bind('icon-path', icon, 'text', Gio.SettingsBindFlags.DEFAULT);
        panel.add(icon);

        // ---------- Colores ----------
        const colors = new Adw.PreferencesGroup({title: 'Avisos de color'});
        page.add(colors);

        const warn = new Adw.SpinRow({
            title: 'Amarillo a partir de (%)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 100, step_increment: 5}),
        });
        settings.bind('warn-threshold', warn, 'value', Gio.SettingsBindFlags.DEFAULT);
        colors.add(warn);

        const crit = new Adw.SpinRow({
            title: 'Rojo a partir de (%)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 100, step_increment: 5}),
        });
        settings.bind('critical-threshold', crit, 'value', Gio.SettingsBindFlags.DEFAULT);
        colors.add(crit);
    }
}
