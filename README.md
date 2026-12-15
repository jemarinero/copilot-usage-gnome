# Copilot Usage (extension de GNOME Shell)

Indicador para el panel superior de GNOME que muestra cuanto has consumido de tu GitHub Copilot en el ciclo actual. Funciona con github.com y con GitHub Enterprise Cloud con residencia de datos (`empresa.ghe.com`).

```
[icono] 34% 20d
```

El porcentaje es lo consumido sobre tu limite, y "20d" es lo que falta para el reinicio. Si tu empresa no te ha fijado un limite individual, el panel muestra los creditos consumidos en lugar del porcentaje. Al pulsarlo se abre un menu con el detalle, la fecha de reinicio y, con la API de facturacion, los tres modelos que mas han consumido.

Compatible con GNOME Shell 45 a 50.

## Instalacion rapida

```bash
git clone https://github.com/jemarinero/copilot-usage-gnome.git
cd copilot-usage-gnome
./install.sh
# Cerrar sesion y volver a entrar (Wayland)
gnome-extensions enable copilot-usage@josue.dev
```

Para actualizar: `git pull && ./install.sh` y volver a iniciar sesion.

## Por que no hay ventanas de 5 horas y 7 dias

Copilot no funciona como Claude. Desde el 1 de junio de 2026 se factura con AI credits (1 credito = 0,01 USD), con una asignacion por ciclo de facturacion. Los planes anuales contratados antes pueden seguir con el modelo antiguo de peticiones premium. La extension soporta los dos.

## Servidor

En Preferencias > Servidor:

- Vacio: github.com (API en `api.github.com`).
- `empresa.ghe.com`: GitHub Enterprise Cloud con residencia de datos (API en `api.empresa.ghe.com`).
- Cualquier otro nombre se trata como GitHub Enterprise Server (API en `https://servidor/api/v3`).

Se puede pegar la URL completa; la extension se queda con el nombre del servidor.

## Origenes de datos

### Como el IDE (licencias de empresa o personales)

Consulta `GET {api}/copilot_internal/user`, lo mismo que usan VS Code, JetBrains y el resto de IDE para su indicador de cuota. Devuelve el limite, lo consumido y la fecha de reinicio, asi que no hay que configurar el plan.

- Es el unico camino si tu licencia de Copilot la gestiona una empresa: GitHub no ofrece una API oficial para que cada miembro consulte su propio consumo (solo la pagina "Copilot settings > Usage" y los IDE).
- No esta documentado: puede cambiar sin aviso. El parser lee los campos con tolerancia (`entitlement`, `quota_remaining`, `percent_remaining`, `credits_used`, `unlimited`).
- Si tu empresa no te ha fijado presupuesto individual (`unlimited`), consumes de la bolsa comun y solo se muestran los creditos consumidos.

Token, en este orden de preferencia:

1. **GitHub CLI desde Preferencias**: la fila "GitHub CLI (gh)" muestra si tienes sesion en tu servidor. Si no, pulsa "Iniciar sesion": se abre el navegador, el codigo de un solo uso se copia al portapapeles, lo pegas, autorizas, y la extension importa el token sola. Si ya tenias sesion, pulsa "Importar".
2. Un token fine-grained de tu servidor con el permiso de cuenta "Copilot Requests". No esta confirmado que este endpoint lo acepte; si da error, usa el punto 1.

Desde terminal, el estado de la sesion de gh se ve con `gh auth status --hostname empresa.ghe.com`.

### API oficial de facturacion (solo planes personales)

Usa la API documentada de facturacion de GitHub:

- `GET {api}/user` para saber tu usuario (solo la primera vez).
- `GET {api}/users/{usuario}/settings/billing/ai_credit/usage?year=&month=` (o `premium_request/usage` en el modelo antiguo).

La respuesta trae lo consumido por modelo (`grossQuantity`), lo cubierto por la asignacion (`discountQuantity`) y lo facturado aparte (`netQuantity`, `netAmount`), pero no la asignacion del plan, asi que se indica en Preferencias.

- Solo funciona si el plan de Copilot lo pagas tu.
- Token fine-grained con el permiso de cuenta **Plan** en solo lectura (no necesita acceso a repositorios).
- Los datos de facturacion se actualizan con cierto retraso.

