# openbot-terminal

Cliente de terminal para OpenBot. Corre dentro de un multiplexor (Herdr, Rex,
tmux, o cualquier terminal) y muestra el estado de cada agente, la conversación
y los permisos que esperan una respuesta.

Dos cosas que aporta:

- **Un panel interactivo** para chatear con los agentes, responder preguntas y
  aprobar o rechazar permisos, sin la aplicación de escritorio.
- **OSC 7501** (Program Status Protocol, revisión 0.4) para que la terminal
  muestre el estado de cada agente por panel: `idle`, `working`, `done`,
  `blocked` y `error`.

No tiene dependencias. La conexión local funciona con Node.js 18 o más; la conexión remota necesita Node.js 22 o más.

## Requisitos

- Node.js 18 o más para el modo local, o Node.js 22 o más para el modo remoto.
- En modo local, OpenBot corriendo con al menos un agente que tenga **Local scripts**
  activado. El cliente lee la carpeta de automatización para obtener la URL y el
  token:

  | Sistema | Carpeta |
  | --- | --- |
  | macOS | `~/Library/Application Support/OpenBot/automation` |
  | Linux | `$XDG_CONFIG_HOME/OpenBot/automation` o `~/.config/OpenBot/automation` |
  | Windows | `%APPDATA%\OpenBot\automation` |

  Si OpenBot no está corriendo o ningún agente tiene Local scripts activado,
  el cliente lo dice y no intenta adivinar.
- En modo remoto, una cuenta de OpenBot y un servidor de la cuenta con
  `team-relay-v1`. El cliente pide un código por correo; no usa la contraseña
  ni las claves de la aplicación de escritorio.

## Instalación

```sh
cd openbot-tui
node openbot-terminal.mjs help
```

Para instalarlo como comando global:

```sh
npm install -g .
```

## Uso

```sh
# Panel con la lista de agentes, la conversación y los permisos.
openbot-terminal

# Un agente por panel: así se usa en un multiplexor.
openbot-terminal watch Desarrollador

# Una sola lectura, con código de salida 3 si algún agente espera a una persona.
openbot-terminal status
openbot-terminal status --json

# Solo los registros OSC 7501, sin interfaz.
openbot-terminal osc --once --force-osc

# Archivo de configuración.
openbot-terminal config path
openbot-terminal config init
openbot-terminal config show
```

### Servidor remoto

El comando `--server` usa la cuenta de OpenBot, Signal y el relay cifrado
`team-relay-v1`. No hace falta una URL ni que el servidor escuche en internet.

```sh
# Iniciar sesión: OpenBot envía un código al correo.
openbot-terminal login <email>
openbot-terminal verify <código>

# Ver los servidores de la cuenta.
openbot-terminal servers

# Panel, lectura o vigilancia contra un servidor y un agente.
openbot-terminal --server "<nombre|id>"
openbot-terminal status --server "<nombre|id>" --json
openbot-terminal watch "<agente>" --server "<nombre|id>"
```

Se pueden abrir varios paneles contra servidores y agentes distintos: cada
proceso elige su servidor con `--server` y su agente con `--agent` o como
argumento de `watch`.

La sesión de cuenta y la clave del cliente remoto se guardan por separado en
la carpeta de OpenBot, con permisos `0600`:

- `~/.config/OpenBot/terminal/remote-auth.json`
- `~/.config/OpenBot/terminal/remote-identity.json`

En macOS y Windows usan la misma carpeta del perfil que `config.json`.
`OPENBOT_TERMINAL_ACCOUNT_FILE` y `OPENBOT_TERMINAL_IDENTITY_FILE` cambian esas
rutas.

### En Herdr, Rex o tmux

Cada panel corre un agente y el multiplexor muestra el estado de cada uno:

```sh
# tmux: un panel por agente.
tmux new-window -nMovies 'openbot-terminal watch Movies'
tmux new-window -nNews   'openbot-terminal watch News'
tmux new-window -nSales  'openbot-terminal watch Sales'
```

El comando `watch` siempre usa el modo de un solo agente, porque el estado se
reporta en el registro raíz de la terminal.

