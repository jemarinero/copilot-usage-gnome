// Guarda el token de GitHub en el llavero del sistema (Secret Service: oo7-daemon,
// GNOME Keyring o KWallet, via libsecret).
// Secret se importa de forma dinamica para que, si falta libsecret, el error sea claro
// y no impida cargar la extension.

const ATTRS = {kind: 'github-token'};
let _schema = null;

async function lib() {
    let Secret;
    try {
        Secret = (await import('gi://Secret')).default;
    } catch {
        throw new Error('Falta libsecret (paquete libsecret / gir1.2-secret-1). No se puede usar el llavero.');
    }
    if (!_schema) {
        _schema = new Secret.Schema('dev.josue.CopilotUsage', Secret.SchemaFlags.NONE, {
            kind: Secret.SchemaAttributeType.STRING,
        });
    }
    return Secret;
}

function call(fn, finish, ...args) {
    return new Promise((resolve, reject) => {
        fn(...args, (_s, res) => {
            try {
                resolve(finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/**
 * Errores que indican que la conexion guardada con el llavero ya no vale: el servicio se ha
 * reiniciado o lo ha sustituido otro (por ejemplo, Fedora 45 cambio gnome-keyring por
 * oo7-daemon). GNOME Shell es un proceso de larga duracion y libsecret no se reconecta solo.
 */
export function isStaleSecretServiceError(e) {
    const msg = String(e?.message ?? e ?? '');
    return /session\b.*does not exist|No such (object|interface|secret collection)|UnknownObject|UnknownMethod|ServiceUnknown|was not provided by any \.service|has no owner|NoReply|disconnected|Remote peer/i.test(msg);
}

const SERVICE_DOWN = 'El servicio de llavero no responde. En Fedora 45 ejecuta: ' +
    'systemctl --user enable --now oo7-daemon.service y vuelve a iniciar sesion.';

/** Ejecuta una operacion del llavero; si la conexion esta caducada, la rehace y reintenta una vez. */
async function withReconnect(op) {
    const Secret = await lib();
    try {
        return await op(Secret);
    } catch (e) {
        if (!isStaleSecretServiceError(e))
            throw e;
        // Descarta la conexion compartida (y su sesion) para que libsecret abra una nueva.
        try {
            Secret.Service.disconnect();
        } catch {
            // Versiones muy antiguas de libsecret: se reintenta igualmente.
        }
        try {
            return await op(Secret);
        } catch (e2) {
            if (isStaleSecretServiceError(e2))
                throw new Error(SERVICE_DOWN);
            throw e2;
        }
    }
}

export function lookupToken(cancellable = null) {
    return withReconnect(S =>
        call(S.password_lookup, S.password_lookup_finish, _schema, ATTRS, cancellable));
}

export function storeToken(value, cancellable = null) {
    return withReconnect(S =>
        call(S.password_store, S.password_store_finish,
            _schema, ATTRS, S.COLLECTION_DEFAULT, 'Copilot Usage: token de GitHub', value, cancellable));
}

export function clearToken(cancellable = null) {
    return withReconnect(S =>
        call(S.password_clear, S.password_clear_finish, _schema, ATTRS, cancellable));
}