Asignaciones de partida (noviembre de 2026; si tu pagina de facturacion dice otra cosa, cambiala):

| Plan | AI credits / mes | Peticiones premium (plan anual antiguo) |
|---|---|---|
| Copilot Pro | 1.500 | 300 |
| Copilot Pro+ | 7.000 | 1.500 |
| Copilot Max | 20.000 | - |

## Configuracion rapida (empresa en GHE.com)

Requiere GitHub CLI instalado (`sudo dnf install gh`). Todo lo demas se hace en Preferencias (`gnome-extensions prefs copilot-usage@josue.dev`):

1. Servidor: `empresa.ghe.com` y pulsa Intro.
2. Origen de los datos: "Como el IDE".
3. GitHub CLI: "Iniciar sesion" (o "Importar" si ya tenias sesion).
4. "Comprobar".

El token se guarda en el llavero del sistema (GNOME Keyring / KWallet), nunca en texto plano.

## Llavero en Fedora 45 (oo7-daemon)

Fedora 45 sustituye gnome-keyring por oo7-daemon como servicio de llavero. Si el servicio se reinicia o cambia durante la sesion, la extension descarta la conexion antigua y se reconecta sola. Si aun asi el menu dice que el llavero no responde:

```bash
systemctl --user status oo7-daemon.service
systemctl --user enable --now oo7-daemon.service   # y volver a iniciar sesion
```

Si tras la migracion el token no aparece ("Token guardado: No"), vuelve a importarlo en Preferencias con GitHub CLI.

## Instalacion

```bash
./install.sh
# Cerrar sesion y volver a entrar (Wayland)
gnome-extensions enable copilot-usage@josue.dev
```

O con el zip:

```bash
gnome-extensions install --force copilot-usage@josue.dev.shell-extension.zip
```

## Publicar una version

El workflow `.github/workflows/release.yml` pasa las pruebas, comprueba la sintaxis y el esquema, empaqueta la extension y crea la release con `copilot-usage@josue.dev.shell-extension.zip` y las instrucciones de instalacion. Dos formas:

- **Desde la web**: pestaña **Actions > Release > Run workflow**, escribe la version (por ejemplo `1.0.0`) y pulsa **Run workflow**. Crea la etiqueta `v1.0.0` y la release.
- **Con git**: `git tag v1.0.0 && git push origin v1.0.0`

La version aparece en la app Extensiones (`version-name` en el metadata del zip). Con la version vacia solo empaqueta y deja el zip como artefacto de la ejecucion, sin publicar nada.

## Desarrollo

```bash
# Shell anidada (GNOME 49+; en 45-48: dbus-run-session -- gnome-shell --nested --wayland)
dbus-run-session gnome-shell --devkit --wayland

# Logs
journalctl -f -o cat /usr/bin/gnome-shell | grep copilot-usage

# Pruebas de la logica (sin GNOME)
node tests/usage.test.mjs
```

## Icono

Por defecto se usa el logo de GitHub Copilot (`icons/copilot-symbolic.svg`). Al ser un icono simbolico, GNOME lo colorea segun el tema del panel (blanco en el panel oscuro). Para usar otro, indica la ruta de un SVG o PNG en "Icono personalizado".

Si algun dia publicas la extension en extensions.gnome.org, revisa antes las condiciones de uso de marca de GitHub, porque el logo es una marca registrada.

## Requisitos

- GNOME Shell 45 a 50.
- libsecret con sus bindings de GObject Introspection (de serie en Fedora; en Debian/Ubuntu: `gir1.2-secret-1`).
- GitHub CLI (`gh`) para el origen "Como el IDE" (recomendado).

## Estructura

```
copilot-usage@josue.dev/
  metadata.json
  extension.js      indicador y menu
  prefs.js          preferencias (token, plan, panel)
  lib/usage.js      calculos y formato, sin dependencias de GNOME
  lib/bar.js        barra de progreso (Cairo)
  lib/client.js     peticiones a la API de GitHub (Soup 3), dos origenes
  lib/gh.js         GitHub CLI: estado, inicio de sesion e importacion del token
  lib/secret.js     token en el llavero (libsecret)
  stylesheet.css
  icons/copilot-symbolic.svg
  schemas/org.gnome.shell.extensions.copilot-usage.gschema.xml
```
