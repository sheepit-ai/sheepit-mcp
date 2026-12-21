/**
 * Spanish (neutral Latin American) content for `sheepit_help` and
 * `sheepit_quickstart`.
 *
 * **File-budget exemption:** see the matching note in
 * `help-content-en.ts`. Pure i18n data — no logic.
 *
 * **Spanish dialect:** neutral Latin American — "tú" form with
 * imperative ("ejecuta", "llama", "configura"), no Argentinian voseo,
 * no Castilian "vosotros". Castilian (es-ES) reserved for a future
 * variant. Avoid regionalisms ("computadora" not "ordenador").
 *
 * **Translation contract:** prose is localized; identifiers, tool
 * names, code fences, endpoint paths, env vars, and the SQL/JSON
 * snippets stay byte-identical to `help-content-en.ts`. Those are
 * addressable contracts — translating them would break the LLM's
 * ability to chain tools the recipe describes.
 *
 * **Drift guard:** the `Record<(typeof HELP_TOPICS)[number], string>`
 * index forces this file to cover every topic + recipe in the English
 * source at type-check time. Adding a new English topic without a
 * Spanish stub fails `tsc`.
 */

import type { HELP_TOPICS, QUICKSTART_RECIPES } from "./help-content-en.js";

import { KILL_SWITCH_HELP_ES } from "./help-kill-switch.js";
import { SELF_HOST_SDK_PATHS } from "./help-self-host-sdk-paths.js";
import { FEEDBACK_HELP_ES, IN_APP_FEEDBACK_HELP_ES } from "./help-feedback-content.js";
import { TOOL_COUNT, BYOC_REQUIRED_ENV, BYOC_SERVICES } from "../generated/build-meta.js";
import {
  SWIFT_SDK_VERSION,
  DOTNET_SDK_VERSION,
  LLMS_TXT_URL,
  sdkDocUrl,
} from "../lib/sdk-versions.js";

