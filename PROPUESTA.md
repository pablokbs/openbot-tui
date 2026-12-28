# Propuesta: cliente de terminal para OpenBot

Documento de diseño para el cliente de terminal y la emisión de OSC 7501.
Está escrito en español porque el equipo trabaja en español.

## 1. Resumen

Se propone un cliente de terminal (`openbot-terminal`) que:

1. Muestra todos los agentes de OpenBot en un panel, con su estado, la
   conversación activa, las preguntas pendientes y los permisos que esperan una
   respuesta.
2. Permite trabajar con muchos agentes en paralelo, uno por panel de un
   multiplexor (Herdr, Rex, tmux).
3. Emite secuencias **OSC 7501** (Program Status Protocol, revisión 0.4) para
   que la terminal muestre el estado de cada agente sin interfaz adicional.
4. Es configurable por archivo, para poder adaptarlo a cada terminal y a cada
   forma de trabajar.

El cliente es un programa aparte, sin dependencias, que habla con la API de
**Local scripts** que OpenBot ya expone. No cambia nada de la aplicación de
escritorio ni de su protocolo: usa las rutas existentes.

## 2. Demanda

Hay dos issues abiertos que piden lo mismo.

**#24043 — "[Feature]: Terminal (TUI) client for chatting with agents"**
(abierto, `enhancement`, `needs-triage`, `from-app`, `indexed`, nivel `C`)

> La aplicación de escritorio es pesada para una laptop. El servidor sin
> interfaz ya existe, pero no hay forma de chatear con los agentes desde una
> terminal.
>
> Agregar una interfaz de terminal liviana para chatear con los agentes, leer
> las tareas y aprobar acciones, como alternativa a la aplicación de escritorio.

Lo reportó un usuario de Windows 10 con OpenBot 0.82.0. El primer comentario
(16 de diciembre) pide lo mismo para otro caso: un servidor OpenBot siempre
encendido en una Mac y una laptop liviana como cliente SSH.

**#42499 — "[Feature]: Interactive terminal CLI client connected to a remote
OpenBot server"** (cerrado como duplicado el 27 de diciembre)

> `openbot-cli` está pensado para scripts de una vez en la máquina del
> servidor, no para sesiones interactivas desde otra estación. Quien tiene
> OpenBot en un VPS y quiere trabajar de forma interactiva desde su terminal
> tiene que usar la aplicación gráfica o cambiar a otro agente de terminal que
> no tiene los agentes de OpenBot, ni la memoria, ni el contexto compartido.

Los dos pedidos son el mismo: **un cliente de terminal que hable con los
agentes de OpenBot**. La diferencia es que el segundo pide además que se
pueda conectar a un servidor remoto, no solo a la máquina local.

No hay en el repositorio ningún issue sobre OSC 7501, Herdr, Rex o
multiplexadores. Los resultados parecidos que aparecen al buscar ("live wall",
"contador de agentes trabajando", "vista de chat compacta") son pedidos de la
interfaz de escritorio, no del cliente de terminal. Esta propuesta no los
duplica: los cubre por otro lado, desde la terminal.

## 3. Alcance de la primera versión

Incluido:

- Panel con lista de agentes, conversación, entrada de texto, preguntas y
  permisos.
- Modo `watch` con un agente por panel.
- Comando `status` para scripts, con código de salida 3 cuando un agente espera
  a una persona.
- Comando `osc` que solo emite los registros, sin interfaz.
- Configuración por archivo JSON.
- Emisión de OSC 7501.

Fuera de alcance (por ahora):

- Escribir o modificar agentes desde la terminal.
- Cambiar la configuración de la aplicación de escritorio.
- Conectarse a un servidor remoto de OpenBot: hoy solo se usa la API local.
  Es el pedido de #42499 y necesita una ruta de servidor con autenticación.
- Un protocolo de comandos para automatizar todo desde scripts. El comando
  `status` cubre el caso más común.

## 4. Arquitectura

