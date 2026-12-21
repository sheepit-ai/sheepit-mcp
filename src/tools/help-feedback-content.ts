/**
 * The two feedback help topics, English and Spanish: `feedback` (`feedback_submit` from the
 * conversation) and `in_app_feedback` (SheepitKit `submitFeedback` from the customer's app).
 * Pure i18n data, split out of help-content-{en,es}.ts to keep those under their size baseline.
 * Same translation contract: tool names, code, endpoints and identifiers stay byte-identical.
 * `help-in-app-feedback.test.ts` pins every Swift name quoted here to the SheepitKit source.
 */

export const FEEDBACK_HELP_EN = `# Feedback capture (in-conversation)

When something feels awkward, broken, or surprising, call \`feedback_submit\`.
**The friction barrier between "this is annoying" and "report submitted" is one
tool call**, and the user never leaves the chat.

## Where it goes

It is stored in the project of the key this MCP server uses, on the install
\`SHEEPIT_API_URL\` points at. On a self-hosted install it stays in that
install's database: nothing is sent to the vendor.

## Who reads it

Anyone signed in, or holding a secret or dev key, can submit. Reading is for
**project admins**, and for any dashboard-minted secret key, which reads as a
service credential with no role (so do not hand one to a tool you would not
show colleagues' feedback):

  feedback_list   — newest first; filter by \`status\` / \`type\`, cursor-paginated
  feedback_get    — one item: full message, sender, admins' notes

In the dashboard it is the Feedback page on hosted, and **Admin → Feedback** on a
self-hosted install. A \`sheepit login\` key whose user is not a project admin
gets 403 from \`feedback_list\` — that is the gate, not an error to retry.
Admin notes come with their author's user id; \`client_source\` is whatever the
submitting client claimed.

## Three feedback types

  bug      — something is broken (incorrect result, error, crash)
  feature  — an obvious missing capability ("I wish I could…")
  general  — anything else: UX rough edges, doc gaps, slow tools, confusing names

## Auto-stamped metadata

The MCP tool stamps \`metadata.source = "mcp"\` plus client version + Node version
+ platform automatically — you don't pass these. The user only provides the
narrative.

## When you (the LLM) should proactively call this

  • The user said something like "this is confusing" / "it would be nice if…"
    → ask "want me to file that as feedback?" then call feedback_submit on yes.
  • A tool returned a confusing error → after surfacing it to the user, offer to
    file feedback so the project's admins see the error message.
  • You hit an obvious gap (a connector_id the user wanted but isn't in the
    catalog yet) → file as a feature request after confirming with the user.`;

export const FEEDBACK_HELP_ES = `# Captura de feedback (en la conversación)

Cuando algo se sienta torpe, esté roto o sea sorprendente, llama a
\`feedback_submit\`. **La barrera de fricción entre "esto es molesto" y
"reporte enviado" es una sola llamada a una herramienta**, y el usuario no
sale del chat.

## Dónde queda

Se guarda en el proyecto de la clave que usa este servidor MCP, en la
instalación a la que apunta \`SHEEPIT_API_URL\`. En una instalación propia
queda en la base de esa instalación: no se envía nada al proveedor.

## Quién lo lee

Cualquiera con sesión iniciada, o con una clave secret o dev, puede
enviarlo. Leerlo es para los **admins del proyecto**, y para cualquier clave
secret creada desde el dashboard, que lee como credencial de servicio sin rol
(no se la des a una herramienta a la que no le mostrarías el feedback de tus
colegas):

  feedback_list   — lo más nuevo primero; filtra por \`status\` / \`type\`, paginado por cursor
  feedback_get    — uno solo: mensaje completo, remitente, notas de los admins

En el dashboard es la página Feedback en la versión hosted, y **Admin →
Feedback** en una instalación propia. Una clave de \`sheepit login\` cuyo
usuario no es admin del proyecto recibe 403 en \`feedback_list\` — es el
control de acceso, no un error para reintentar. Las notas de los admins
llevan el id de su autor; \`client_source\` es lo que dijo el cliente que lo
envió.

## Tres tipos de feedback

  bug      — algo está roto (resultado incorrecto, error, crash)
  feature  — una capacidad obviamente faltante ("ojalá pudiera…")
  general  — cualquier otra cosa: roces de UX, vacíos en la documentación,
             herramientas lentas, nombres confusos

## Metadata estampada automáticamente

La herramienta MCP estampa \`metadata.source = "mcp"\` más la versión del
cliente + versión de Node + plataforma automáticamente — tú no las pasas.
El usuario solo aporta la narrativa.

## Cuándo deberías (tú, el LLM) llamarla proactivamente

  • El usuario dijo algo como "esto es confuso" / "estaría bueno si…"
    → pregunta "¿quieres que lo registre como feedback?" y luego llama
    a feedback_submit si dice que sí.
  • Una herramienta devolvió un error confuso → después de mostrárselo
    al usuario, ofrece registrar feedback para que los admins del
    proyecto vean el mensaje de error.
  • Te topaste con un vacío obvio (un connector_id que el usuario quería
    pero que aún no está en el catálogo) → regístralo como feature
    request después de confirmar con el usuario.`;