> **Nota sobre tmux.** tmux no reenvía secuencias OSC 7501 a la terminal que lo
> contiene. Herdr y Rex sí. Con tmux, el estado se ve dentro del panel del
> cliente (el encabezado y la barra lateral), pero no en el borde de la
> ventana.

### Con muchos agentes en un panel

El modo por defecto es un panel con la lista de agentes a la izquierda y la
conversación del agente seleccionado a la derecha. `Tab` y `Shift+Tab` cambian
de agente. Cuando el panel es angosto (menos de 68 columnas) la lista se
oculta y queda solo la conversación.

## Teclas

| Tecla | Acción |
| --- | --- |
| `Tab` / `Shift+Tab` | Agente siguiente o anterior |
| `Ctrl+B` | Mostrar u ocultar el panel de agentes |
| `PgUp` / `PgDn` | Desplazar la conversación |
| `Alt+↑` / `Alt+↓` | Desplazar de a una línea |
| `Ctrl+G` | Ver las preguntas pospuestas |
| `Ctrl+A` | Ver los permisos pospuestos |
| `Enter` | Enviar el mensaje |
| `Ctrl+J` | Nueva línea dentro del mensaje |
| `↑` / `↓` | Historial de mensajes enviados |
| `Ctrl+U` / `Ctrl+K` | Borrar hasta el inicio o hasta el final de la línea |
| `Ctrl+W` | Borrar la palabra anterior |
| `Ctrl+C` / `Ctrl+Q` | Salir |

En una pregunta: `↑` y `↓` eligen, `1` a `9` responden, `Espacio` marca una
opción (pregunta de opción múltiple) y `Enter` envía. `Esc` pospone la
pregunta.

En un permiso: `A` aprueba, `R` rechaza y `Esc` pospone.

Todas las teclas se pueden cambiar en `config.json` (ver `keys`).

## Configuración

El archivo vive en la carpeta del perfil de OpenBot:

| Sistema | Ruta |
| --- | --- |
| macOS | `~/Library/Application Support/OpenBot/terminal/config.json` |
| Linux | `$XDG_CONFIG_HOME/OpenBot/terminal/config.json` o `~/.config/OpenBot/terminal/config.json` |
| Windows | `%APPDATA%\OpenBot\terminal\config.json` |

Se puede cambiar con `--config <archivo>` o con la variable de entorno
`OPENBOT_TERMINAL_CONFIG`. `openbot-terminal config init` crea un archivo con
los valores por defecto y `openbot-terminal config show` muestra la
configuración efectiva.

| Opción | Por defecto | Qué hace |
| --- | --- | --- |
| `intervalMs` | `1000` | Cada cuánto se consulta el estado (250 a 60000). |
| `layout` | `auto` | `auto`, `dashboard` o `single`. `auto` decide por el ancho. |
| `sidebarWidth` | `30` | Ancho del panel de agentes (18 a 60). |
| `theme` | `default` | `default`, `contrast` o `mono`. |
| `color` | `true` | `false` quita los colores. `NO_COLOR=1` también. |
| `colors` | `{}` | Colores por rol, por ejemplo `{"working": "cyan"}`. |
| `glyphs` | ver ejemplo | Los símbolos que muestran el estado. |
| `labels` | ver ejemplo | Los textos de la interfaz. |
| `osc.enabled` | `true` | `false` no emite OSC 7501. |
| `osc.app` | `openbot` | Identificador del programa en los registros. |
| `osc.title` | `""` | Etiqueta del registro raíz. Vacío usa el nombre del agente o "OpenBot". |
| `osc.agents` | `true` | `false` emite solo el registro raíz, sin un registro por agente. |
| `keys` | ver ejemplo | Las teclas de la interfaz. |
| `transcriptLimit` | `200` | Cuántos mensajes se guardan (20 a 2000). |
| `readonly` | `false` | `true` no envía mensajes ni responde preguntas o permisos. |

Un ejemplo completo está en [`config.example.json`](config.example.json).