```
openbot-terminal
├── src/osc7501.mjs   Codifica y escribe los registros OSC 7501.
├── src/status.mjs    Traduce el estado de OpenBot a estados y mensajes.
├── src/config.mjs    Configuración, temas y rutas por plataforma.
├── src/text.mjs      Ancho de caracteres, ajuste de línea y colores.
├── src/keys.mjs      Analiza la entrada del teclado.
├── src/api.mjs       Cliente de la API de Local scripts.
├── src/snapshot.mjs   Una lectura de todos los agentes (comando status).
├── src/render.mjs    Dibuja un cuadro completo a partir del estado.
├── src/app.mjs       Estado de la aplicación: consulta, entrada, permisos.
├── src/tui.mjs       Terminal: pantalla alternativa, lectura de teclas.
└── src/cli.mjs       Argumentos, comandos y códigos de salida.
```

Decisiones:

- **Sin dependencias.** Node.js 18 o más, módulos ES. El cliente tiene que
  arrancar rápido y ser fácil de copiar a otra máquina.
- **El estado vive en `TerminalApp`.** La interfaz y el emisor OSC leen el
  mismo estado, así que nunca muestran cosas distintas.
- **La API es la única fuente de verdad.** El cliente no guarda nada entre
  ejecuciones, salvo el texto que escribe el usuario en esta sesión.
- **Dibujo completo con diferencias.** `tui.mjs` guarda el cuadro anterior y
  escribe solo las líneas que cambiaron.

## 5. La API de Local scripts

El cliente usa las rutas que OpenBot ya expone:

| Ruta | Uso |
| --- | --- |
| `GET /v1/agents` | Lista de agentes con su estado. |
| `GET /v1/agents/:id/pending` | Preguntas, permisos y navegador. |
| `POST /v1/agents/:id/messages` | Enviar un mensaje a un agente. |
| `GET /v1/agents/:id/deliveries/:id` | Estado de una entrega. |
| `POST /v1/agents/:id/prompts/:requestId/answer` | Responder una pregunta. |
| `POST /v1/agents/:id/approvals/:requestId/respond` | Aprobar o rechazar un permiso. |

La URL y el token salen de los archivos `url` y `token` de la carpeta de
automatización. El cliente los vuelve a leer cuando recibe un `401` o un error
de conexión, para tolerar que OpenBot se reinicie y cambie el token.

### 5.1 Ruta propuesta para el historial

Para poder mostrar conversaciones que empiezan antes de esta sesión hace falta
una ruta de lectura. La propuesta es:

```http
GET /v1/agents/:agentId/conversation?limit=200
```

Respuesta:

```json
{
  "messages": [
    {
      "id": "msg_01HX...",
      "turnId": "turn_01HX...",
      "author": "user",
      "text": "Revisá los tests",
      "createdAt": "2026-12-27T12:00:00.000Z",
      "status": "completed",
      "itemType": "text"
    }
  ],
  "cursor": null,
  "hasMore": false
}
```

Reglas:

- `limit` es opcional; por defecto 200, con un máximo de 1000.
- El orden es del mensaje más antiguo al más nuevo.
- `author` es `user`, `assistant`, `agent` o `system`.
- `status` puede ser `completed`, `streaming`, `failed` o `interrupted`.
- `itemType` es `text` por ahora; los demás tipos se pueden filtrar en el
  servidor.

El cliente trata la ruta como opcional: si el servidor responde `404`, `405` o
`501`, sigue funcionando con la conversación de la sesión y lo avisa en la
interfaz. Esto permite publicar el cliente antes que la ruta.

## 6. OSC 7501

### 6.1 Traducción de estados

| Estado de OpenBot | Registro OSC | `kind` | `msg` |
| --- | --- | --- | --- |
| `ready` | `idle` | — | `Listo para trabajar` |
| `working` | `working` | — | `Trabajando` o `Trabajando · N en cola` |
| `queued` | `working` | — | `En cola (N)` |
| `needs-person` con permiso | `blocked` | `permission` | `Permiso: <comando>` |
| `needs-person` con pregunta | `blocked` | `question` | `Pregunta: <texto>` |
| `needs-person` con navegador | `blocked` | `permission` | `Requiere acción en OpenBot (navegador)` |
| turno terminado | `done` | — | última respuesta, o `Tarea terminada` |
| entrega fallida | `error` | — | motivo del fallo |