export const HELP_BODY_ES: Record<(typeof HELP_TOPICS)[number], string> = {
  overview: `# Sheepit MCP — qué puedes hacer

Estás conectado a un proyecto Sheepit como usuario autenticado. Desde esta
conversación puedes:

  • **Medir campañas que envías desde otras herramientas** — Sheepit nunca envía
    email, push, SMS, webhooks ni anuncios. Tú envías desde tus propias
    herramientas; aquí registras la clave de la campaña, etiquetas los enlaces
    con \`utm_campaign=<clave>\` y lees lo que vino después con \`insights_query\`.
  • **Componer dashboards de analítica** — crea dashboards, agrega widgets,
    ejecuta consultas timeseries ad hoc contra \`events_raw\`.
  • **Capturar puntos de fricción** — cuando algo se sienta torpe o esté roto,
    llama a \`feedback_submit\` sin cambiar de contexto; se guarda en tu
    proyecto y los admins del proyecto lo leen con \`feedback_list\`.
  • **Segmentar flags con Reglas** — una Regla activa muchos flags (o define
    sus valores) para los usuarios que coinciden, p. ej. un grupo de testers
    internos.

${TOOL_COUNT} herramientas registradas, entre ellas:
  - 2  environment_*    (list / use) — los environments del proyecto (slug,
                         nombre, id), cuál usan las llamadas y un default global
                         que se fija una vez con \`environment_use\`; pasa un slug
                         como \`environment\` a cualquier herramienta que lo acepte
  - 3  rule_*           (list / create / update) — una Regla, muchos flags
  - 6  campaign_*       (list / get / create / update / archive / results) —
                         registro + resultados de solo lectura; nada aquí envía
  - 12 herramientas de dashboard / widget / insights (list / get / create /
                         update / delete / template_list / template_get /
                         widget_create / widget_update / widget_delete /
                         insights_query / dashboard_materialize); también store_connection_status (solo lectura)

Los flujos comunes ya tienen recetas listas — llama a \`sheepit_quickstart\`
con uno de:
  measure_a_campaign, create_dashboard, analyze_signups, ship_feedback.

Para profundizar en un área específica, llama a \`sheepit_help\` con un tema:
  campaigns, dashboards, insights, feedback, in_app_feedback, credentials.

Integrar reportes de bugs con capturas en la app del cliente (agitar para reportar,
un formulario de "enviar feedback") es \`in_app_feedback\`, no \`feedback_submit\`.`,

  campaigns: `# Campañas (medición, no envío)

Sheepit **nunca envía**. Una campaña aquí es una entrada de registro — una
\`key\` estable, un nombre, un objetivo y una métrica de éxito — que permite a
Sheepit medir tráfico y conversiones de los envíos que el cliente hace desde su
propia herramienta de email / anuncios / push.

## Herramientas

  campaign_list · campaign_get · campaign_create · campaign_update ·
  campaign_archive · campaign_results

Las mutaciones solo se permiten mientras la campaña está en **draft** o
**paused**. No existen herramientas de launch / pause / resume / complete /
preview ni destinos: las versiones antiguas del MCP reciben HTTP 410
\`feature_removed\` en esos endpoints.

## Etiquetado

Pon \`utm_campaign=<key>\` (más \`utm_source\` / \`utm_medium\`) en cada enlace de
la herramienta propia del cliente. El SDK captura los UTM al inicio de la
sesión, así que los eventos llevan \`event_context.attribution.utm_campaign\`.

## Leer resultados

Usa \`insights_query\` filtrando o desglosando por
\`event_context.attribution.utm_campaign\`. Mira la receta \`measure_a_campaign\`.

## Honestidad de método

Un número por campaña es **observacional**: cuenta lo que llegó etiquetado con
la clave, no lo que la campaña causó. Nunca lo llames "lift" — el lift requiere
un holdout aleatorizado con potencia suficiente. La atribución aquí es el UTM de
la sesión que convierte; una conversión en una sesión posterior sin etiqueta no
se acredita a la campaña.`,

  dashboards: `# Dashboards + widgets + insights

Analítica multi-tenant — misma forma que PostHog / Mixpanel / Amplitude.
Un **dashboard** está scopeado al proyecto y contiene N widgets. Un
**widget** tiene una query validada por Zod (kind: \`timeseries\` en v1) +
una especificación de visualización (line / bar / area / single_metric).

## Templates

No empieces de cero. \`dashboard_template_list\` enumera los blueprints
semilla (Friction / Errors & Health / Device Breakdown). \`dashboard_template_get\` devuelve la spec completa
de los widgets para que selecciones algunos o materialices el template
entero.

## Regla crítica de correctitud (locked)

DAU = \`count_distinct subject\` de \`$session_start\` sobre UN día local
COMPLETO. \`subject\` es el campo sintético \`COALESCE(user_id, anonymous_id)\`.
Ninguna de las dos mitades sirve sola:
  count_distinct subject       → "Daily Active Users"   ← usá este
  count_distinct user_id       → "Daily Active Signed-In Users" (se pierde a
                                 todo lector anónimo: marketing, catálogo,
                                 preview)
  count_distinct anonymous_id  → SOBRE-CUENTA: una persona logueada se cuenta
                                 una vez por cada anonymous id que el
                                 \`reset()\` del SDK le generó, así que el
                                 número no cuenta personas
Una revisión anterior de esta página afirmaba \`anonymous_id\` como la regla
locked. Estaba mal y queda superada (decisión del fundador, 2026-09-23):
\`subject\` es la unidad en todas las superficies — los tiles del dashboard,
\`insights_query\` y el DSL de widgets.

"Daily" pesa: un DAU se cuenta sobre un día local TERMINADO, así que el DAU
más reciente es \`range: yesterday\`, y el distinct de una ventana de varios
días es la forma MAU (\`interval: "total"\` + \`completeDaysOnly: true\`) —
nunca una suma ni un promedio de distincts diarios.

## Analítica ad hoc: insights_query

La herramienta poderosa para el LLM. Ejecuta una query timeseries
arbitraria contra \`events_raw\` para que puedas responder "¿bajaron los
signups ayer?" / "¿errores por hora por versión de la app?" sin abrir
una UI. La allowlist de bases JSON es \`event_properties\` y
\`event_context\` — ambas direccionables hasta profundidad ≤5
(p. ej. \`event_context.attribution.utm_source\`).`,

  insights: `# Consultas de insights

\`insights_query\` ejecuta analítica ad hoc. \`query.kind\` es \`"timeseries"\`,
\`"numeric_property"\`, \`"ratio"\`, \`"compare"\`, \`"funnel"\` o \`"retention"\`.

## Envelope (coincide con \`insightsQueryRequestSchema\`)

\`insights_query\`:

\`\`\`json
{
  "environment": "prd",
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "day",
    "range": { "kind": "relative", "last": "30d" },
    "filters": [
      { "field": "country", "op": "eq", "value": "US" }
    ],
    "breakdownProperty": "event_properties.utm_source",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Referencia de campos:

- \`environment\` (opcional) — el slug de un environment de \`environment_list\`.
  Cada proyecto tiene los suyos: los proyectos nuevos traen \`dev\`, \`stg\`,
  \`prd\`; los más viejos pueden usar \`production\`, \`staging\`, ... Sin él, la consulta lee el default global
  guardado con \`environment_use\` (o \`sheepit env use\`), y si no hay ninguno, el
  environment propio de la API key, que es **Production** para una key de
  \`sheepit login\`. También sirve \`environment_id\` (un UUID); nunca pases los dos. La primera línea del
  resultado dice qué environment y qué ventana leyó, así que un environment
  vacío nunca se confunde con "no hay datos": si dice
  \`0 events in Production (prd)\` y esperabas datos, llama a
  \`environment_list\` y prueba con el slug de otro environment.
- \`query.kind\` — \`"timeseries"\` acá (funnel + retention más abajo).
- \`numeric_property\`: suma / promedio / p50, p75, p90, p95, p99 de una propiedad numérica del evento, por evento o por miembro; los percentiles son solo descriptivos. Un bucket vacío es \`null\` (sin estadístico), nunca 0.
- \`ratio\` (sin \`event\` de nivel superior): eventos \`numerator\` (\`value\`: \`event_count\` o la suma de una \`property\` numérica) por sujeto distinto (\`COALESCE(user_id, anonymous_id)\`) de los eventos \`denominator\` (\`event\` ausente = cualquier evento). Cada lado toma sus propios \`filters\`; los \`filters\` de nivel superior aplican a ambos.
  Cada punto trae \`numerator\`, \`denominator\` y \`value\` (\`null\` cuando el denominador es 0). El numerador se puede sumar entre buckets, el denominador no. Un sujeto con eventos solo del numerador está en el numerador pero no en el denominador. \`breakdownLimit\` ordena por eventos escaneados y recuenta la cola \`(other)\`; el primer y el último bucket pueden quedar truncados por la ventana.
  Con cualquier stat e interval 'total' (ambos kinds), la API termina la ventana en el último día local completo cuando la ventana contiene uno, incluso sin \`completeDaysOnly\`.
- \`compare\` (los brazos van en \`base\`): \`{kind:"compare", base, control, treatment, confidence?}\`; \`base\` es una query \`timeseries\`, \`numeric_property\` (sum o avg por miembro) o \`ratio\` con \`breakdownProperty\` obligatorio; \`control\` / \`treatment\` son dos de sus valores (una propiedad como \`platform\`, o variantes de \`experiment_variant:<key>\`). \`window\` trae \`n\` y \`value\` de cada brazo sobre los días locales completos del rango (miembros recontados, nunca sumados entre buckets), la diferencia, su intervalo, \`detectableAt\` y un \`refusal\` tipado en lugar del intervalo (menos de 30 miembros por brazo, menos de 5 éxitos o fracasos, varianza cero, desajuste de proporción de muestra o timeout de la sentencia). \`deltaSeries\` es la diferencia por bucket, sin intervalo. \`method\` es \`experiment\` solo con dos brazos diseñados de un breakdown \`experiment_variant\`; si no, \`observational\` con \`confounds\`: di "diferencia", y "lift" solo con \`experiment\`. 400 sin breakdown, con brazos iguales, sin ningún día completo (rango 1h / 24h / hoy) o con una base numérica de percentil / por evento; una API más antigua responde 400 a \`compare\`.
- \`query.event\` — nombre del evento de \`event_catalog_canonical\`.
- \`query.interval\` — \`"minute" | "hour" | "day" | "week" | "total"\`.
  \`"total"\` no es una granularidad: devuelve UN solo bucket que cubre todo el
  rango — la única forma correcta de leer un \`count_distinct\` de ventana
  completa, porque los distintos por bucket no se suman.
- \`query.completeDaysOnly\` (opcional) — \`true\` recorta el FIN de la ventana
  al último día local COMPLETO, así un día parcial nunca entra en un total, un
  promedio ni una comparación. \`interval: "total"\` + \`completeDaysOnly: true\`
  sobre \`"30d"\` ES el MAU, en un solo request.
- \`query.range\` —
  \`{kind: "relative", last: "today"|"yesterday"|"7d"|"30d"|"90d"|"1h"}\` o
  \`{kind: "absolute", fromIso: iso, toIso: iso}\`. Los presets con granularidad
  de día son ventanas de CALENDARIO LOCAL resueltas en la timezone del
  proyecto, no \`now − N×24h\`. \`"24h"\` se sigue aceptando pero es LEGACY — una
  ventana móvil de 24 horas nunca puede ser un DAU, porque un DAU es un conteo
  sobre un día local COMPLETO.
- \`query.filters\` (opcional) — array de \`{field, op, value}\`. El campo es
  una columna de nivel superior (\`app_version\`, \`os_version\`, \`sdk_version\`,
  \`platform\`, \`country\`, \`device_type\`, ...) o un dot-path bajo
  \`event_properties\` / \`event_context\` (profundidad máx 5). El op \`regex\`
  se rechaza por riesgo de DoS.
- Los filtros ordenados (\`gt\`/\`gte\`/\`lt\`/\`lte\`) sobre \`app_version\`,
  \`os_version\`, \`sdk_version\`, o uno de los tres paths de \`event_context\`
  permitidos para versión (\`app.version\`, \`sdk.version\`, \`device.os_version\`)
  comparan el operando como una VERSIÓN, no como un número plano —
  \`"2.10.0"\` ordena correctamente después de \`"2.9.0"\`. El operando debe ser
  una versión comparable (1–8 componentes numéricos separados por punto,
  p. ej. \`"2.10.0"\` o el entero \`9\`); un sufijo de prerelease, un número no
  entero, o un string malformado se rechazan antes de enviar la solicitud.
  El resultado \`timeseries\` puede incluir \`excludedInvalidVersionCount\` —
  filas que coincidieron con el resto de filtros/scope pero cuyo valor de
  versión almacenado no era comparable (malformado/prerelease/SHA),
  presente solo cuando la consulta tuvo al menos un filtro ordenado de
  versión.
- \`query.breakdownProperty\` (opcional) — un solo path de propiedad que
  divide la respuesta en una serie por cada valor distinto. Un breakdown por
  \`timestamp\` se rechaza (400) en \`timeseries\`, \`numeric_property\` y \`ratio\`. \`experiment_variant:<experimentKey>\` (solo como breakdown; esos tres kinds) etiqueta cada \`user_id\` con la variante de su registro de asignación guardado para un experimento de unidad usuario: una clave de variante, \`(unassigned)\` (sin registro que coincida; incluye eventos anónimos), \`(ambiguous)\` (los registros que no son override no coinciden), \`(override)\` (override de admin), \`(other)\` (la cola de \`breakdownLimit\`). Responde 400 ante un experimento desconocido, uno de unidad dispositivo, uno con una variante con clave igual a una etiqueta (\`experiment_variant_label_reserved\`) o una instalación sin la tabla \`assignment_sets\` (con la tabla y ningún registro que coincida responde 200 con \`assignmentCoverage\` 0); los eventos previos al primer registro del sujeto quedan fuera; el resultado informa, según corresponda, \`assignedSubjectCount\`, \`assignmentCoverage\`, \`preAssignmentEventCount\` y \`staleAssignmentSetCount\` (registros de una variante que el experimento ya no tiene; no etiquetan a nadie).
- \`query.breakdownLimit\` (opcional, 1–50, requiere \`breakdownProperty\`) —
  conserva los N valores con mayor total (\`ratio\`: más eventos escaneados) y agrupa el resto en una sola serie
  "(other)". Úsalo en campos de alta cardinalidad (\`utm_campaign\`,
  \`landing_page\`); no lo uses con \`app_version\`, donde la versión más
  nueva tiene el menor volumen y sería la primera en agruparse.
- \`query.aggregation\` (solo timeseries; una consulta \`numeric_property\` que lo
  incluya se rechaza; opcional, default \`{kind: "count"}\`) — \`{kind: "count"}\`
  o \`{kind: "count_distinct", field: <campo>}\`. Para USUARIOS ÚNICOS el campo
  es el sintético \`"subject"\` (= \`COALESCE(user_id, anonymous_id)\`) — ver la
  regla crítica de correctitud más arriba.

## Flujos comunes

  • "¿Bajaron los signups ayer?" → event=signup_completed, count, interval=day,
                                    range=last 7d
  • "Errores por hora por versión" → event=$error, count, interval=hour,
                                      breakdownProperty=event_context.app.version,
                                      range=last 7d
  • "Usuarios activos del último día terminado" → event=$session_start,
                                          aggregation=count_distinct subject,
                                          interval=total, range=yesterday
  • "Usuarios activos mensuales (MAU)" → event=$session_start,
                                          aggregation=count_distinct subject,
                                          interval=total, completeDaysOnly=true,
                                          range=last 30d
                                          (NO interval=day y después sumar —
                                           un COUNT(DISTINCT …) por día no se
                                           puede sumar)
  • "¿Dónde aterrizan los usuarios de EE. UU.?" → event=$page_view,
                                                   filters=[{country, eq, "US"}],
                                                   breakdownProperty=event_context.attribution.landing_page

En timeseries los buckets vienen con gap-fill: un bucket vacío se renderiza como 0.
En \`numeric_property\`, un bucket vacío es \`null\` (sin estadístico), nunca 0.

## Funnel

Conversión paso a paso. \`steps\` son 2–10 nombres de evento en orden;
\`conversionWindow\` es \`Nd\` | \`Nh\` | \`Nm\` (default \`"7d"\`).

\`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "funnel",
    "steps": ["signup_submitted", "signup_completed"],
    "conversionWindow": "24h",
    "range": { "kind": "relative", "last": "30d" }
  }
}
\`\`\`

## Retention

Grilla de cohorts: % de usuarios que hicieron \`cohortEvent\` y volvieron con
\`returnEvent\` N períodos después. \`interval\` es \`"day"\` o \`"week"\`.

\`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "retention",
    "cohortEvent": "signup_completed",
    "returnEvent": "$session_start",
    "interval": "week",
    "range": { "kind": "relative", "last": "90d" }
  }
}
\`\`\`

No existe un rango de "últimas N horas": las ventanas relativas son
exactamente \`today\` | \`yesterday\` | \`7d\` | \`30d\` | \`90d\` | \`1h\` (más la
legacy \`24h\`). Para cualquier otra ventana usa
\`{"kind": "absolute", "fromIso": "...", "toIso": "..."}\`.

Los presets con granularidad de día son ventanas de CALENDARIO LOCAL,
resueltas en el servidor en la timezone del proyecto — \`30d\` son exactamente
30 días locales aunque haya cambio de horario, no \`now − 720h\`. Usá
\`yesterday\` para el último día terminado y \`today\` para el día en curso;
\`24h\` sigue resolviendo (los widgets guardados siguen funcionando) pero es
una ventana móvil y por lo tanto nunca es un DAU.

El resultado trae la aritmética de ventana del servidor —
\`completeThroughIso\` / \`completeDays\` (sobre qué se toma todo total y todo
promedio), \`incompleteFromIso\` (primer bucket todavía en curso),
\`previousFromIso\` / \`previousToIso\` (la ventana de comparación; si faltan
ambas no existe comparación honesta, así que no reportes delta) y
\`dataCoverageFromIso\` (ver abajo). Leé esos campos; nunca rehagas la
aritmética por tu cuenta.

\`dataCoverageFromIso\` es el instante más temprano por el que VOS podés
recibir respuesta — el más tardío de tres pisos: la retención de
almacenamiento de la instalación, la creación del proyecto, y la ventana de
retención de TU PLAN (el primer instante del día local \`hoy − N\` en la
timezone del proyecto: N = 30 en Free/Hobby/Solo, 90 en Team; las
instalaciones self-hosted y los proyectos exentos no tienen piso de plan).
Los datos anteriores no se pueden consultar, no es solo que "no existan": una
ventana que empieza antes del piso de almacenamiento/creación está TRUNCADA
(sus ceros iniciales son relleno, no períodos sin actividad), y una consulta
que empieza antes del piso del PLAN se rechaza.

## \`range_beyond_retention\` (400)

Una consulta cuya ventana resuelta empieza antes del corte de retención de tu
plan falla con HTTP 400, \`error.code: "QUERY_ERROR"\` y
\`error.details.reason: "range_beyond_retention"\` (dentro de un \`/batch\`, el
\`error.details.reason\` de ese slot); el mensaje dice "Requested range starts
before your <plan> plan's N-day retention window." Es una respuesta, no una falla
transitoria — no reintentes. Para una comparación con el período anterior
significa "no hay datos previos comparables": no reportes delta. Acotá el
rango para que empiece en o después de \`dataCoverageFromIso\` para obtener un
número.

Un preset relativo con \`interval: "week"\` siempre empieza en una semana local
completa. Cuando el corte de tu plan cae a mitad de semana, la ventana empieza
en la SIGUIENTE semana completa — más corta que lo pedido, y \`completeDays\`
dice cuánto — en lugar de dibujar una semana parcial como si fuera completa.`,

  feedback: FEEDBACK_HELP_ES,

  in_app_feedback: IN_APP_FEEDBACK_HELP_ES,

  sdk_integration: `# Guía de integración del SDK

Sheepit publica SDKs para cada superficie principal. Elige el que coincida
con el stack del cliente:

  @sheepit-ai/sdk-js   Navegador: JS puro, Vue, Svelte, HTML plano.
  @sheepit-ai/react    React + Next.js. Hooks useFlag, useExperiment,
                       useTrack; <Provider> en la raíz de la app.
  @sheepit-ai/server   Servidor Node: Express / Fastify / Server Actions de
                       Next.js / cron jobs (sub-export @sheepit-ai/server/nextjs).
  SheepitKit (SPM)     iOS / iPadOS / macOS / tvOS / watchOS, con módulos
                       de crashes y performance.
  Sheepit.Sdk (NuGet)  .NET del lado servidor: evaluación de flags, eventos
                       de analítica e ingresos. Tú traes el ruleset (GET
                       /v1/flags/ruleset con una key lp_sec_) y el paquete
                       evalúa los flags en proceso; SheepitAnalytics envía
                       eventos Track / Identify y Revenue / Refund a
                       /v1/ingest con una key secreta (sin sesiones, así
                       que no cuenta DAU).
  Android              Próximamente.

## Documentación completa y vigente (léela primero)

  Índice para agentes:  ${LLMS_TXT_URL}
  Por SDK (markdown, una página cada uno; sin el .md es la página HTML):
    ${sdkDocUrl("js")}
    ${sdkDocUrl("react")}
    ${sdkDocUrl("node")}
    ${sdkDocUrl("swift")}
    ${sdkDocUrl("dotnet")}

Los snippets de abajo son la versión corta. Si discrepan con esas
páginas, mandan las páginas.

## Instalación

  Navegador: npm i @sheepit-ai/sdk-js
  React:     npm i @sheepit-ai/react @sheepit-ai/sdk-js   (sdk-js es peer)
  Servidor:  npm i @sheepit-ai/server
  Swift (Package.swift), producto \`SheepitKit\`:
    .package(url: "https://github.com/goatech-ai/sheepit-swift.git", exact: "${SWIFT_SDK_VERSION}")
  .NET:      dotnet add package Sheepit.Sdk --version ${DOTNET_SDK_VERSION}
  Fija Swift con versión EXACTA mientras el SDK esté en 0.x: el "up to
  next major" de SPM traería cada release 0.x futuro, y 0.x es donde
  entran los cambios incompatibles. Todos los SDKs salvo Sheepit.Sdk (que
  no hace llamadas de red) apuntan a https://api.sheepit.ai por defecto.

## Init mínimo

  Web (Next.js App Router):
    Crea app/providers.tsx con "use client":
      'use client';
      import { SheepitProvider } from '@sheepit-ai/react';
      export function Providers({ children, user }) {
        return (
          <SheepitProvider
            config={{
              apiKey: process.env.NEXT_PUBLIC_SHEEPIT_KEY!,  // lp_pub_*
              appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
            }}
            user={user}  // { id, traits? } o null sin sesión
          >{children}</SheepitProvider>
        );
      }
    Luego envuelve el body en app/layout.tsx con <Providers>.

  Web (vanilla / Vite / SPA):
    Al inicio de main.ts:
      import { Sheepit } from '@sheepit-ai/sdk-js';
      export const sheepit = Sheepit.init({
        apiKey: import.meta.env.VITE_SHEEPIT_KEY,  // lp_pub_*
        appVersion: import.meta.env.VITE_APP_VERSION,
      });
      sheepit.identify(userId, { plan: 'pro' });
      sheepit.track('checkout_started', { cart_size: 3 });
      const showNew = sheepit.flag('show_new_pricing', false);

  Servidor (Node, Fastify / Express / etc.):
    Al inicio del bootstrap del servidor, ANTES de las rutas:
      import { SheepitServer } from '@sheepit-ai/server';
      export const sheepit = new SheepitServer({
        apiKey: process.env.SHEEPIT_SECRET_KEY!,  // lp_sec_*
        appVersion: process.env.npm_package_version,
      });
      const on = await sheepit.flag('show_new_pricing', { userId }, false);
      const exp = await sheepit.experiment('pricing_page', userId);
    Pasa una secret key (lp_sec_*) como \`apiKey\`, NUNCA la publishable
    key en el servidor. La publishable key es solo para bundles de cliente.
    En código de servidor de Next.js puedes saltarte el constructor:
    \`getSheepit()\` de \`@sheepit-ai/server/nextjs\` lee SHEEPIT_SECRET_KEY
    del entorno.

  iOS:
    Créalo una vez (p. ej. en tu struct App) e inyéctalo:
      import SheepitKit
      let sheepit = SheepitClient.create(config: .init(
        apiKey: "lp_pub_..."
      ))
      // Reporta un error que capturaste (los crashes se reportan solos):
      do { try checkout() } catch {
        sheepit.captureError("Checkout failed", error: error)
      }

## Crítico: appVersion

Cada SDK de eventos (sdk-js, react, server, SheepitKit) acepta una config \`appVersion\`. DEBE ser un identificador de
build estable (sha del commit de Vercel para web, semver para mobile,
"vX.Y.Z" para Node). Habilita la detección de regresiones entre releases.
En web y servidor, si la omites, \`release_id\` queda en null y los templates
de Errors-by-version + crash-free no reportan nada. SheepitKit usa la versión
del bundle.

  Web (Next.js):     mete VERCEL_GIT_COMMIT_SHA en NEXT_PUBLIC_APP_VERSION
                      vía next.config.ts
  Web (Vite):        misma idea, en VITE_APP_VERSION
  Servidor:          \`process.env.npm_package_version\` está bien para v1
  iOS:               no definas appVersion — SheepitKit envía
                      CFBundleShortVersionString en eventos, crashes y
                      performance, el valor que registra
                      \`sheepit ci release --version\` para un build de Apple.
                      Defínelo solo con el string exacto que registra tu
                      pipeline.

## Tipos de keys

Tres tipos de keys — elige la correcta para cada superficie:
  publishable (lp_pub_*)  lado cliente. Navegadores + bundles mobile.
                          No puede leer definiciones de flags ni endpoints
                          de admin. SEGURA para incrustar en bundles
                          públicos.
  secret      (lp_sec_*)  lado servidor. Acceso completo al proyecto —
                          salvo la que crea \`sheepit login\`, que actúa
                          con el rol de la persona que inició sesión.
                          Incrústala solo en variables de entorno del
                          servidor.
  dev         (lp_dev_*)  desarrollador / CI. Solo lectura de schemas y
                          definiciones. Úsala para codegen + lint en CI,
                          no en runtime.

Al integrar, genera dos keys: una publishable para el cliente + una
secret para el servidor.`,

  event_conventions: `# Convenciones de naming de eventos y propiedades

Sheepit tiene opiniones. Seguir estas reglas hace que los eventos del
cliente caigan automáticamente en dashboards, funnels y templates
prearmados sin retrabajo manual. Romper las reglas funciona (los eventos
se aceptan) pero quedan invisibles en las vistas por defecto.

## Nombres de eventos

  ✓  snake_case          course_viewed, signup_completed, payment_succeeded
  ✓  pasado              course_viewed (NO view_course)
  ✓  forma sustantivo_verbo course_viewed (NO viewed_course)
  ✗  PascalCase          UserSignedUp        — rechazado por el regex
  ✗  espacios / guiones  "user signed up"    — rechazado
  ✗  número al inicio    2fa_enabled         — rechazado
  ✗  presente            view_course         — aceptado pero no matchea
                                                con los templates

Regex: \`^\\$?[a-z][a-z0-9_]{0,255}$\`. El prefijo opcional \`$\` está
RESERVADO para eventos del sistema emitidos automáticamente por el SDK
($session_start, $page_view, $error, etc.). Los clientes NO deben usarlo.

## Nombres de propiedades

Misma forma: snake_case, sin espacios. Estables entre llamadas — \`user_id\`
(no \`userId\`/\`UserId\`/\`user-id\`). El PII va en propiedades; el SDK
nunca lo limpia por ti.

## Usa los nombres canónicos cuando existan

Antes de escribir \`track("UserSignedUp")\`, llama a event_catalog_canonical.
Usa nombres canónicos cuando encajen para que las consultas personalizadas
y los roles de eventos compartan un vocabulario consistente. Los gráficos
de signup necesitan un widget personalizado; no hay un template de signup.

## Qué NO meter en propiedades

  ✗ Queries de búsqueda crudas    filtra PII / contenido privado
  ✗ Contraseñas / tokens          obvio
  ✗ Blobs HTML / DOM completos    inflan events_raw
  ✗ Stack traces > 8KB            trúncalos primero
  ✗ Innertext de rage_click       los campos auto-sistema están bien;
                                  no agregues más

En su lugar: hash, solo length, o categoría. \`search_performed\` envía
\`query_length: 12, result_count: 4\` y NO \`query: "datos de tarjeta de
crédito"\`.

## Cuándo trackear del lado cliente vs del lado servidor

  Lado cliente      navegación de páginas, clicks de botones, uso de
                    features in-app, errores de UI, captura de
                    atribución. El SDK adjunta automáticamente el
                    contexto de session/device/UA.
  Lado servidor     eventos de pago (webhooks), eventos de auth
                    (después de emitir el JWT), eventos de enrollment
                    (después del write a DB), acciones de admin. Usa
                    @sheepit-ai/server.

No tracquees doble. \`payment_succeeded\` va del lado servidor (el webhook
es la fuente de verdad); una contraparte del lado cliente diverge de la
verdad del proveedor y sesga los dashboards de revenue.

## Idempotencia para eventos del servidor

Las llamadas a track del lado servidor tienen entrega at-least-once. Usa
una propiedad \`request_id\` estable derivada del id del evento upstream
(id de evento de Stripe, id de mensaje de Resend) para que los dashboards
puedan deduplicar.`,

  flag_patterns: `# Patrones de flags + experimentos

Sheepit unifica feature flags, rollouts y experimentos bajo una sola
primitiva "Flag". Orden de evaluación: kill-switch → reglas → experimento →
rollout → default. Las asignaciones de variante por usuario son determinísticas.

## Lee los flags en el LÍMITE, no profundo en el render

  React (bien):
    const showNew = useFlag('new_pricing_v2', false);
    if (showNew) return <NewPricingPage />;
    return <OldPricingPage />;

  React (mal):
    function PriceLabel() {
      const flag = useFlag('round_prices', false);  // se reevalúa en cada render
      ...
    }

Lee en el límite del layout / página; pasa los resultados como props.
Cada llamada \`useFlag\` es barata (memoizada) pero la legibilidad sufre
cuando los flags proliferan dentro de los componentes.

## Los valores default importan

  ✓  useFlag('show_dashboard_link', false)    default seguro y explícito
  ✗  useFlag('show_dashboard_link')           sin fallback si el SDK no cargó

El default se dispara cuando:
  • El SDK aún no se inicializó (primer paint de una página SSR)
  • La red está offline / el SDK nunca cargó
  • El flag no existe en el dashboard (typo)

Elige un default que signifique "el comportamiento que el usuario tiene
hoy" — generalmente \`false\` para features nuevas, \`true\` para
kill-switches.

## Naming de flags

  snake_case, presente:
    show_dashboard_link, enable_new_checkout, kill_legacy_payments
  prefija con \`enable_\` o \`show_\` para toggles booleanos
  prefija con \`kill_\` para kill-switches

Evita números de versión en el nombre (\`pricing_v2\` queda obsoleto en
cuanto sale \`pricing_v3\`). Prefiere experimentos atados a fecha
(\`pricing_october\`) o a feature (\`pricing_with_seats\`).

## Codegen: constantes de flag con tipos

Ejecuta \`npx @sheepit-ai/cli codegen\`. Genera:
  - TypeScript:  \`src/generated/flags.ts\` exporta un const \`Flags\`
                 indexado por key de flag (la salida por defecto)
  - Swift:       un enum \`Flag\`, solo si defines \`codegen.outputs.swift\`
                 en \`sheepit.config.json\`

Luego:
    import { Flags } from './generated/flags';
    const enabled = useFlag(Flags.show_new_pricing, false);

Una key con typo no compila. Vuelve a correr el codegen cada vez que
crees o renombres un flag en el dashboard.

## Experimentos

Misma primitiva, evaluación distinta. Las variantes se asignan
determinísticamente por user_id (o anonymous_id antes del login). Usa
\`useExperiment\`:

    const { variant, payload } = useExperiment('hero_h1_copy_v1');
    return <h1>{payload?.headline ?? 'Default headline'}</h1>;

Las asignaciones de variante son estables durante toda la vida del
experimento por usuario, incluso si toggleas el flag.

Un experimento solo decide el valor de un flag una vez que está vinculado a ese
flag con \`experiment_flag_bind\` (un valor por variante); lee el resultado con
\`experiment_results\`.

Una métrica de experimento puede usar \`metric_type: 'share_above'\` con \`aggregation_field\` y un \`threshold\` numérico: la proporción de miembros de cada brazo cuya SUMA de la propiedad por ventana es estrictamente mayor que el umbral (ver \`experiment_create\`). Dimensiona un experimento con \`experiment_power\` (no escribe nada). Los campos de plan de \`experiment_create\` / \`experiment_update\` (solo en borrador) son \`analysis_method\` (\`sequential\`, el valor por defecto al crear, o \`fixed_horizon\`), \`target_end_date\`, \`target_n_per_arm\`, \`min_runtime_days\`, \`target_mde_relative\` y \`target_power\`. Una métrica primaria de percentil (p50, p75, p95, p99) necesita \`analysis_method: 'fixed_horizon'\` (si no, 422 \`percentile_primary_requires_fixed_horizon\`), y un experimento \`fixed_horizon\` necesita \`target_end_date\` y \`target_n_per_arm\` para iniciarse. Se opera con \`experiment_start\` / \`experiment_pause\` / \`experiment_resume\`. Se termina con \`experiment_end\` (\`ship\` de un brazo, \`rollback\` al control o \`stop\`); \`experiment_end_preview\` devuelve las consecuencias y un \`preview_hash\` sin cambiar nada, y \`experiment_end\` lee primero la vista previa y envía su hash (409 \`preview_stale\` si el estado cambió). \`experiment_guardrails_get\` / \`experiment_guardrails_set\` leen y modifican los guardrails de un experimento: un valor al menos tan estricto como el piso del proyecto se aplica; uno más laxo registra una solicitud de excepción y devuelve su \`request_id\` (se requiere \`reason\`). \`guardrail_policy_get\` lee el piso del proyecto y \`guardrail_exception_list\` la cola de solicitudes. No hay herramienta para aprobar, rechazar ni cambiar el piso; eso lo hace un administrador humano en la app web. Si la API rechaza un inicio o una reanudación con 403 \`guardian_hold\` / \`human_admin_required\` (un experimento pausado por una acción de guardrail, el guardián), la herramienta informa ese rechazo; las herramientas no tienen entrada de reconocimiento de guardrail. \`experiment_results\` informa \`readout_state\`, y todo \`provisional_verdict\` se marca como provisional (con \`readiness not met\` cuando \`readiness.preliminary\` es true).

## Reglas: una audiencia, muchos flags

Una Regla es un conjunto de condiciones más un valor para cada uno de hasta
100 flags. "Activa estos 15 flags para el grupo de testers" es UNA Regla:

  1. \`group_list\` → busca la clave del grupo (o \`group_create\` +
     \`group_add_member\` con \`identified_user_id\` = el id que la app pasa a
     \`identify()\`).
  2. \`rule_create\` con
       conditions: [{ field: "user_group", op: "in", values: ["testers"] }]
       flags: [{ flag_key: "new_checkout", value: true }, …]
       requires_verified_identity: true   ← si tu app verifica la identidad; sin
                                            esto, cualquier cliente puede hacer
                                            identify() como tester

Para un flag, las Reglas activas se prueban por \`sort_order\` (la menor
primero) y gana la primera que coincide: kill-switch → Reglas → experimento →
rollout → default. \`requires_verified_identity: true\` hace que la Regla solo
coincida con usuarios cuya identidad verificó el servidor. \`rule_update\` con
\`flags\` REEMPLAZA el conjunto completo; usa \`add_flags\` / \`remove_flags\`
para cambiar una parte. \`rule_list\` con un \`flag_key\` responde "qué Reglas
deciden este flag". Los SDKs toman el cambio en su próximo fetch de config.

## ¿Por qué este usuario recibe ese valor?

\`user_flags_explain { identified_user_id, environment, flag }\` evalúa los
dispositivos vinculados del usuario (hasta 10) en un environment y dice, por
flag, el valor, qué lo decidió (kill switch, regla, experimento, rollout,
default) y por qué las demás etapas no decidieron. \`identified_user_id\` es el
id que tu app pasa a \`identify(userId:)\`. Un usuario sin dispositivo
vinculado recibe lo que recibiría un dispositivo recién identificado. Es de
solo lectura: sin exposures, sin medición de flags y sin escrituras de dispositivo. Requiere una key secreta con
\`end_users:read\` + \`config:read\`; una key dev recibe 403.

${KILL_SWITCH_HELP_ES}`,

  self_host_install: `# Instalar Sheepit en tu propia infraestructura (BYOC)

Vos operás la plataforma; tus datos nunca salen de tu red. ${BYOC_SERVICES.length}
contenedores: ${BYOC_SERVICES.map((s) => `\`${s}\``).join(", ")} — \`migrate\` y
\`backup\` comparten una imagen con distinto entrypoint, \`proxy\` es Caddy, y
\`backup\` arranca por defecto junto al resto (sin gate de \`profiles:\` — no
es opt-in).

## Dos formas de obtener las imágenes

**Tar offline** — sin registry, sin \`docker login\`, sin salida a internet.
Incluye también las imágenes base, **re-etiquetadas en lugar de fijadas por
digest**, y esa diferencia es justamente la razón del bloque siguiente.

    docker load -i sheepit-images-<version>.tar
    # después, en .env:
    SHEEPIT_REGISTRY=sheepit.local
    SHEEPIT_VERSION=<version>
    # y estas dos — NO son opcionales en una instalación offline:
    SHEEPIT_POSTGRES_IMAGE=sheepit.local/postgres:17.7-alpine
    SHEEPIT_REDIS_IMAGE=sheepit.local/redis:7.4-alpine

🔴 Omitir esas dos falla de la forma más difícil de detectar. \`docker load\`
**no puede** restaurar una referencia \`name@sha256:\` — restaura esas
imágenes sin nombre alguno — así que Compose no puede resolver los defaults
fijados por digest y **baja postgres y redis de Docker Hub**. En un
host con salida a internet eso igual levanta en verde, con todos los health
checks pasando, y sólo lo descubrís en un host sin salida — que es
justamente el host que necesitaba el tar. (Es exactamente lo que hizo el tar
del piloto 0.1.0.) Tampoco podés hacer \`docker tag\` HACIA un digest, y por
eso el tar las envía re-etiquetadas y estas variables apuntan Compose a esos
nombres. En una instalación por **registry**, dejá las dos sin definir y
conservá los digests.
Desde 0.6.0 el proxy se envía como imagen \`sheepit-proxy\`, que se carga bajo
\`SHEEPIT_REGISTRY\` como las demás imágenes de Sheepit, así que
\`SHEEPIT_CADDY_IMAGE\` ya no existe; una línea sobrante en \`.env\` se ignora.
Un release ANTERIOR a 0.6.0 (una instalación nueva de uno, o un rollback a él) todavía
la lee: para esos agregá una tercera línea,
\`SHEEPIT_CADDY_IMAGE=sheepit.local/caddy:2.10-alpine\`, o Compose baja caddy de
Docker Hub exactamente como se describe arriba.

Verificá que no se bajó ninguna base — esto no debe imprimir nada:

    docker compose --env-file .env -f compose.byoc.yml up -d --wait 2>&1 | grep -i pulling

🔴 Con el tar offline, NO corras \`docker compose pull\` — nada resuelve
\`sheepit.local\` y el pull falla de forma confusa.

**Registry** — las imágenes viven en un registry privado (ECR); \`docker
pull\` devuelve \`denied\` hasta que te autenticás, típicamente con
\`docker login\` contra una identidad a la que soporte de Sheepit ya le dio
acceso de pull. 🔴 A la fecha, nunca se publicó una imagen versionada, así
que este camino no puede funcionar todavía sin importar las credenciales —
**el tar offline es el camino de instalación que funciona hoy.**

## Las variables que deben estar definidas antes de que arranque algo

Compose las interpola como \`\${VAR:?}\`, así que un valor **ausente o
vacío** detiene el stack antes de levantar un solo contenedor, nombrando
la variable. Nada queda a medio arrancar, y el stack que ya tenías sigue
funcionando.

${BYOC_REQUIRED_ENV.map((v) => "    " + v).join("\n")}

🔴 Ocho de las nueve vienen en \`.env.example\` como **líneas vacías para
completar, no como claves ausentes**. \`SHEEPIT_PUBLIC_URL\` es la excepción:
viene con un placeholder que parece real (\`https://sheepit.example.com\`)
para SATISFACER \`\${VAR:?}\` (un valor vacío falla ruidosamente en \`up\`; uno
ausente no necesitaría esta nota). \`example.com\` es DELIBERADAMENTE un
dominio reservado por RFC 2606 — ahora la API SE NIEGA A ARRANCAR con un
dominio que nunca puede ser real (un TLD reservado —
\`.invalid\`/\`.test\`/\`.example\` — o \`example.com\`/\`.net\`/\`.org\`),
nombrando el arreglo en el log de arranque, así que dejar esta línea sin
editar falla CERRADO en vez de levantar mal en silencio. Una instalación
piloto del 2026-09-09 tuvo esta misma clase de bug con otro valor reservado
(\`https://sheepit-pilot.internal.invalid\`) antes de que existiera este
chequeo. Un valor **loopback** (\`localhost\`, \`127.0.0.1\`, \`[::1]\`) sólo
genera un WARN — evaluar en \`http://localhost:8080\` antes de tener DNS/TLS
es una topología soportada (esta imagen corre con \`NODE_ENV=production\`, y
los navegadores igual tratan a localhost como contexto seguro), así que el
stack levanta pero CORS va a rechazar un frontend real más adelante.
Cualquier OTRO valor equivocado pero con pinta real (un dominio real mal
tipeado, el subdominio incorrecto) también sólo genera un warn — el chequeo
no puede distinguir un dominio real de uno equivocado, así que esos los
tenés que pescar vos. Configurala con tu URL pública real en cualquiera de
los casos. Una herramienta que sólo reescribe líneas no vacías las deja
vacías, y entonces el error se lee como una clave faltante.

Generá los secretos en hex, no en base64 — varios van embebidos en URLs y
un secreto base64 rompe dos de ellos — \`POSTGRES_PASSWORD\` y
\`POSTGRES_APP_PASSWORD\` van los dos a DSNs \`postgresql://…\`, donde un \`/\`
corta la contraseña:

    openssl rand -hex 32

La API además no arranca sin \`OAUTH_ENDUSER_CALLBACK_BASE\` — pero **no la
definas vos mismo**. Compose la deriva de \`SHEEPIT_PUBLIC_URL\` como
\`<public-url>/api\`, por eso \`.env.example\` la deja comentada en vez de
vacía. Es requerida en toda instalación, uses o no login social, así que
el arreglo ante una falla de arranque que la nombra es definir
\`SHEEPIT_PUBLIC_URL\`, no agregar la clave vos mismo.

## Cómo llegar a la API una vez levantada

🔴 Caddy rutea la API bajo \`/api/*\` y **quita el prefijo**. Consultar
\`http://host:8080/health\` devuelve **404 desde la app Next.js**, que se lee
exactamente como una API caída. Las rutas reales:

    /api/health                 liveness, pública
    /api/health/operability     requiere MONITORING_SCRAPE_TOKEN
    /api/v1/...                 la API del producto
    /api/auth/register          crear la primera cuenta

## El listener de SDK — un hostname público para tus apps

El bundle también corre un **listener sólo para SDK**, activo por defecto,
publicado en el puerto **8081** del host (\`SHEEPIT_SDK_PORT\`,
\`[dirección:]puerto\`, sólo lado host — \`8081:8081\` está mal). Sirve
únicamente las rutas que llaman los SDK (la lista de más abajo), en rutas \`/v1/...\` sin prefijo, y responde 404 a todo lo demás (dashboard, login,
\`/api/*\`, rutas de gestión). Los browsers y los teléfonos no llegan a una
instalación privada, así que los SDK necesitan **un hostname público** que
llegue a este puerto a través de un balanceador que termine TLS: sin caché,
cuerpos de hasta 1 MiB (excepto \`POST /v1/feedback/sdk\`, hasta 3300 KiB: el feedback puede
llevar tres capturas), health check en \`/_sheepit/proxy-health\`. Poné el
\`apiUrl\` del SDK en ese hostname pelado, sin \`/api\`. El listener acepta
sólo publishable keys: una secret key, una dev key o una sesión del dashboard
reciben \`403 PUB_KEY_REQUIRED\` ahí, así que los SDK de servidor siguen
usando la dirección privada \`/api\`. \`SHEEPIT_SDK_PUBLIC_URL\`
registra el hostname para que el dashboard (Install, SDK access) lo muestre;
no configura Caddy.
Para verificar un front, llamá a
\`/v1/ingest/capabilities?diagnostics=1\` con una publishable key: el bloque
\`request\` dice si llegó una cookie y si alguna pasó hasta la API. Con
\`SHEEPIT_SDK_DIAGNOSTICS=on\` muestra además la IP de cliente que resolvió
la API y las entradas de \`X-Forwarded-For\` que llegaron al 8081, con las
privadas enmascaradas. Activalo sólo mientras probás un front: la key es pública.
\`sheepit doctor --url <URL del front> --publishable-key <lp_pub_…>\` (la CLI)
corre todas las verificaciones a través del front, incluido un lote gzip que la
API valida sin guardar, y sale con error si alguna falla. \`SHEEPIT_SDK_CONFIG_STREAM=on\` (por defecto \`off\`) sirve además \`GET /v1/config/stream\` ahí, así los SDK nativos se enteran de un cambio de flag al instante y no en su próximo poll (300 s). Apagado, esa ruta da 404 y la config sigue siendo correcta, sólo que llega más tarde. Cada dispositivo mantiene entonces una conexión abierta: el front no debe bufferear respuestas y debe aguantar una conexión inactiva más de 20 s (la API manda un frame de keep-alive cada 20 s).${SELF_HOST_SDK_PATHS.es}

\`SHEEPIT_SDK_FRONT\` indica qué hay delante del 8081, y eso decide en qué
\`X-Forwarded-For\` confía el listener:

- \`none\` (por defecto) — el peer es el cliente. Sirve para exposición
  directa, un NLB con preservación de IP del cliente activada, o llamadores
  por VPN.
- \`load-balancer\` — un ALB en modo append. Confía en toda dirección
  privada, no sólo en el ALB. 🔴 Sólo si hay un ALB delante Y el security
  group del 8081 no admite nada más. Un firewall del host (\`ufw\`,
  \`firewalld\`) no cuenta: la regla DNAT de Docker corre antes. Detrás de
  NAT, un ingress de Kubernetes o un service mesh, los clientes de internet
  también llegan desde una dirección privada — ahí dejá \`none\`.
- \`custom\` — confía exactamente en los CIDR de \`SDK_TRUSTED_PROXIES\`.
- \`cloudfront\` — VPC origin → ALB interno protegido → 8081, los peers exactos
  del ALB en \`SDK_TRUSTED_PROXIES\` y la receta CloudFront del README del bundle.

🔴 Con \`-f compose.tls.yml\` el overlay fija \`SHEEPIT_SDK_FRONT=none\`,
pisando el \`.env\`, y no publica el 8081. Los SDK llegan entonces al
listener por HTTPS en el 443: poné en \`SDK_SITE_ADDRESS\` un segundo
hostname que resuelva a este host (Caddy emite su certificado igual que el
de \`SITE_ADDRESS\`), o apuntá los SDK a \`https://<SITE_ADDRESS>/api\`.

## Verificá que funciona, no sólo que responde

Un health check en verde no es evidencia de una instalación funcionando.
Posteá un evento real con una publishable key real y verificá que la fila
quedó escrita. El tema \`self_host_troubleshoot\` explica por qué importa.

Runbook completo: \`README.md\` en el bundle de instalación.
`,

  self_host_operate: `# Operar una instalación self-hosted de Sheepit

## El registro está abierto hasta que lo cierres

Una instalación nueva acepta registros de cualquiera que la alcance — es
el default en las dos topologías, porque el bundle no viene con un admin
sembrado y un default cerrado dejaría al operador afuera de su propio
primer arranque. La primera cuenta **no** es administradora
automáticamente. \`SHEEPIT_SIGNUP\` (\`open\` | \`invite\` | \`closed\`) es la
llave; bajo \`invite\`, \`SHEEPIT_SIGNUP_ALLOWLIST\` (direcciones o sufijos
\`@dominio\`) decide quién entra. Definí la política antes de exponer el
origen.

## Redis guarda datos, no sólo caché

Redis transporta el stream de ingest, no es un mero caché. **Una política
de evicción LRU es pérdida silenciosa de eventos.** En Redis administrado,
configurá \`noeviction\` y alarmá sobre memoria. Perder Redis es perder los
eventos en vuelo.

## Los eventos fuera de la ventana almacenable se rechazan, no se pierden en silencio

La ventana es **el conjunto de días para los que \`events_raw\` realmente
tiene una partición** — se lee del catálogo al aceptar, no se calcula con
un número fijo. Un evento con fecha fuera de ella se reporta en
\`rejected[]\` de la respuesta del lote con una razón nombrada y **nunca
cuenta como aceptado** — no consume tu \`202\`.

Ese conjunto crece con el tiempo de vida de la instalación, y por eso no
hay un único número:

- **Cada tick diario crea** particiones para 30 días hacia atrás y 29 hacia
  adelante.
- **La retención decide cuánto sobreviven** (90 días por defecto,
  30..1095, por tabla). Las particiones viejas sólo se borran cuando la
  retención las descarta.

Así, una instalación **nueva** llega a unos 30 días hacia atrás, mientras
que una que lleva tiempo corriendo llega hasta su borde de retención: ahí
una importación de 60 días sí es almacenable. Bajar la retención angosta
la ventana; subirla deja que la ventana siga creciendo, pero **no** recrea
retroactivamente particiones de días ya borrados o nunca creados.

Consecuencia práctica: si necesitás importar historia más profunda que la
ventana que tu instalación cubre hoy — lo más probable en una instalación
recién creada — eso no se arregla con una variable de entorno después de
los hechos. Planificalo antes de salir a producción, o consultanos.

## La dead-letter queue es un depósito, no un camino de recuperación

Un mensaje que falla repetidamente va a la DLQ en lugar de reintentar para
siempre. El ingest sigue fluyendo y un subconjunto de eventos simplemente
falta. **Mirá \`dlq_depth\`** — es lo único que reporta esto. Drenarla es una
acción deliberada del operador; inspeccioná antes de reprocesar, porque un
mensaje que falló por una razón estructural va a fallar de nuevo.

## Varias réplicas de la API están bien — el nombre del consumidor es por contenedor

El nombre del consumidor de cada réplica es \`<prefijo>_<hostname>_<pid>\`,
y el hostname del contenedor (no sólo el id de proceso) lo hace único bajo
Docker — cada réplica tiene su propia lista de pendientes, no la comparten.
Corré tantas réplicas de la API como necesites para HA.

## Los endpoints de operabilidad piden token

\`/api/health/operability\` y \`/api/health/prometheus\` requieren
\`MONITORING_SCRAPE_TOKEN\` como bearer token. Exponen nombres de
schedulers, profundidad de stream y DLQ, y contadores de consumidores:
útil para tu monitoreo, no para cualquiera.

## Backups

El bundle incluye un contenedor de backup por comodidad. Si tu plataforma
ya provee backups auditados y con rotación de claves, preferí ese — y tené
en cuenta que restaurar exige levantar **sólo** Postgres primero, sobre una
base vacía. Si arranca antes el migrador, bootstrapea un esquema y la
restauración lo rechaza.

## Retención

Por tabla, acotada entre 30 y 1095 días, default 90
(\`SHEEPIT_RETENTION_DAYS\`, o por tabla con p. ej.
\`SHEEPIT_RETENTION_DAYS_EVENTS_RAW\`). Es también el borde lejano de la
ventana almacenable de la sección de arriba — bajarla baja hasta dónde
puede llegar un backfill antes de que ingest lo rechace. Las dos
decisiones son una.

## El feedback queda en la instalación

\`feedback_submit\`, el \`sheepit feedback\` de la CLI y el widget del
dashboard guardan en el proyecto de quien envía, en esta base; no se envía
nada al proveedor. Los admins de la instalación lo leen en **Admin →
Feedback**; un admin de proyecto que no es admin de la instalación lo lee
con \`feedback_list\` o \`GET /v1/feedback\`. Un envío anónimo se rechaza
(401) — no hay una bandeja compartida donde ponerlo.
`,

  self_host_aws: `# Correr Sheepit en tu cuenta de AWS

## Las dos formas, y por qué no son equivalentes

**Compose en una EC2** — Postgres y Redis como contenedores. Sirve para un
piloto o un sandbox. El dueño de la base es superusuario.

**ECS + servicios administrados** — la forma de producción. Postgres
administrado (tipo RDS), Redis administrado (tipo ElastiCache), balanceador
interno, TLS terminando ahí.

🔴 **Toman caminos distintos de bootstrap de base de datos, y una prueba
verde en compose no es evidencia para el administrado.** Con Postgres en
contenedor el dueño es superusuario, así que el bootstrap mantiene
\`FORCE ROW LEVEL SECURITY\`. En Postgres administrado no hay superusuario y
\`BYPASSRLS\` es inalcanzable — el rol maestro deliberadamente no lo es — así
que el bootstrap toma una variante **NO FORCE**. El aislamiento entre
tenants es idéntico; lo que cambia es el mecanismo, porque la plataforma
lo obliga.

Consecuencia: validá el camino administrado contra una instancia
administrada. No lo infieras de un compose en verde.

## Restricciones de arquitectura que muerden

**x86_64.** Construí cada imagen con \`--platform linux/amd64\`. Una imagen
arm64 hecha en Apple silicon carga bien en un host x86 y muere en
\`docker compose up\` con \`exec format error\` — después de construir el
artefacto, enviarlo, y con un operador frente al teclado.

**Tu WAF va a inspeccionar las rutas de ingest y de auth.** Escribí las
reglas contra \`POST /api/v1/ingest\` y \`/api/auth/*\` — **las rutas previas
al strip**. Tu WAF está DELANTE de Caddy, y Caddy es quien saca el \`/api\`;
las reglas escritas contra \`/v1/ingest\` o \`/auth/*\` no matchean nada y no
protegen nada, en silencio. Ingest lleva lotes gzipeados y auth lleva
credenciales — las dos son formas que un ruleset de WAF en endurecimiento
tiende a romper. Probalas detrás del WAF, no delante.

**TLS en el balanceador.** Poné \`SHEEPIT_PUBLIC_URL\` en el origen
público. Las IPs de cliente y los rate limits dependen de
\`TRUST_PROXY_HOPS\` y \`TRUSTED_PROXIES\` juntos — leé el bloque
siguiente antes de tocar cualquiera de los dos; "la cantidad de proxies
por delante" es el valor correcto en una sola de las topologías de
abajo.

🔴 **\`TRUST_PROXY_HOPS\` solo no alcanza, y subirlo solo es peor que
dejarlo.** Caddy mismo ignora \`X-Forwarded-*\` de cualquier peer que no
esté en \`trusted_proxies\` (su propio default anti-spoofing desde la
2.5); el Caddyfile del bundle lo expone como \`TRUSTED_PROXIES\`, sin
setear ⇒ \`private_ranges\`.

🔴 **La regla que los ata: nunca subas \`TRUST_PROXY_HOPS\` por encima
de 1 sin ANTES acotar \`TRUSTED_PROXIES\` al CIDR propio del
balanceador.** Con \`private_ranges\`, una entrada de
\`X-Forwarded-For\` puesta por el cliente sobrevive a Caddy, así que
pelar dos entradas de una cadena que realmente tiene una cae justo en
esa entrada falsificada — una IP de cliente equivocada se convierte en
una ELEGIDA POR EL ATACANTE. \`.env.example\` trae
\`TRUST_PROXY_HOPS=1\` con \`TRUSTED_PROXIES\` comentado: equivocada
pero no falsificable en todas las topologías, elegible por el atacante
en ninguna. Tres casos:

- **L7 que appendea — un ALB en su default
  \`routing.http.xff_header_processing.mode=append\`, o CloudFront:**
  poné \`TRUSTED_PROXIES\` en el CIDR propio del balanceador, sea cual
  sea, Y \`TRUST_PROXY_HOPS=2\`. Un solo paso, las dos líneas, en ese
  orden. Si dejás los defaults, \`request.ip\` resuelve a la dirección
  del balanceador — una sola IP para todos los usuarios, así que todos
  los rate limits por IP colapsan en un solo balde. Esa es la falla
  molesta, no la explotable. 🔴 Verificá que las dos líneas hayan
  quedado con un curl A TRAVÉS del balanceador (más abajo), no con
  \`GET /health/operability\`: en una instalación solo interna
  \`request.ip\` es una ENI RFC1918 del balanceador antes del arreglo y
  un cliente RFC1918 después, y las dos reportan el mismo
  \`resolved_client_ip_is_private\`. Ojo además con que las dos líneas
  arreglan sólo el tier de API: \`/api/contact\` y
  \`/api/log-boot-error\` los sirve el tier web, que lleva una constante
  fija de un hop, así que siguen colapsados en la dirección del
  balanceador. Las direcciones de CloudFront hacia el origen
  son públicas y quedan fuera de \`private_ranges\`, así que ahí el
  default no cubre nada.
- 🔴 **NLB con \`preserve_client_ip.enabled=true\` en el target
  group:** poné \`TRUSTED_PROXIES=\` (VACÍO) y \`TRUST_PROXY_HOPS=1\`.
  El peer que ve Caddy ES el cliente real, y un front L4 reenvía el
  \`X-Forwarded-For\` del cliente tal cual. Caddy decide la confianza
  por el PEER, así que con un cliente público \`private_ranges\` no
  cambia nada — pero en un NLB INTERNO la dirección preservada del
  cliente es RFC1918 y cae dentro de \`private_ranges\`, y ahí Caddy le
  cree el \`X-Forwarded-For\` que ese cliente mandó. Vacío es correcto
  en los dos casos. Verificá el atributo: viene DESACTIVADO por default
  en un target group de tipo \`ip\` con protocolo TCP o TLS (la forma
  ECS \`awsvpc\` / Fargate).
- 🔴 **Sin configuración segura — un front L4 con
  \`preserve_client_ip.enabled=false\`, o un ALB en
  \`routing.http.xff_header_processing.mode=preserve\` o \`remove\`.**
  Un ALB es capa 7 y SIEMPRE termina la conexión, así que el peer de su
  target es siempre la ENI del ALB; \`preserve_client_ip.enabled\` es un
  atributo de target group de NLB y no existe para un ALB.
  \`preserve\` reenvía el \`X-Forwarded-For\` del cliente tal como
  llegó, SIN agregar la dirección que el ALB observó, así que la única
  dirección de cliente presente es la que escribió el cliente. Si
  quedaste acá: \`TRUSTED_PROXIES=\` vacío y \`TRUST_PROXY_HOPS=1\` —
  \`request.ip\` queda en la ENI del balanceador, equivocada pero no
  falsificable; con \`2\` te queda lo que haya tipeado el cliente. El
  arreglo es un cambio en el FRONT: el modo \`append\` por default del
  ALB, un ALB L7 adelante, \`preserve_client_ip.enabled\`, o Proxy
  Protocol v2 (que este bundle no trae).

🔴 **La opción (b) — Caddy terminando TLS él mismo en una instalación
SOLO INTERNA — también necesita \`TRUSTED_PROXIES=\` (vacío).** En una
(b) expuesta a internet el peer de Caddy es el browser, en una dirección
pública fuera de \`private_ranges\`, así que el default no confía en
nada y no cambia nada. Detrás de una VPN o de un balanceador privado —
la forma que la mayoría de las instalaciones self-hosted realmente
corre — la dirección de cada usuario cae dentro de \`private_ranges\`,
así que el default convierte a CADA usuario en un proxy confiable: Caddy
le cree el \`X-Forwarded-For\`, el \`X-Forwarded-Proto\` y el
\`X-Forwarded-Host\` que manda cada usuario. Con \`TRUST_PROXY_HOPS=1\`
un XFF falsificado todavía no llega a \`request.ip\` (Caddy agrega su
propio peer al final), pero los headers de proto/host se corrompen de
entrada y con \`2\` la IP de cliente también sería falsificable.
\`TRUST_PROXY_HOPS\` queda en 1.

🔴 **Nunca pongas \`TRUSTED_PROXIES=0.0.0.0/0\` (ni \`::/0\`)** — eso
confía en todo llamador de internet y deja \`X-Forwarded-For\`
completamente bajo control del atacante. \`private_ranges\` es una
comodidad para levantar la primera instalación, no un límite de
seguridad: confía en toda instancia de la VPC que pueda rutear al puerto
publicado. Restringí eso con un security group.

Verificá con \`/api/internal/diagnostics/echo-ip\` **a través** del
balanceador, no desde el host mismo — un curl por loopback es confiable
en cualquier caso y no prueba nada. Y verificá también el caso negativo:
mandá un \`X-Forwarded-For: 6.6.6.6\` inventado y asegurate de que NO
vuelva como \`request_ip\`. \`GET /health/operability\` lleva el veredicto
permanente en su campo \`proxy_forwarding\`.

🔴 Un veredicto marcado ahí no siempre es una mala configuración: una
instalación detrás de un NLB marca \`possible_l4_termination\` por
construcción (TLS termina arriba, así que \`x-forwarded-proto\` dice
\`http\`), y una instalación solo interna tiene direcciones de cliente
genuinamente RFC1918, reportadas como \`resolved_client_ip_is_private\`
con confianza BAJA. \`client_ip_stripped\` (confianza alta) es el que
siempre significa que algo está roto.

🔴 **Nunca apuntes la URL de API de la app web a un origen distinto del de
la app web.** Las cookies de refresh cross-origin se descartan en silencio
incluso cuando ambos lados comparten dominio registrable. Mismo origen,
ruteado por path — que es lo que hace la configuración de Caddy incluida.

**ElastiCache:** \`noeviction\`. Ver el tema \`self_host_operate\`.

**Salida a internet:** si la VPC no llega a Docker Hub, usá el tar offline
— incluye las imágenes base, así que la instalación no necesita internet.

## Registry

Los pulls entre cuentas necesitan una policy de **repositorio** del lado
del registry además del IAM del lado que hace pull. 🔴 Pero antes de
depurar IAM: **nunca se publicó una imagen versionada** a ese registry,
así que un \`denied\` hoy es al menos tan probable que signifique "no hay
nada que pullear" como "falta la policy". Confirmá con soporte de Sheepit
cuál es el caso de tu instalación antes de invertir tiempo del lado del
IAM. Muchos equipos de plataforma replican a su propio registry de todas
formas. El tar offline evita esto por completo y es el camino que
funciona hoy.
`,

  self_host_troubleshoot: `# Diagnóstico self-hosted — síntomas, no causas

Diagnosticá desde el síntoma que ves.

## \`docker compose up\` termina al instante nombrando una variable

Esa variable está ausente **o vacía** en \`.env\`. Compose se niega a
interpolar y frena antes de levantar nada. Falla limpia, nada a medias.
La lista completa está en \`self_host_install\`.

## \`exec format error\` al arrancar

Una imagen arm64 en un host x86. Reconstruí con \`--platform linux/amd64\`.
🔴 Si reconstruís en Apple silicon, borrá antes las imágenes base fijadas:
\`docker pull --platform\` corta camino si el digest ya está en el store
local y se queda con la arm64. La señal de que salió bien: compose
**advierte** que la plataforma de la imagen no coincide con la del host.

## \`/health\` devuelve 404

Estás pegándole a la app web. La API está bajo \`/api/*\`, con el prefijo
removido. Probá \`/api/health\`.

## Todo está healthy pero no aparecen datos

La causa más probable **no** es una integración rota.

- **Los health checks no reflejan los consumidores del stream.** Tienen
  sus propias conexiones. La API sirve tráfico — y reporta \`redis: ok\` —
  antes de que los consumidores se conecten, segundos antes en un arranque
  nuevo. Los eventos posteados en esa ventana quedan **demorados, no
  perdidos**: el grupo de consumidores se crea en \`0\`, así que al
  conectarse reproduce todo lo que ya está en el stream desde el
  principio. Posteá un evento, esperá unos segundos, y verificá la fila;
  si genuinamente nunca aparece, revisá las firmas directas abajo.
- **Eventos fuera de la ventana almacenable** se rechazan en el momento
  de aceptar — quedan en \`rejected[]\` de la respuesta del lote con una
  razón nombrada y nunca cuentan para \`accepted\`. Ver \`self_host_operate\`
  para la ventana.
- **Firma directa**, si podés ver los errores de Postgres:
  \`23514 no partition of relation "events_raw" found for row\`.

## Un cambio de flag no se aplica de inmediato

Es esperado, no un bug, y tiene dos partes independientes — fijate qué
SDK estás usando antes de asumir el número de abajo. Del lado de la API:
un caché L1 en memoria (TTL 30s) más un L2 en Redis (60s), así que un
cambio puede tardar hasta ~90s en salir de la API. Del lado del cliente:
el intervalo de polling propio del SDK del browser, encima de eso —
\`configRefreshInterval\` en tu \`@sheepit-ai/sdk-js\` instalado, 5 minutos
por defecto y configurable por instalación. El dashboard muestra el valor
nuevo **de inmediato**; el ETag cambia aunque el valor servido pueda
seguir atrasado en ambas capas.

## Todos los eventos del SDK muestran la misma IP

La perilla equivocada es \`TRUST_PROXY_HOPS\`: gobierna sólo el tráfico del
dashboard. El tráfico de SDK entra por el listener del 8081, que resuelve
el cliente por su cuenta y se maneja con \`SHEEPIT_SDK_FRONT\`. Con el
\`none\` por defecto, un ALB delante hace que cada usuario del SDK sea la
dirección del ALB. Sólo después de cerrar el 8081 a ese ALB: para un ALB directo que agrega XFF, usá \`SHEEPIT_SDK_FRONT=load-balancer\`; para CloudFront mediante un ALB protegido, usá \`SHEEPIT_SDK_FRONT=cloudfront\` con peers exactos del ALB en \`SDK_TRUSTED_PROXIES\` y la receta CloudFront del README del bundle. Si los clientes llegan directo o por VPN, no cambies nada; los headers enviados por un cliente no establecen confianza.
Un NLB con preservación de IP del cliente **apagada** no se arregla con ningún valor: encendé la
preservación o usá un ALB.

\`GET /api/health/operability\` (requiere \`MONITORING_SCRAPE_TOKEN\`) informa
el peor veredicto desde que arrancó la API en \`proxy_forwarding_sdk_listener\`
(null hasta el primer request por el 8081), con un \`remedy\` en términos de
\`.env\`. Es independiente de \`proxy_forwarding\` del dashboard. Resultados:

- \`sdk_listener_ok\` — nada que cambiar.
- \`sdk_listener_untrusted_forwarder\` — un peer privado mandó
  \`X-Forwarded-For\` y no es de confianza. Si no hay nada delante, lo mandó
  un host de tu red: no cambies nada.
- \`sdk_listener_cdn_front\` — CloudFront o Cloudflare directo delante; no
  está soportado; CloudFront mediante un ALB protegido requiere modo \`cloudfront\` y la receta CloudFront del README.
- \`sdk_listener_unknown_shape\` — tu \`Caddyfile\` es más viejo o más nuevo
  que la API; reemplazalo por el de este release, llevando tus cambios.
- \`sdk_listener_private_peer\` — todos los llamadores quedan registrados
  como una sola dirección privada: esperado por VPN, mal con un balanceador
  bajo \`none\`.
- \`sdk_listener_front_sent_no_address\` — hay \`load-balancer\`/\`custom\` pero
  el peer de confianza no mandó \`X-Forwarded-For\`: un host que llega al 8081
  esquivando el balanceador (cerrá el 8081 al balanceador), un NLB, o un ALB
  que no está en modo append. Un NLB no agrega ningún header: poné
  \`SHEEPIT_SDK_FRONT=none\`.
- \`sdk_listener_client_sent_xff\` — un llamador público mandó su propio
  header y se ignoró. Correcto, no se marca.
- \`sdk_listener_direct_no_xff\` — el puerto SDK público de la propia API
  (\`SHEEPIT_SDK_PUBLIC_PORT\`) recibió un pedido sin \`X-Forwarded-For\`. Si
  el puerto está expuesto directamente a propósito, no cambies nada; si no
  (un NLB), poné un ALB delante. El health check del ALB no lo dispara.
- \`sdk_listener_direct_front_is_client\` — puerto SDK público: todos los
  llamadores quedan registrados como el peer TCP. Sólo si hay un ALB que
  agrega \`X-Forwarded-For\` delante y nada más llega al puerto, subí
  \`TRUST_PROXY_HOPS\` (un ALB = 1).
- \`sdk_listener_direct_chain_short\` — puerto SDK público: menos entradas de
  \`X-Forwarded-For\` que \`TRUST_PROXY_HOPS\`; bajalo.
- \`sdk_listener_direct_public_peer\` — puerto SDK público: el peer TCP es una
  dirección pública, no hay un ALB delante. Con \`TRUST_PROXY_HOPS=0\` sólo
  se marca si el peer mandó \`X-Forwarded-For\` (no cambies nada con
  exposición directa deliberada); si no, cada llamador elige su
  dirección: poné un ALB delante.

## El puerto 8081 ya está en uso

\`docker compose up\` no puede enlazar el puerto host del listener de SDK.
Elegí otro con \`SHEEPIT_SDK_PORT=8082\` (sólo lado host, y apuntá el target
group del balanceador a ese puerto). Loopback (\`127.0.0.1:8081\`) no
resuelve el choque — otro proceso en \`0.0.0.0:8081\` lo sigue ocupando —
pero es lo correcto si no usás el listener. No aplica con
\`compose.tls.yml\`, que no publica el 8081.

## El login funciona y después se cae la sesión

Casi siempre es una cookie cross-origin. La app web y la API tienen que
compartir origen — ver \`self_host_aws\`.

## La restauración rechaza el dump

Levantá **sólo** Postgres, sobre una base vacía. Si arranca antes el
migrador, bootstrapea un esquema y la restauración lo rechaza.

## Reportar algo que no está acá

Usá \`feedback_submit\`. 🔴 Postea a la API a la que apunta este servidor
MCP — si es tu propia instalación, queda en **tu** base, en el proyecto de
la clave, y nunca sale de la instalación. Tus admins lo leen en **Admin →
Feedback** o con \`feedback_list\`. Para que llegue al proveedor, usá una
cuenta hosted: \`SHEEPIT_API_URL\` = \`https://api.sheepit.ai\` con la clave
de esa cuenta.
No hay valor por defecto: \`SHEEPIT_API_KEY\` sin \`SHEEPIT_API_URL\` es un
error, así que la clave de tu instalación nunca se nos envía por omisión.
`,

  debugging_with_sheepit: `# Debugging con Sheepit

Sheepit instrumenta tu app — eso significa que Sheepit también es tu
debugger post-hoc cuando algo sale mal en prod. Tres herramientas
principales:

## insights_query — analítica ad hoc

La herramienta poderosa del LLM. Cualquier timeseries / breakdown que el
usuario pida. "¿Bajaron los signups ayer?" / "¿Errores por hora por
versión?" / "¿Dónde aterrizan los usuarios de EE. UU.?".

  Tool:  insights_query
  Poder: filtros sobre event_properties.* + event_context.* (profundidad ≤ 5)
  Kinds: timeseries, numeric_property, ratio, compare, funnel, retention — ver \`sheepit_help { topic: "insights" }\`

## user_flags_explain — qué recibió este usuario, y por qué

"¿Por qué el usuario X vio el checkout viejo?" Llama a \`user_flags_explain\`
con el id de usuario de la app y un environment (opcional \`flag\`): muestra
el valor de cada dispositivo vinculado, la fuente que decidió y las etapas
omitidas. Solo lectura, sin medición.

## Timeline de ChangeEvent — qué se desplegó antes de que algo se rompiera

Cada mutación de flag / regla / rollout / experimento / release / campaña
escribe una fila \`ChangeEvent\`. \`GET /v1/changes\` (paginado por cursor) +
\`/v1/changes/:id\`. Filtra por entity_type / entity_id / rango de tiempo.

Caso de uso: apareció una regresión a las 14:32; trae \`/v1/changes\` de
la hora previa para ver exactamente qué flip de flag / paso de rollout /
deploy de release correlaciona. A menudo es root-cause instantáneo.

## Audit log — quién hizo qué

\`/v1/admin/audit/events\` (gateado por admin) muestra cada mutación
autenticada. Filtra por actor / action / resource_type. Úsalo cuando el
cambio no fue un deploy de release sino un cambio de configuración hecho
por un compañero o admin.

## Releases + health

Las filas \`Release\` se crean de forma explícita — desde CI con
\`sheepit releases create\`, o con \`POST /v1/releases\` — una por
plataforma (\`all\` se rechaza). Un push a GitHub nunca crea una: la
integración sólo registra commits. Los eventos se atribuyen a un release
comparando \`appVersion\` (y el build number) en el ingest. Cada Release acumula:
  - tasa crash-free
  - tasa de error
  - latencia p50 / p99
  - snapshots de health rolling de 30 min (cada 5 min)

\`/v1/releases/:id/health\` devuelve el snapshot más reciente. El template
de Errors & Health visualiza esto por release.

## Auto-pause + regresión por cambio

Si un release en rollout entra en estado crítico con ≥50 sesiones, el
snapshotter pausa el rollout automáticamente y escribe
\`$release_regression\` / \`$change_regression\` en events_raw. Vigila esos
nombres de evento en insights_query — son sistema de alerta temprana,
no operación normal.

## Eventos $error — fallos no capturados

\`@sheepit-ai/sdk-js\` BrowserErrorCapture instala window.onerror +
unhandledrejection. \`@sheepit-ai/server\` hace lo mismo para Node. Cada
crash / no capturado dispara \`$error\` con stack + url + version.
Consulta los recientes:

    \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "breakdownProperty": "event_properties.message",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Si un solo mensaje de error domina, esa es la regresión.`,

  credentials: `# Credenciales

El servidor MCP lee \`~/.sheepit/credentials.json\`, que se llena con:

  sheepit login --device --no-input

Login OAuth con código de dispositivo contra \`api.sheepit.ai\`: imprime una URL y un
código para que una persona apruebe en cualquier navegador, y no abre nada acá. El
mismo archivo de credenciales alimenta al CLI Y al servidor MCP, así que un solo
login autentica ambas superficies.

## Selección de perfil por llamada

\`credentials.json\` puede contener N perfiles con nombre. Configura
\`SHEEPIT_PROFILE=<nombre>\` (variable de entorno) antes de lanzar el MCP
para elegir uno. El perfil default es el usado más recientemente.

## Estampado de fuente de la key

El flujo OAuth genera keys \`lp_sec_*\` estampadas con \`source = "mcp"\`
del lado de Sheepit, así que cualquier efecto colateral (campaña registrada,
flag modificado, widget escrito) es auditable hasta el origen MCP vía
\`api_keys.source\` + la tabla AuditLog.

## Qué environment lee una key

Una key de \`sheepit login\` pertenece a un proyecto, y su environment propio
es **Production**: el default cuando nada más nombra uno. Nada se elige al
iniciar sesión, y la key nunca queda limitada a Production. Qué environment usa
una llamada, gana la primera coincidencia:

1. el \`environment\` (un slug) o el \`environment_id\` de la propia llamada;
2. el default global guardado con \`environment_use\` (o \`sheepit env use\` en una
   terminal; es la misma configuración, así que la CLI y el MCP la comparten);
3. el environment propio de la key (Production), cuando no envías nada.

El default guardado lo respetan \`insights_query\`, \`release_list\`,
\`release_regressions\`, \`rule_list\`, \`user_flags_explain\` y \`experiment_create\` (donde cubre el
environment obligatorio). \`release_health\`, \`rule_create\`, \`rule_update\` y
\`campaign_create\` lo ignoran: usan un environment solo si la llamada nombra
uno, y sin él \`release_health\` cubre todos los environments y las escrituras
se aplican a todos. Llama a
\`environment_list\` para ver los environments (id, nombre, slug), el default de
la key y el que usan las llamadas ahora, y pasa un slug como \`environment\`.
Cada proyecto tiene sus propios slugs (los nuevos traen \`dev\` / \`stg\` /
\`prd\`), así que léelos de la lista. Cada resultado dice qué environment leyó.
\`environment_use\` con \`clear: true\` (o \`sheepit env clear\`) borra el default
guardado.

## Reemplazar credenciales

Si las keys del usuario se filtran: un admin del proyecto la revoca en el dashboard
(Settings → API Keys; ninguna API key puede revocar keys). Si es la única secret
key del proyecto, crea primero una de reemplazo (la última no se puede revocar).
Luego vuelve a ejecutar \`sheepit login --device --no-input\` para crear una nueva. El default de environment
guardado se conserva con el nuevo login.`,
};