Las opciones desconocidas o con el tipo equivocado no rompen el cliente: se
avisa por la salida de error y se usa el valor por defecto.

## OSC 7501

El cliente escribe secuencias OSC 7501 para que la terminal sepa qué está
haciendo cada agente.

| Estado de OpenBot | Registro OSC | Notas |
| --- | --- | --- |
| `ready` | `idle` | `msg=Listo para trabajar` |
| `working` | `working` | `msg=Trabajando` |
| `queued` | `working` | `msg=En cola (N)` |
| `needs-person` por un permiso | `blocked` con `kind=permission` | `msg=Permiso: <comando>` |
| `needs-person` por una pregunta | `blocked` con `kind=question` | `msg=Pregunta: <texto>` |
| `needs-person` por el navegador | `blocked` con `kind=permission` | `msg=Requiere acción en OpenBot (navegador)` |
| Turno terminado | `done` | `msg` con la última respuesta |
| Entrega fallida | `error` | `msg` con el motivo |

En el modo de panel hay un registro raíz (el estado agregado de todos los
agentes) y un registro hijo por agente (`id=ag-<hash>`). El registro raíz lleva
`app=openbot`; los hijos lo heredan. En el modo `watch` hay un solo registro
raíz con `title=OpenBot · <agente>`.

Al salir, el cliente envía `state=clear` para borrar los registros.

Detalles que importan:

- El cliente no hace *feature detection*: manda los registros sin preguntar,
  como permite el protocolo.
- Los registros que no cambian no se repiten.
- `msg` y `title` van en base64, sin caracteres de control.
- Los identificadores de agente se hashean a 10 caracteres porque el protocolo
  limita cada segmento a 32 bytes.
- Las preguntas *detached* (las que no bloquean el turno) no bloquean el
  cliente ni abren el panel solas: se ven con `Ctrl+G`.

### Comprobación manual

```sh
openbot-terminal osc --once --force-osc | cat -v
```

## Historial de la conversación

En un servidor remoto, el cliente lee el historial con
`GET /v1/agents/:agentId/conversation-page` y recorre las páginas anteriores
hasta el límite de mensajes de la configuración. Las preguntas y los permisos
pendientes salen del estado de los agentes que envía el servidor.

En modo local, el cliente usa `GET /v1/agents/:agentId/conversation?limit=N`
si el servidor la expone. Si no existe, no falla: usa solo la conversación de
esta sesión y avisa con una línea tenue arriba del chat. Lo que se ve entonces
es lo que se escribió y lo que devolvió cada entrega, no el historial completo.

## Problemas frecuentes

**"OpenBot no está corriendo, o ningún agente tiene Local scripts activado".**
Faltan los archivos `url` y `token` en la carpeta de automatización. Abrí
OpenBot y activá Local scripts en el agente.

**"No hay agentes con Local scripts activados".**
La API responde, pero la lista de agentes está vacía.

**La terminal no muestra el estado.**
Comprobá que la terminal soporte OSC 7501 (Herdr y Rex sí). Con tmux, las
secuencias OSC no salen del multiplexor.

**El chat sale cortado.**
El panel calcula el ancho de la lista de agentes. Bajalo con
`--sidebar-width 22` o poné `layout: "single"`.

**Se ve "Tu versión de OpenBot no expone el historial".**
Esperado: falta la ruta de lectura de la conversación.

**El cliente no escribe nada en la salida estándar.**
`status` y `osc` escriben en la salida estándar; los avisos de configuración
van a la salida de error.

## Pruebas

```sh
node --test "test/*.test.mjs"
node --test poc/remote-transport.test.mjs
```

Las pruebas usan un servidor falso de Local scripts y una red falsa de cuentas,
Signal, relay y host remoto, así que no necesitan OpenBot corriendo. Hay pruebas
unitarias y una prueba de integración con pseudo terminal que verifica la
pantalla alternativa, las teclas y los registros OSC. La prueba de pseudo
terminal necesita que `node` esté en el `PATH`.

## Licencia

PolyForm Noncommercial 1.0.0, igual que el resto de OpenBot.