Una pregunta marcada como `detached` no bloquea el turno del agente: no cambia
el estado a `blocked` y no abre el panel sola. Se ve con `Ctrl+G`.

### 6.2 Registros

- En el modo panel: un registro raíz con el estado agregado y un registro hijo
  por agente. La prioridad del agregado es `blocked` > `working` > `error` >
  `done` > `idle`.
- En el modo `watch`: un solo registro raíz, con `title=OpenBot · <agente>`.
- El identificador de agente se hashea a `ag-<10 hex>` porque el protocolo
  limita cada segmento a 32 bytes y los identificadores de OpenBot son UUID.
- El registro raíz lleva `app=openbot`. Los hijos lo heredan, como permite el
  protocolo.

### 6.3 Límites y cuidados

- No se hace *feature detection*: el protocolo permite mandar los registros sin
  preguntar, y así el cliente no espera una respuesta que puede no llegar.
- Un registro que no cambia no se repite: se compara con el anterior.
- Al salir se manda `state=clear`, que borra el registro raíz y todos sus hijos.
- `msg` y `title` van en base64 y sin caracteres de control.
- El cuadro completo mide menos de 4096 bytes.

### 6.4 Interacción con el multiplexor

| Multiplexor | Soporte |
| --- | --- |
| Herdr | Sí. Muestra el estado en la pestaña y en el selector de sesiones. |
| Rex | Sí. Ídem, y expone el evento `terminal.program_status_changed`. |
| tmux | Parcial. tmux no reenvía OSC 7501 a la terminal exterior. El estado se ve dentro del panel. |
| Terminal común | Sin efecto visible. Los registros se descartan sin romper nada. |

## 7. Configuración

El archivo es JSON y vive en la carpeta del perfil de OpenBot
(`terminal/config.json`). Se puede cambiar con `--config` o con
`OPENBOT_TERMINAL_CONFIG`.

Las opciones desconocidas se ignoran con un aviso en la salida de error, nunca
rompen el arranque. Un valor con el tipo equivocado se reemplaza por el valor
por defecto.

Lo que se puede cambiar: intervalo de consulta, distribución (`auto`,
`dashboard`, `single`), ancho del panel de agentes, tema (`default`, `contrast`,
`mono`), colores por rol, símbolos, textos, activación y etiqueta de OSC,
registros por agente, teclas, cantidad de mensajes guardados y el modo de solo
lectura.

## 8. Pruebas

| Suite | Qué cubre |
| --- | --- |
| `test/osc7501.test.mjs` | Codificación, validación, límites, deduplicación, limpieza. |
| `test/status.test.mjs` | Traducción de estados y agregado del registro raíz. |
| `test/text.test.mjs` | Ancho de caracteres, ajuste de línea, colores. |
| `test/config.test.mjs` | Normalización, temas, rutas, avisos. |
| `test/keys.test.mjs` | Analizador del teclado, pegado, secuencias desconocidas. |
| `test/api.mjs` (en `api.test.mjs`) | Cliente HTTP, errores, relectura del token. |
| `test/render.test.mjs` | Cuadros completos en muchos tamaños de terminal. |
| `test/app.test.mjs` | Consulta, envío, preguntas, permisos, OSC, reconexión. |
| `test/snapshot.test.mjs` | La lectura única del comando `status`. |
| `test/cli.test.mjs` | Argumentos, comandos, códigos de salida. |
| `test/pty.test.mjs` | Integración con pseudo terminal: pantalla, teclas, OSC. |

El servidor falso (`test/fake-openbot.mjs`) implementa la API de Local scripts
en el mismo proceso, así que las pruebas no necesitan OpenBot corriendo.

Estado actual: **149 pruebas, todas pasan**.