export const IN_APP_FEEDBACK_HELP_EN = `# In-app feedback from your app's users (bug reports with screenshots)

This topic is for building a "report a bug" / shake-to-report feature into the
customer's own app. It is NOT \`feedback_submit\`: that tool files feedback from this
conversation. App users' reports are sent by the SDK and land in the same project inbox.

## Which SDKs have it

  • **SheepitKit (Swift), 0.8.0 or later:** \`submitFeedback\`. iOS, macOS, tvOS, watchOS.
  • **Server:** hosted Sheepit, or a self-hosted install on BYOC 0.6.0 or later.
  • **sdk-js / react / server / Kotlin / Python / .NET:** no feedback API.

The SDK has no shake detection, no screen capture and no built-in form. The app
detects the gesture, renders the screenshot, shows its own form, and calls
\`submitFeedback\`. Upload, retries and the on-device queue are the SDK's; write no
networking for this.

## The call

\`\`\`swift
import SheepitKit

let shot = SheepitFeedbackScreenshot(image: capturedImage) // UIImage / NSImage → JPEG ≤ 1 MiB
let result = await sheepit.submitFeedback(
  message: text,                        // 1–5000 UTF-16 units after trimming
  type: .bug,                           // .bug, .feature or .general (the default)
  email: nil,                           // only an address the user typed; never filled in for you
  attributes: ["area": "checkout"],     // ≤ 20; see Attributes below
  screenshots: shot.map { [$0] } ?? []  // ≤ 3, each ≤ 1 MiB and ≤ 16384 px a side
)
switch result {
case .sent: break                     // stored by the server
case .queued: break                   // saved on the device; the SDK retries it
case .rejected: break                 // not sent: show the user why
}
\`\`\`

  • Call it on the app's existing \`SheepitClient\`; do not create a second client.
  • \`SheepitFeedbackScreenshot(image:)\` and \`(data:)\` (PNG or JPEG bytes) are
    failable and synchronous. \`(image:)\` re-encodes, so call it off the main thread
    for a large image; \`(data:)\` only checks the bytes.
  • Capture the screenshot BEFORE presenting the form, so it shows the screen the
    user was on. On iOS:
    \`UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }\`
    on the key window.
  • A screenshot can show personal data. Let the user see it and remove it.
  • The SheepitKit README, section "In-app feedback", has a complete SwiftUI sheet.

## Attached automatically

Device id, session id, the identified user (\`identify(userId:)\`), app version and
build, platform, OS version, device model, locale, the last screen named with
\`screen(_:)\` / \`setScreen(_:)\`, and the SDK name and version. Nothing else; the
email is only what you pass.

## Attributes

At most 20. Keys: 1–64 characters of \`A-Z a-z 0-9 _ . -\`, not a reserved key
(\`projectId\`, \`organizationId\`, \`project_id\`, \`organization_id\`, \`tenantId\`,
\`tenant_id\`, \`__proto__\`, \`constructor\`, \`prototype\`). Values: strings up to 256
UTF-16 units without U+0000, finite numbers, or booleans.

## Email

Optional. Trimmed; an empty or all-whitespace value is the same as \`nil\`. Otherwise it
must be a valid address of at most 256 UTF-16 units, without U+0000, or the call
returns \`.invalidEmail\`.

## Rejections

Decided on the device, before any request; nothing is sent or saved:
\`.emptyMessage\`, \`.messageTooLong\`, \`.invalidMessage\` (U+0000), \`.invalidEmail\`,
\`.tooManyAttributes\`, \`.invalidAttribute(key:)\`, \`.tooManyScreenshots\`,
\`.screenshotTooLarge(index:)\`, \`.invalidScreenshot(index:)\`, \`.payloadTooLarge\`
(text payload over 16 KiB), \`.clientUnavailable\` (the client was destroyed, or its
configuration was rejected; see \`status().rejectionReason\`).

After a send attempt: \`.queueUnavailable\` (delivery failed and saving it for a retry
failed, e.g. the disk is full); \`.server(statusCode:code:)\` (the server refused it,
final).

## Delivery

\`.queued\` means saved on the device, not sent yet: after offline, a timeout, 408, 429
or a 5xx, and also, with no request sent, when another feedback request is already out
or the SDK is waiting out a back-off. Queued items are retried (honouring
\`Retry-After\`) for up to 7 days; the queue keeps at most 10 items, oldest dropped
first. Any other 4xx is \`.rejected(.server(...))\`.
\`reset()\` deletes the queue; \`destroy()\` keeps it.

Server limits: 5 reports per device per hour, 20 per IP, 50 per environment. Past
them, reports wait in the device queue. Testing in a burst hits the device limit
first.

Key: the app's publishable key (\`*_pub_*\`). SheepitKit refuses a secret or \`dev\` key
at start, and \`submitFeedback\` then returns \`.rejected(.clientUnavailable)\`. The
endpoint is \`POST /v1/feedback/sdk\`.

## Reading the reports

  • **Dashboard:** the Feedback page (Audience → Feedback) on hosted; Admin →
    Feedback on a self-hosted install. Project admins only. App reports carry an SDK
    badge, the app context and screenshot thumbnails.
  • **MCP:** \`feedback_list\` marks app rows \`/app\` with a screenshot count (filter
    by \`type: "bug"\`; there is no source filter). \`feedback_get\` returns \`source: "sdk"\`,
    the \`app\` context and attachment metadata. Screenshot bytes are not returned;
    open them in the dashboard.

## Self-hosted installs

A WAF or proxy in front of the install must allow \`POST /v1/feedback/sdk\` with a
body of up to 3300 KiB (other SDK routes stay at 1 MiB). See \`self_host_install\`.`;

