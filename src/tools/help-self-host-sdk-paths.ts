/**
 * The SDK path list for a load-balancer rule, the config-stream switch and the two-host hand-off,
 * spliced into the `self_host_install` topic after the SDK-listener section. The list mirrors
 * `deploy/byoc/README.md` "SDK paths for a load-balancer rule" row for row, which mirrors
 * `packages/shared/src/sdk-endpoints.ts`; scripts/__tests__/byoc-readme-sdk-proxy-paths.test.ts
 * pins all three. Kept out of the content files, which are at their size ratchet.
 */

export const SELF_HOST_SDK_PATHS = {
  en: `

**SDK paths for a load-balancer rule.** This is the same list as the bundle
README's section of that name. Every row but the stream also takes \`OPTIONS\`
(browser preflight). A rule that routes by path must carry every row, or that
route 404s at your edge; \`:deviceId\` is one segment (\`/v1/devices/*/identify\`
in an ALB pattern):

    POST       /v1/devices/register
    POST       /v1/devices/:deviceId/identify
    GET, HEAD  /v1/config
    GET        /v1/config/stream
    POST       /v1/ingest
    GET, HEAD  /v1/ingest/capabilities
    POST       /v1/crashes/report
    POST       /v1/performance/ingest
    POST       /v1/feedback/sdk

\`/v1/config\` does not match \`/v1/config/stream\`. A rule without the stream,
or \`SHEEPIT_SDK_CONFIG_STREAM\` left \`off\`, leaves native SDKs on 300 s
polling, so a kill switch can take five minutes. AWS limits condition values per ALB
rule (see the ELB quotas page): split the list over rules, or match the SDK hostname or
\`/v1/*\` (the listener refuses any other path itself). The ECS Terraform
module takes \`SHEEPIT_SDK_CONFIG_STREAM\` in \`api_environment\` and passes it
to its proxy and the API. Check the stream with a publishable key (curl exits 28
at the \`-m\` cut-off; that is expected):

  curl -sN -o /dev/null -m 3 -w '%{http_code} %{content_type}\\n' \\
    -H "Authorization: Bearer lp_pub_…" -H "X-Device-ID: smoke-test" \\
    https://<sdk host>/v1/config/stream    # -> 200 text/event-stream

**Two hosts, two audiences.** The SDK host serves the SDKs only. The dashboard
host serves people and every tool: \`sheepit login --device --no-input --host https://<dashboard host>\`,
the MCP server and \`sheepit codegen\` (\`SHEEPIT_API_URL=https://<dashboard host>/api\`),
and server SDKs. When an install moves (compose to ECS, for example), the
notice to app teams names both hosts and which tool uses which: a team handed
only the SDK host cannot sign in, connect MCP or generate flag types.`,
  es: `

**Rutas de SDK para una regla del balanceador.** Es la misma lista que la
sección de ese nombre en el README del bundle. Todas las filas menos el stream
aceptan también \`OPTIONS\` (preflight del browser). Una regla que enruta por
ruta tiene que llevar todas las filas, o esa ruta da 404 en tu borde;
\`:deviceId\` es un solo segmento (\`/v1/devices/*/identify\` en un patrón de ALB):

    POST       /v1/devices/register
    POST       /v1/devices/:deviceId/identify
    GET, HEAD  /v1/config
    GET        /v1/config/stream
    POST       /v1/ingest
    GET, HEAD  /v1/ingest/capabilities
    POST       /v1/crashes/report
    POST       /v1/performance/ingest
    POST       /v1/feedback/sdk

\`/v1/config\` no matchea \`/v1/config/stream\`. Una regla sin el stream, o
\`SHEEPIT_SDK_CONFIG_STREAM\` en \`off\`, deja a los SDK nativos haciendo poll
cada 300 s, así que un kill switch puede tardar cinco minutos. AWS limita los valores de
condición por regla de ALB (ver la página de cuotas de ELB): repartí la lista en varias reglas, o
matcheá el hostname de SDK o \`/v1/*\` (el listener rechaza cualquier otra ruta
por su cuenta). El módulo de Terraform para ECS toma
\`SHEEPIT_SDK_CONFIG_STREAM\` en \`api_environment\` y se lo pasa a su proxy y
a la API. Verificá el stream con una publishable key (curl sale con 28 al
cortar por \`-m\`; es lo esperado):

  curl -sN -o /dev/null -m 3 -w '%{http_code} %{content_type}\\n' \\
    -H "Authorization: Bearer lp_pub_…" -H "X-Device-ID: smoke-test" \\
    https://<sdk host>/v1/config/stream    # -> 200 text/event-stream

**Dos hosts, dos públicos.** El host de SDK sirve sólo a los SDK. El host del
dashboard sirve a las personas y a todas las herramientas:
\`sheepit login --device --no-input --host https://<dashboard host>\`, el servidor MCP y
\`sheepit codegen\` (\`SHEEPIT_API_URL=https://<dashboard host>/api\`), y los
SDK de servidor. Cuando una instalación se muda (de compose a ECS, por
ejemplo), el aviso a los equipos de apps nombra los dos hosts y qué
herramienta usa cada uno: un equipo que recibe sólo el host de SDK no puede
iniciar sesión, conectar MCP ni generar los tipos de flags.`,
} as const;