## 9. Fases

### Fase 1: el cliente (hecho)

Cliente completo, configuración, OSC 7501 y pruebas. Funciona con la API de
Local scripts que ya existe. El historial de conversaciones anteriores a la
sesión queda fuera.

### Fase 2: la ruta de lectura (segunda iteración)

Agregar `GET /v1/agents/:agentId/conversation` al servidor de Local scripts,
reutilizando el lector de conversaciones que ya usa la Team API. Ver el plan
detallado en la sección 11.

### Fase 3: el cliente remoto (segunda iteración)

Conectar la terminal a un servidor remoto con la cuenta de OpenBot, como hace
la aplicación de escritorio. Ver la sección 11.

### Fase 4: integración con la aplicación

Publicar el cliente dentro del paquete de OpenBot y ofrecerlo desde la
aplicación de escritorio ("Abrir en la terminal"). También puede comercial
como un comando del CLI que ya existe en `resources/cli`.

### Fase 5: automatizar

Un comando `ask` para scripts: enviar un mensaje a un agente y esperar el
resultado con un código de salida. Es el paso natural después de `status`.

## 10. Decisiones abiertas

1. **Servidor remoto.** #42499 pide el mismo cliente pero apuntando a un
   OpenBot que corre en otra máquina. Hoy el cliente lee la URL y el token de
   la carpeta de automatización local, así que solo funciona contra el
   servidor de la misma máquina. Hacen falta dos cosas: una ruta de servidor
   en OpenBot (con autenticación) y una forma de configurarla en el cliente
   (`url` y `token` a mano, o un archivo de perfiles). Es el cambio más grande
   pendiente.
2. **Ruta del historial.** El nombre `conversation` es una propuesta. Si el
   servidor prefiere `messages`, hay que cambiar una línea del cliente.
3. **Formato de las preguntas.** Hoy se asume el formato de las preguntas de
   la aplicación de escritorio: `questions[]` con `options[]`. Si la API
   devuelve otro formato, hay que adaptar el analizador.
4. **Permisos por agente.** Las rutas de respuesta usan el agente, pero el
   permiso trae su propio `agentId`. Hoy manda el del permiso; hay que
   confirmar que nunca difieren.
5. **Límite de la consulta.** `intervalMs` mínimo de 250 ms. Con muchos agentes
   y consultas muy seguidas, la carga sobre OpenBot crece.
6. **`osc.title` por defecto.** Hoy el registro raíz dice "OpenBot" y el modo
   `watch` dice "OpenBot · <agente>". Otra opción es usar el nombre del
   agente en los dos casos.
7. **tmux.** Si el uso de tmux es importante, hace falta un modo aparte que
   escriba el estado en el título de la ventana con OSC 0 o 2, que tmux sí
   reenvía.

## 11. Plan de la segunda iteración

El pedido activo es que el cliente pueda conectarse a un servidor remoto y
que se comporte como la aplicación de escritorio. El historial por Local
scripts queda fuera de esta iteración (ver 11.1).

### 11.1 Historial compartido (descartado en esta iteración)

Decisión: no se toca Local scripts. La terminal remota obtiene el historial
de la Team API (`conversation-page`). Si más adelante se quiere historial
para el servidor local sin la aplicación, se retoma esta sección.

Lo que ya funciona: la terminal escribe en la misma conversación que ve la
aplicación. Lo que faltaba: que la terminal lea lo que se escribe en la
aplicación y el historial anterior.

La causa es que la API de Local scripts no tiene una ruta de lectura de
mensajes. El servidor ya sabe leer conversaciones: la Team API expone
`GET /v1/agents/:agentId/conversation` y `/conversation-page`, y el lector
interno (`ConversationReader.readPageFor`) devuelve los mensajes con id,
autor, texto, fecha, estado y adjuntos.

Cambios propuestos:

1. **Servidor.** Agregar `GET /v1/agents/:agentId/conversation?limit=N&before=<cursor>`
   al servidor de Local scripts (`src/main/automation-server.ts`), con la
   misma autenticación por token y con la conexión al lector de conversaciones
   en `src/main/application-services.ts`. La respuesta sería compatible con
   lo que ya espera el cliente: `messages[]` y cursor de paginación.
   Solo los agentes con Local scripts activado.
2. **Cliente.** Al arrancar y en cada consulta periódica, pedir los últimos
   mensajes y fusionarlos por id con los locales. Si la ruta no existe
   (servidor viejo), seguir como ahora y mostrar el aviso.
   Conservar la reconciliación actual de mensajes enviados. Mostrar los
   mensajes de la aplicación sin duplicar los propios.
3. **Elementos no textuales.** Los mensajes con adjuntos, preguntas o
   bloques de interfaz se muestran como una línea que los resume, no se
   rompe la conversación.
4. **Paginación.** `PgUp` pide la página anterior cuando la ruta devuelve un
   cursor.
5. **Pruebas.** Servidor falso con mensajes escritos desde la aplicación y
   desde la terminal, sin duplicados; prueba de integración con pseudo
   terminal.

Trabajo estimado: chico. Es una ruta nueva y un cambio acotado en el cliente.

### 11.2 Cliente remoto

Cómo se conecta la aplicación de escritorio hoy:

1. Inicia sesión en la cuenta de OpenBot (`api.openbot.run`).
2. Pide la lista de servidores de la cuenta.
3. Crea una sesión para un servidor y obtiene un ticket.
4. Abre Signal (`signal.openbot.run`) y negocia WebRTC o, como alternativa,
   el relay WebSocket cifrado `team-relay-v1`.
5. Habla la Team API sobre esa conexión. Esa API ya tiene conversaciones,
   envío de mensajes, preguntas, permisos y eventos.

El servidor no escucha en internet: toda la conexión pasa por Signal y el
relay o WebRTC. Por eso "pasarle una URL" no alcanza; hay que implementar
un cliente de esa conexión.

Opciones:

| Opción | Qué implica | Ventaja | Costo |
| --- | --- | --- | --- |
| A. Cliente remoto nativo | Login con la cuenta, ticket, Signal y relay cifrado; hablar Team API | Igual que la app; sirve para cualquier servidor de la cuenta, incluso dormido | Alto: reutilizar `packages/team-client` y los contratos, o portar el protocolo |
| B. Puente por la app local | La terminal le pide los datos a la app que ya está conectada | Rápido | Necesita la app abierta en la misma máquina; no cumple el objetivo |
| C. Túnel SSH | Reenviar el puerto local de Local scripts por SSH | Muy rápido en servidores propios | No sirve con servidores alojados; el puerto y el token cambian al reiniciar |

Recomendación: opción A. La Team API ya tiene todo lo que necesita la
terminal, así que el trabajo está en la conexión y el login, no en el
servidor.

Pasos de la opción A:

1. **Prueba de concepto de transporte.** Un cliente Node que inicia sesión
   con código de email, pide la lista de servidores, crea la sesión, recibe
   el ticket, abre Signal, pide el relay `team-relay-v1` y completa el
   saludo de la Team API. Node 24 ya trae WebSocket y criptografía para
   X25519, HKDF, ChaCha20-Poly1305 y Ed25519. Si se prefiere no portar el
   protocolo, el cliente remoto debe vivir dentro del repositorio para
   importar `@openbot/team-client` y los contratos, y se empaqueta con Bun.
2. **Sesiones y configuración.** `openbot-terminal login`, `servers` y
   `--server <nombre>` (o `OPENBOT_TERMINAL_SERVER`). Las credenciales van
   en un archivo separado con permisos `0600`, nunca en `config.json` ni en
   los argumentos. Cada panel de terminal es un proceso independiente: se
   pueden abrir varios contra servidores y agentes distintos.
3. **Transporte intercambiable.** La interfaz actual (`TerminalApp`) habla
   con una capa común: Local scripts para el servidor local y Team API para
   los remotos. Las pantallas, las teclas y OSC 7501 no cambian. El título
   de OSC puede incluir el nombre del servidor para distinguir paneles.