export const IN_APP_FEEDBACK_HELP_ES = `# Feedback in-app de los usuarios de tu app (reportes de bugs con capturas)

Este tema es para integrar un "reportar un bug" / agitar para reportar en la app
propia del cliente. NO es \`feedback_submit\`: esa herramienta registra feedback desde
esta conversación. Los reportes de los usuarios de la app los envía el SDK y llegan a
la misma bandeja del proyecto.

## Qué SDKs lo tienen

  • **SheepitKit (Swift), 0.8.0 o posterior:** \`submitFeedback\`. iOS, macOS, tvOS, watchOS.
  • **Servidor:** Sheepit hosted, o una instalación self-hosted con BYOC 0.6.0 o posterior.
  • **sdk-js / react / server / Kotlin / Python / .NET:** no tienen API de feedback.

El SDK no detecta el gesto de agitar, no captura la pantalla y no trae formulario. La
app detecta el gesto, genera la captura, muestra su propio formulario y llama a
\`submitFeedback\`. El envío, los reintentos y la cola en el dispositivo son del SDK; no
escribas código de red para esto.

## La llamada

\`\`\`swift
import SheepitKit

let shot = SheepitFeedbackScreenshot(image: capturedImage) // UIImage / NSImage → JPEG ≤ 1 MiB
let result = await sheepit.submitFeedback(
  message: text,                        // 1–5000 unidades UTF-16 tras recortar espacios
  type: .bug,                           // .bug, .feature o .general (por defecto)
  email: nil,                           // solo una dirección que el usuario escribió; nunca se completa sola
  attributes: ["area": "checkout"],     // ≤ 20; ver Atributos abajo
  screenshots: shot.map { [$0] } ?? []  // ≤ 3, cada una ≤ 1 MiB y ≤ 16384 px por lado
)
switch result {
case .sent: break                     // guardado por el servidor
case .queued: break                   // guardado en el dispositivo; el SDK lo reintenta
case .rejected: break                 // no se envió: muéstrale al usuario por qué
}
\`\`\`

  • Llámalo sobre el \`SheepitClient\` que la app ya tiene; no crees un segundo cliente.
  • \`SheepitFeedbackScreenshot(image:)\` y \`(data:)\` (bytes PNG o JPEG) pueden
    devolver nil y son síncronos. \`(image:)\` recodifica: llámalo fuera del hilo
    principal para una imagen grande; \`(data:)\` solo verifica los bytes.
  • Captura la pantalla ANTES de mostrar el formulario, para que muestre la pantalla
    donde estaba el usuario. En iOS:
    \`UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }\`
    sobre la ventana principal.
  • Una captura puede mostrar datos personales. Deja que el usuario la vea y la quite.
  • El README de SheepitKit, sección "In-app feedback", trae una hoja SwiftUI completa.

## Se adjunta automáticamente

Id de dispositivo, id de sesión, el usuario identificado (\`identify(userId:)\`), versión
y build de la app, plataforma, versión del sistema, modelo del dispositivo, locale, la
última pantalla nombrada con \`screen(_:)\` / \`setScreen(_:)\`, y el nombre y la versión
del SDK. Nada más; el email es solo el que pases.

## Atributos

Como máximo 20. Claves: 1–64 caracteres de \`A-Z a-z 0-9 _ . -\`, que no sean una clave
reservada (\`projectId\`, \`organizationId\`, \`project_id\`, \`organization_id\`,
\`tenantId\`, \`tenant_id\`, \`__proto__\`, \`constructor\`, \`prototype\`). Valores: strings
de hasta 256 unidades UTF-16 sin U+0000, números finitos o booleanos.

## Email

Opcional. Se recortan los espacios; un valor vacío o solo de espacios equivale a \`nil\`.
Si no, debe ser una dirección válida de hasta 256 unidades UTF-16, sin U+0000, o la
llamada devuelve \`.invalidEmail\`.

## Rechazos

Se deciden en el dispositivo, antes de cualquier request; no se envía ni se guarda nada:
\`.emptyMessage\`, \`.messageTooLong\`, \`.invalidMessage\` (U+0000), \`.invalidEmail\`,
\`.tooManyAttributes\`, \`.invalidAttribute(key:)\`, \`.tooManyScreenshots\`,
\`.screenshotTooLarge(index:)\`, \`.invalidScreenshot(index:)\`, \`.payloadTooLarge\`
(texto de más de 16 KiB), \`.clientUnavailable\` (el cliente fue destruido o su
configuración fue rechazada; ver \`status().rejectionReason\`).

Después de un intento de envío: \`.queueUnavailable\` (el envío falló y guardarlo para
reintentar también falló, p. ej. disco lleno); \`.server(statusCode:code:)\` (el servidor
lo rechazó, definitivo).

## Entrega

\`.queued\` significa guardado en el dispositivo, aún no enviado: tras falta de conexión,
un timeout, 408, 429 o un 5xx, y también, sin enviar ningún request, cuando ya hay otro
envío de feedback en curso o el SDK está esperando un back-off. Los reportes en cola se
reintentan (respetando \`Retry-After\`) durante hasta 7 días; la
cola guarda como máximo 10, y descarta primero el más viejo. Cualquier otro 4xx es
\`.rejected(.server(...))\`. \`reset()\` borra la cola; \`destroy()\` la conserva.

Límites del servidor: 5 reportes por dispositivo por hora, 20 por IP, 50 por entorno.
Pasado eso, los reportes esperan en la cola del dispositivo. Probar en ráfaga llega
primero al límite por dispositivo.

Clave: la clave publicable de la app (\`*_pub_*\`). SheepitKit rechaza una clave secreta
o \`dev\` al iniciar, y \`submitFeedback\` devuelve entonces
\`.rejected(.clientUnavailable)\`. El endpoint es \`POST /v1/feedback/sdk\`.

## Leer los reportes

  • **Dashboard:** la página Feedback (Audience → Feedback) en hosted; Admin →
    Feedback en una instalación self-hosted. Solo admins del proyecto. Los reportes de
    la app llevan una insignia SDK, el contexto de la app y miniaturas de las capturas.
  • **MCP:** \`feedback_list\` marca las filas de la app con \`/app\` y la cantidad de
    capturas (filtra por \`type: "bug"\`; no hay filtro por origen). \`feedback_get\`
    devuelve \`source: "sdk"\`, el contexto \`app\` y los metadatos de los adjuntos. Los
    bytes de las capturas no se devuelven; ábrelas en el dashboard.

## Instalaciones self-hosted

Un WAF o proxy delante de la instalación debe permitir \`POST /v1/feedback/sdk\` con un
cuerpo de hasta 3300 KiB (las demás rutas del SDK siguen en 1 MiB). Ver
\`self_host_install\`.`;
