// Integracion con GitHub CLI (gh): estado de la sesion, inicio de sesion por navegador
// e importacion del token. Solo se usa desde las preferencias.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {normalizeHost, webBaseFor, parseGhAuthStatus, parseDeviceLine} from './usage.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.Subprocess.prototype, 'wait_async');
Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');

const NOT_INSTALLED = 'No se encuentra el comando "gh". Instala GitHub CLI (dnf install gh).';

function hostOf(host) {
    return normalizeHost(host) || 'github.com';
}

function spawn(argv, flags) {
    try {
        return Gio.Subprocess.new(argv, flags);
    } catch {
        throw new Error(NOT_INSTALLED);
    }
}

async function run(argv) {
    const proc = spawn(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [stdout, stderr] = await proc.communicate_utf8_async(null, null);
    return {ok: proc.get_successful(), stdout: (stdout ?? '').trim(), stderr: (stderr ?? '').trim()};
}

/** {installed, loggedIn, login, error} para el servidor indicado. */
export async function ghAuthStatus(host) {
    const h = hostOf(host);
    let res;
    try {
        res = await run(['gh', 'auth', 'status', '--hostname', h, '--json', 'hosts']);
    } catch (e) {
        return {installed: false, loggedIn: false, login: '', error: e.message};
    }
    let json = null;
    try {
        json = JSON.parse(res.stdout);
    } catch {
        // gh antiguo sin --json: se usa el codigo de salida.
        return {installed: true, loggedIn: res.ok, login: '', error: res.ok ? '' : res.stderr.split('\n')[0]};
    }
    return {installed: true, ...parseGhAuthStatus(json, h)};
}

/** Token de gh para el servidor indicado. */
export async function tokenFromGhCli(host) {
    const h = hostOf(host);
    const res = await run(['gh', 'auth', 'token', '--hostname', h]);
    if (!res.ok || !res.stdout) {
        const detail = res.stderr.split('\n')[0];
        throw new Error(`gh no tiene sesion en ${h}. Pulsa "Iniciar sesion"${detail ? ` (${detail})` : ''}`);
    }
    return res.stdout;
}

/**
 * Inicia sesion con "gh auth login --web" sin terminal.
 * Llama a onCode(code, url) en cuanto gh da el codigo de un solo uso; la promesa
 * se resuelve cuando el usuario autoriza en el navegador y gh guarda el token.
 */
export async function ghLogin(host, {onCode, cancellable = null} = {}) {
    const h = hostOf(host);
    const proc = spawn(
        ['gh', 'auth', 'login', '--hostname', h, '--web', '--skip-ssh-key'],
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);

    // Intro por si gh pregunta "Press Enter to open ... in your browser".
    try {
        const stdin = proc.get_stdin_pipe();
        stdin.write_bytes(new GLib.Bytes(new TextEncoder().encode('\n')), null);
        stdin.close(null);
    } catch {
        // Si gh ya ha cerrado la entrada no importa.
    }

    const cancelId = cancellable ? cancellable.connect(() => proc.force_exit()) : 0;
    const stream = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe(), close_base_stream: true});
    const lines = [];
    let notified = false;
    try {
        for (;;) {
            // Con el mismo cancellable, cancelar corta tambien la lectura al momento.
            const [bytes] = await stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable);
            if (bytes === null)
                break;
            const line = new TextDecoder().decode(bytes);
            lines.push(line);
            const {code, url} = parseDeviceLine(line);
            if (code && !notified) {
                notified = true;
                onCode?.(code, url ?? `${webBaseFor(h)}/login/device`);
            }
        }
        await proc.wait_async(null);
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw new Error('Inicio de sesion cancelado');
        throw e;
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
    }

    if (cancellable?.is_cancelled())
        throw new Error('Inicio de sesion cancelado');
    if (!proc.get_successful()) {
        const last = lines.map(l => l.trim()).filter(Boolean).pop() ?? '';
        throw new Error(`gh no ha podido iniciar sesion en ${h}${last ? `: ${last}` : ''}`);
    }
}