4. **Historial y eventos.** En remoto, la conversación sale de
   `conversation-page` y las novedades llegan por los eventos de la Team
   API; si no, por sondeo. El historial compartido funciona igual que en
   local.
5. **Errores y pruebas.** Servidor apagado o dormido, relay no disponible
   (host en modo de red privada o versión anterior), sesión revocada y
   reconexión. Pruebas con un relay falso y una prueba manual contra un
   servidor real.

Trabajo estimado: alto, varias etapas. La prueba de concepto del paso 1 es
la que confirma que se puede hacer sin tocar el servidor.

### 11.3 Estado de la prueba de concepto

Transporte y cliente remoto integrados, sin dependencias y sin tocar el
repositorio original:

- `src/remote/transport.mjs`: claves X25519 y Ed25519, derivación de claves
  del relay, cifrado ChaCha20-Poly1305, troceado y reensamblado de payloads,
  cliente del relay `team-relay-v1`, saludo y firma de la Team API v2,
  pedidos `http.request`, ACK de eventos y pedido de estado de los agentes
  (`runtime-snapshot-request`). `poc/remote-transport.mjs` lo reexporta.
- `src/remote/signal.mjs`: saludo con Signal, espera de `ready`, pedido de
  `team-relay-request` a los 2 s y lectura del permiso del relay.
- `src/remote/account.mjs`: login con código por correo, verificación,
  sesión de cuenta, lista de servidores, selección de servidor e identidad
  Ed25519 persistente. Los archivos van en
  `~/.config/OpenBot/terminal/remote-auth.json` y
  `remote-identity.json` con permisos `0600`. El token también se puede
  pasar con `OPENBOT_ACCOUNT_TOKEN` y la URL de cuentas con
  `OPENBOT_ACCOUNT_API_URL`.
- `src/remote-api.mjs`: `RemoteOpenBotApi` implementa la misma interfaz que
  `OpenBotApi` del modo local: lista de agentes, preguntas y permisos
  pendientes, conversación paginada, envío de mensajes, respuesta a preguntas
  y permisos. Negocia el protocolo 10 con `capability-baseline-v1`,
  `pending-prompts-v1` y `pending-approval-v1`, y pide el estado de los
  agentes para calcular `ready`, `working` y `needs-person`. El seguimiento
  de entregas no está disponible en remoto y se omite.
- `src/cli.mjs`: comandos `login <email>`, `verify <código>` y
  `servers`; opción `--server <nombre|id>` para `tui`, `watch`,
  `status` y `osc`. Sin `--server` sigue usando Local scripts.
- `poc/remote-poc.mjs`: se mantiene como banco de prueba con `login`,
  `verify`, `hosts` y `probe` (`--host`, `--agent`, `--debug`).
- `poc/fake-openbot.mjs`: red falsa de cuentas, Signal, relay y host para
  las pruebas de transporte y de integración.
- `poc/remote-transport.test.mjs`: prueba local de login, lista de
  servidores, sesión y ticket, saludo de Signal, handshake del relay, firma
  del host, respuestas de más de 32 KiB reensambladas, ACK del relay, rechazo
  de una firma de host que no coincide con la clave del directorio y aviso
  cuando el host no ofrece `team-relay-v1`.
- `test/remote.test.mjs`: prueba los comandos de cuenta de la CLI, la
  selección de servidor, el protocolo 10, la lista de agentes con estados,
  las preguntas y los permisos del estado de los agentes, la paginación de
  `conversation-page`, el envío de mensajes, las respuestas a preguntas y
  permisos, el cierre de sesión y `status --server --json`.

Pruebas locales:

```
node --test poc/remote-transport.test.mjs
node --test test/*.test.mjs
```

Las pruebas pasan: 159 de 159 en total (154 del cliente y 5 del transporte);
las cinco pruebas de pseudo terminal necesitan que `node` esté en el `PATH`. También
se comprobó que `wss://signal.openbot.run/v1/signal` acepta el saludo con
`teamRelay: true` y rechaza un ticket inválido con
`authentication_required`, que es lo que espera el cliente.