export const QUICKSTART_BODY_ES: Record<(typeof QUICKSTART_RECIPES)[number], string> = {
  measure_a_campaign: `# Receta: medir una campaña que envías desde tus propias herramientas

Sheepit no envía. Tú envías desde tu herramienta de email / anuncios / push;
Sheepit mide lo que llega. Pasos:

  1. \`campaign_list\` — verifica si la clave de campaña ya existe.
  2. Regístrala (no envía nada) con \`campaign_create\`:

\`\`\`json
{
  "key": "fall_promo",
  "name": "Promo de otoño",
  "goal": "Registros desde el email de otoño",
  "success_metric": { "event_name": "signup_completed" }
}
\`\`\`

  3. En tu propia herramienta, etiqueta TODOS los enlaces con
     \`utm_campaign=fall_promo\` (más \`utm_source\` / \`utm_medium\`). El SDK
     registra los UTM al inicio de la sesión en \`event_context.attribution\`.
  4. Cuando llegue tráfico, cuenta a quienes convirtieron con \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "filters": [
      { "field": "event_context.attribution.utm_campaign", "op": "eq", "value": "fall_promo" }
    ],
    "interval": "total",
    "completeDaysOnly": true,
    "range": { "kind": "relative", "last": "30d" },
    "aggregation": { "kind": "count_distinct", "field": "subject" }
  }
}
\`\`\`

     Para comparar campañas, quita el filtro y usa
     \`query.breakdownProperty: "event_context.attribution.utm_campaign"\`.
  5. Opcional: \`campaign_results\` para el agregado guardado, o
     \`dashboard_create\` para conservar la lectura.

## Nombra el método

Esto es **observacional**: cuenta sesiones etiquetadas con la clave y las
conversiones en esas mismas sesiones. No es incrementalidad ni lift; eso
requiere un holdout aleatorizado con potencia suficiente. Una conversión en una
sesión posterior sin etiqueta no se acredita. \`completeDaysOnly: true\` deja el
día parcial de hoy fuera del total y de cualquier comparación. En una instalación
BYOC anterior a 0.4, \`interval: "total"\` y \`count_distinct: "subject"\` se
rechazan (400); pide al operador que actualice. Es atribución por sesión de
conversión. Las consultas sobre la instantánea de primer contacto del dispositivo
(\`event_context.first_touch\`, su primera sesión no directa) usan otro método,
así que los dos no van a coincidir.`,

  create_dashboard: `# Receta: crear un dashboard desde un template

## Descubrir

  1. \`dashboard_template_list\` — muéstrale al usuario los blueprints
     disponibles
  2. \`dashboard_template_get\` con \`template_id\` = el id elegido — obtén las specs de
     los widgets

\`dashboard_template_get\`:

\`\`\`json
{ "template_id": "friction" }
\`\`\`

## Materializar

  3. \`dashboard_create\`:

\`\`\`json
{
  "name": "<custom>",
  "description": "..."
}
\`\`\`
  4. Por cada widget del template, llama a \`widget_create\`. Un widget de
     template NO es un payload válido tal cual — arma cada llamada así:
       - \`dashboard_id\` — el id que devolvió \`dashboard_create\`.
       - \`type\` — los widgets de template no lo traen. Usa el
         \`query.kind\` del widget (\`"timeseries"\` en todos los templates
         actuales).
       - \`name\` — obligatorio, 1–120 caracteres. Algunos widgets de template
         tienen \`name: ""\`; ponles un nombre, p. ej.
         \`"<event> by <breakdownProperty>"\`.
       - \`query\`, \`viz\`, \`position\` — cópialos sin cambios.
     Ejemplo (el primer widget del template \`device-breakdown\`):

     \`widget_create\`:

\`\`\`json
{
  "dashboard_id": "<id del dashboard del paso 3>",
  "type": "timeseries",
  "name": "Sessions by OS name",
  "query": {
    "kind": "timeseries",
    "event": "$session_start",
    "filters": [],
    "interval": "day",
    "range": { "kind": "relative", "last": "30d" },
    "aggregation": { "kind": "count_distinct", "field": "subject" },
    "breakdownProperty": "os_name"
  },
  "viz": { "kind": "timeseries", "chartType": "bar" },
  "position": { "x": 0, "y": 0, "w": 6, "h": 3 }
}
\`\`\`

     O haz los pasos 3+4 en una sola llamada atómica a
     \`dashboard_materialize\`: sus \`widgets[]\` usan la misma forma
     \`type\` / \`name\` / \`query\` / \`viz\` / \`position\` (sin \`dashboard_id\`).

## Personalizar

  5. \`widget_update\` para cambiar la query / visualización / breakdown
  6. \`widget_delete\` para descartar los que no son relevantes

## Desde cero

  Saltea 1+2; arranca en \`dashboard_create\` y agrega widgets vía
  \`insights_query\` para validar la query primero, luego \`widget_create\`
  para persistirla.`,

  analyze_signups: `# Receta: investigar una caída de signups

## Visualiza la caída

  1. \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "day",
    "range": { "kind": "relative", "last": "30d" },
    "aggregation": { "kind": "count" }
  }
}
\`\`\`
  2. Léele al usuario los conteos diarios. Identifica la fecha de la caída.

## Desglosa por fuente

  3. \`insights_query\` de nuevo con \`query.breakdownProperty\` en:
     "event_context.attribution.utm_source"  → ¿se secó alguna fuente?
     "event_context.attribution.landing_page" → ¿cambió alguna campaña?
     "event_properties.signup_method"        → ¿se rompió Google OAuth?

## Crúzalo con errores

  4. \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "hour",
    "range": { "kind": "relative", "last": "7d" },
    "breakdownProperty": "event_properties.message",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`
     Si una ruta empezó a devolver 500 el día que cayeron los signups,
     esa es la causa.

## Crúzalo con releases

  5. Compara el timestamp del inicio de la caída con el \`createdAt\` del
     \`Release\` más reciente — si hubo un deploy dentro de la hora de la
     caída, mira el diff.

## Persiste la respuesta

  6. Si la caída es real, déjala registrada para los admins del proyecto,
     que la leen con \`feedback_list\` — \`feedback_submit\`:

\`\`\`json
{
  "type": "bug",
  "message": "<lo que encontraste>"
}
\`\`\``,

  ship_feedback: `# Receta: capturar puntos de fricción en línea

  1. \`feedback_submit\`:

\`\`\`json
{
  "type": "bug",
  "message": "<las palabras del usuario; cítalas cuando puedas>"
}
\`\`\`
     \`type\` es uno de \`"bug"\` | \`"feature"\` | \`"general"\`.

El MCP estampa automáticamente \`metadata.source = "mcp"\` + info de
versión. Devuelve \`{ id, created_at }\` cuando hay éxito.

  2. Un admin del proyecto revisa la cola con \`feedback_list\` y abre uno
     con \`feedback_get\` (quien no es admin recibe 403).

Cuándo llamarla sin que te lo pidan:
  • El usuario dice "esto es confuso" / "esperaba X pero obtuve Y"
  • Un error de una herramienta es poco útil
  • El usuario tuvo que hacerte una pregunta que CUALQUIER usuario futuro
    también va a hacer

Cuándo NO llamarla:
  • El usuario hizo una pregunta y obtuvo una respuesta — eso es happy path
  • La fricción está antes de Sheepit (npm / red / configuración del usuario)`,

  instrument_signup_funnel: `# Receta: instrumentar el funnel de signup

Objetivo: trackear cada signup de extremo a extremo y crear un gráfico personalizado.

## Paso 1 — confirma los nombres canónicos

  \`event_catalog_canonical\`:

\`\`\`json
{
  "category": "auth"
}
\`\`\`

Vas a obtener \`signup_completed\`, \`login_succeeded\`, \`login_failed\`.
Usa esos nombres exactos — los templates prearmados los consultan.

## Paso 2 — lado cliente: trackea el submit del formulario

  Web (React):
    import { useTrack } from '@sheepit-ai/react';
    function SignupForm() {
      const track = useTrack();
      const onSubmit = async (values) => {
        track('signup_submitted', { method: 'email' });
        try {
          await api.signup(values);
          // el éxito se maneja del lado servidor (siguiente paso)
        } catch (err) {
          track('signup_failed', { reason: err.code });
        }
      };
    }

\`signup_submitted\` es un evento custom (no canónico) — es la señal de
intención de signup, no la de éxito. Inclúyelo para diagnosticar el
funnel; el canónico \`signup_completed\` se emite solo del lado servidor.

## Paso 3 — lado servidor: trackea el éxito después del write a DB

  Node (Fastify / Express):
    import { sheepit } from '../lib/sheepit';
    app.post('/auth/signup', async (req, reply) => {
      const user = await db.user.create({ ... });
      // CRÍTICO: trackea DESPUÉS del write a DB, no antes
      sheepit.track('signup_completed', { method: 'email', plan: req.body.plan }, user.id);
      return reply.code(201).send({ user });
    });

El binding de user_id es lo que después permite que los dashboards /
cohorts por usuario funcionen. Si solo emites del lado cliente,
anonymous_id es el único id y rebindearlo a user_id después es engorroso.

## Paso 4 — verifica

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Deberías ver conteos dentro de los ~30s de un signup real. Si no, mira la
pestaña de network en dev tools — \`/v1/ingest\` debería devolver 200, no 4xx.

## Paso 5 — crea un gráfico personalizado de signup

No hay un template de signup. Crea un dashboard con \`dashboard_create\` y
agrega la consulta verificada del paso 4 mediante \`widget_create\`:

\`\`\`json
{
  "dashboard_id": "<dashboard id>",
  "type": "timeseries",
  "name": "Signups",
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "hour",
    "range": {
      "kind": "relative",
      "last": "today"
    },
    "aggregation": {
      "kind": "count"
    }
  },
  "viz": {
    "kind": "timeseries",
    "chartType": "line"
  },
  "position": {
    "x": 0,
    "y": 0,
    "w": 6,
    "h": 3
  }
}
\`\`\``,

  add_first_flag: `# Receta: agregar el primer feature flag del cliente

Objetivo: el cliente puede lanzar una feature en oscuro y prenderla para
una cohort sin desplegar.

## Paso 1 — instala el SDK (saltea si ya está)

  Web (Next.js):  npm i @sheepit-ai/react @sheepit-ai/sdk-js
  Monta el SheepitProvider en la raíz de la app con la publishable key.
  Mira \`sheepit_help { topic: "sdk_integration" }\` para el snippet.

## Paso 2 — elige un nombre de flag

Convención: snake_case, presente, orientado a la acción.
  ✓ show_new_pricing, enable_dark_mode, kill_legacy_checkout
  ✗ NewPricing, pricingV2

## Paso 3 — lee el flag en el código

  React:
    import { useFlag } from '@sheepit-ai/react';
    function PricingPage() {
      const showNew = useFlag('show_new_pricing', false);
      return showNew ? <NewPricing /> : <OldPricing />;
    }

El default \`false\` es lo que ven los usuarios si el SDK no se inicializó
o el flag aún no existe — elige un default que signifique "lo que ven hoy".

## Paso 4 — registra el flag en Sheepit

Créalo acá mismo sin salir del chat:

  \`flag_create\`:

\`\`\`json
{
  "key": "show_new_pricing",
  "name": "Show New Pricing",
  "value_type": "boolean",
  "default_value": false,
  "platforms": [
    "web"
  ]
}
\`\`\`

Matchea la key en el código exactamente. \`flag_create\` necesita el rol
editor: la key \`lp_sec_*\` de \`sheepit login\` actúa con el rol de la persona
que inició sesión, así que la sesión de un viewer puede leer pero no crear. O
abre https://www.sheepit.ai/app/flags → New Flag en el dashboard. Edita
metadata después con \`flag_update\`; lista con \`flag_list\`.

## Paso 5 — préndelo para una cohort

En el detalle del flag en el dashboard:
  - Agrega una Rule: \`country eq US\` → value \`true\`. 100% de los
    usuarios de EE. UU. lo ven.
  - O agrega un Rollout: 5% → 25% → 100% en una semana. Determinístico
    por user_id, así que el mismo usuario se queda en su bucket mientras
    rampeas.

## Paso 6 — codegen para tipos seguros

  npx @sheepit-ai/cli codegen

Genera \`src/generated/flags.ts\` con un const \`Flags\`. Cambia a:

    const showNew = useFlag(Flags.show_new_pricing, false);

Ahora un typo falla en compile, no en fallback silencioso al default.

## Paso 7 — observa

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$page_view",
    "interval": "day",
    "range": { "kind": "relative", "last": "7d" },
    "filters": [
      { "field": "event_properties.path", "op": "eq", "value": "/pricing" }
    ],
    "breakdownProperty": "event_context.flags.show_new_pricing",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Divide las vistas de la página de pricing entre quienes vieron la versión
nueva vs la vieja. Útil para detectar "¿el pricing nuevo hundió la
conversión?".`,

  wire_release_health: `# Receta: conectar release health

Objetivo: cada deploy crea una fila Release en Sheepit, acumula rollups
de crash-free / error / latency, y se auto-pausa si entra en estado
crítico.

## Paso 1 — mete appVersion en el SDK

  Web (Next.js, next.config.ts):
    env: { NEXT_PUBLIC_APP_VERSION: process.env.VERCEL_GIT_COMMIT_SHA }
  Luego:
    <SheepitProvider config={{
      apiKey: process.env.NEXT_PUBLIC_SHEEPIT_KEY!,
      appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
    }}>

  Servidor (Node):
    import pkg from './package.json' with { type: 'json' };
    new SheepitServer({ apiKey: process.env.SHEEPIT_SECRET_KEY!, appVersion: pkg.version });

  iOS (appVersion usa CFBundleShortVersionString por defecto):
    SheepitClient.create(config: .init(apiKey: "lp_pub_..."))

Sin appVersion cada evento web y de servidor tiene \`release_id = null\` —
release-health queda mudo.

## Paso 2 — crea el release desde CI (stack web)

En el job de deploy, después del build, corre:

\`sheepit releases create --version <commit-sha> --platform web --environment-id <env-id>\`

Usa el mismo valor que el build mete en \`appVersion\`, así el ingest
lo puede matchear. Nada crea releases automáticamente — un push a GitHub
se registra como commit, no como release. Android: el mismo comando con
\`--platform android\`, la versión de marketing y
\`--build-number <build>\` — sin él, todos los builds de esa versión
comparten un release. Apple: lo mismo, una vez por cada plataforma donde
corre el build — SheepitKit reporta el dispositivo, así que una app
universal registra \`--platform ios\` Y \`--platform ipados\` (Mac, Apple TV,
Apple Watch: \`macos\`, \`tvos\`, \`watchos\`). \`--environment <slug>\` sirve en lugar del id.

## Paso 3 — verifica

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$page_view",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "breakdownProperty": "event_context.app.version",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Deberías ver el tráfico dividido por los shas de commit recientes. La
leyenda muestra \`abc1234 · 2h ago\` (release_resolver enriquece con tiempo
relativo) una vez que el release existe.

## Paso 4 — arranca un rollout

En /app/releases para el release nuevo: elige Rolling out → setea el
porcentaje inicial (p. ej. 5%). El release auto-avanza según un schedule,
O se auto-pausa si crash-free baja > 2pp vs el release anterior con ≥50
sesiones en la ventana.

## Paso 5 — observa

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "breakdownProperty": "event_context.app.version",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Si el release nuevo tiene un conteo de \`$error\` mayor que el anterior,
\`$change_regression\` se va a disparar y el template de Errors & Health
del dashboard lo va a marcar. Haz rollback vía el panel de Decision del
release o \`POST /v1/admin/ops/releases/:id/decide\` (CLI: en cola).`,

  diagnose_a_regression: `# Receta: diagnosticar una regresión en prod

Objetivo: un usuario reporta que algo se rompió; descubre cuándo + por qué
+ qué hay que rollbackear.

## Paso 1 — obtén el timestamp + síntoma

Pregúntale al usuario cuándo lo encontró + qué estaba haciendo. "Como a
las 2pm" alcanza — las ventanas de cambio se miden en minutos, no en
segundos.

## Paso 2 — revisa los ChangeEvents de la hora previa

  curl -H "Authorization: Bearer $SHEEPIT_API_KEY" \\
       "https://api.sheepit.ai/v1/changes?to=2026-04-29T14:30:00Z&from=2026-04-29T13:00:00Z"

Devuelve cada mutación de flag / regla / rollout / experimento / release /
campaña en la ventana. El 80% de las veces el nombre de la regresión está
en la lista (un flag que se volteó, un rollout que avanzó, un release que
se desplegó). Cada fila trae \`actorSource\` (jwt / api_key / cli /
scheduler / webhook) así que sabes si fue un compañero o un proceso
automatizado.

## Paso 3 — consulta $error en la misma ventana

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "minute",
    "range": { "kind": "absolute", "fromIso": "2026-04-29T13:00:00Z", "toIso": "2026-04-29T15:00:00Z" },
    "breakdownProperty": "event_properties.message",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Si un solo mensaje domina, esa es probablemente la regresión. El stack +
URL vienen como propiedades adicionales.

## Paso 4 — desglosa por versión + cohort

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "minute",
    "range": { "kind": "absolute", "fromIso": "2026-04-29T13:00:00Z", "toIso": "2026-04-29T15:00:00Z" },
    "breakdownProperty": "event_context.app.version",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Si solo el release más reciente tiene errores, el deploy es la causa.
Pausa o rollbackea el rollout (Paso 6).

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "minute",
    "range": { "kind": "absolute", "fromIso": "2026-04-29T13:00:00Z", "toIso": "2026-04-29T15:00:00Z" },
    "breakdownProperty": "event_context.flags.<flag_sospechoso>",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Si los errores aparecen solo cuando el flag está prendido, el flag es la
causa. Mátalo con \`sheepit flags kill <key> --reason=<una línea>\`.

## Paso 5 — confirma que el fix aterrizó

Después del rollback / kill, espera ~15 min y vuelve a correr la query del
Paso 3 con la ventana corrida hacia adelante: \`fromIso\` = cuando aterrizó
el fix, \`toIso\` = ahora. (Si el fix aterrizó hace menos de una hora,
\`"range": { "kind": "relative", "last": "1h" }\` responde lo mismo.) La
tasa de error debería caer al baseline. Si no,
arreglaste lo equivocado — vuelve al Paso 2.

## Paso 6 — documenta el fix

\`feedback_submit\`:

\`\`\`json
{
  "type": "bug",
  "message": "<causa raíz + remediación>"
}
\`\`\`

para que el equipo tenga registro. Después en código, escribe un test de
regresión + lanza un commit follow-up siguiendo la regla de bug-fix
observability (telemetría del servidor + evento estructurado + test).`,
};