Prueba manual con una cuenta real:

```
node openbot-terminal.mjs login <email>
node openbot-terminal.mjs verify <código>
node openbot-terminal.mjs servers
node openbot-terminal.mjs status --server <nombre|id> --json
```

También se puede usar el banco de prueba:

```
node poc/remote-poc.mjs login <email>
node poc/remote-poc.mjs verify <código>
node poc/remote-poc.mjs hosts
node poc/remote-poc.mjs probe --host <nombre|id> --agent <nombre|id>
```

Prueba real (2026-12-28), con la sesión de cuenta iniciada por el usuario:

- `servers` listó los tres servidores de la cuenta.
- `status --server <nombre> --json` funcionó en los tres, con 6, 4 y 10
  agentes listos, sin preguntas ni permisos pendientes.
- El panel interactivo con `--server <nombre>` conectó, dibujó la lista de
  agentes y la conversación, emitió registros OSC 7501 y cerró limpio con
  Ctrl-C.
- Los archivos `remote-auth.json` y `remote-identity.json` quedaron con
  permisos `0600`.

Falta probar en real el envío de mensajes y las respuestas a preguntas y
permisos con un agente que los tenga pendientes; en la red falsa ya están
cubiertos. También quedan pendientes los eventos incrementales y la reconexión
automática.

### 11.4 Orden recomendado

1. Prueba de concepto del transporte remoto: lista localmente; falta la prueba
   manual contra un servidor real.
2. Integración del transporte remoto en el cliente y la configuración de
   servidores (`login`, `verify`, `servers`, `--server`): lista y
   probada con la red falsa.
3. Historial y estado por Team API (`conversation-page` y estado de los
   agentes por eventos), con OSC 7501 y las pantallas actuales sin cambios:
   implementado en el adaptador; falta confirmar contra un servidor real y
   reemplazar el sondeo por eventos incrementales.
4. Errores, reconexión, pruebas de integración y documentación: pendiente de
   la prueba real y de la reconexión automática.

El historial por Local scripts queda descartado en esta iteración.

## 12. Cambios de la tercera iteración

- **Idioma.** La interfaz usa inglés por defecto. El español sigue disponible con
  `--lang es`, `OPENBOT_TUI_LANG=es` o `"language": "es"` en `config.json`.
  Todos los textos de la interfaz, la tabla de `status`, la ayuda y los errores
  de cuenta pasan por `src/i18n.mjs`. Los catálogos `en` y `es` tienen las
  mismas claves.
- **Pensamiento compacto.** `normalizeTranscript` agrupa los mensajes
  `commentary` del asistente por `turnId` en una fila `kind: "thinking"`. El
  render la muestra como un bloque tenue y compacto (`⋯ Thinking`), separado de
  las respuestas finales. Se descartan entregas en cola o canceladas y los tipos
  `agent_welcome` y `channel_resume`.
- **Capturas con Ctrl+V.** `src/clipboard.mjs` lee una imagen del portapapeles
  (Wayland, X11, macOS o Windows) con un máximo de 25 MB. La imagen queda como
  adjunto pendiente; `Enter` la sube y la envía con el mensaje. En modo remoto
  se usa el canal `files` del relay (`file-open`, fragmentos binarios, `file-ack`
  y `file-complete`) y luego `POST /v1/attachments` con `bodyTransferId`. En modo
  local se muestra un error claro porque la API de automatización no tiene ruta
  de adjuntos.
- **Binario independiente.** `bun build --compile` genera un ejecutable sin
  Node.js. El flujo de GitHub Actions (`.github/workflows/release.yml`) compila
  Linux, macOS y Windows al publicar una etiqueta `v*`. `src/version.mjs` evita
  leer `package.json` en tiempo de ejecución.
- **Pruebas.** Se agregaron pruebas de i18n, portapapeles, pensamiento plegado,
  adjuntos y subida remota sobre el relay falso.
