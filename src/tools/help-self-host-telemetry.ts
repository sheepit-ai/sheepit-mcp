/**
 * The pre-login silence rule every `self_host_*` help topic ends with (LIA row 10). Wording follows
 * `deploy/byoc/README.md`; the triggers are the ones `preloginActive()` (lib/prelogin-telemetry.ts)
 * and `server.ts` (`!creds`) check, pinned by help-self-host.test.ts. Kept out of the content files,
 * which are at their size ratchet.
 */

const SELF_HOST_TELEMETRY = {
  en: `

## Telemetry to Sheepit: none from a CLI or MCP server pointed at your install

Pre-login telemetry (\`$prelogin_step\`, \`$agent_handoff\`, \`$agent_init_step\`) is
silent on a self-hosted install: nothing goes to sheepit.ai when \`SHEEPIT_API_URL\` is
set or the working directory's \`sheepit.config.json\` names an \`apiUrl\` (an unreadable
config counts), and this MCP server also sends nothing once it has a key or saved
profile. A saved profile does not aim \`sheepit login\`: without \`--host\` (or the
variable or config above) it targets Sheepit Cloud, so log in with
\`sheepit login --host <your install> --device --no-input\`. Usage events go to your install. An MCP server
with no key or profile yet cannot know your install, and an IDE often starts it outside
the project: set \`SHEEPIT_API_URL\` or \`SHEEPIT_TELEMETRY=0\` in the MCP host's
environment.
`,
  es: `

## Telemetría a Sheepit: ninguna desde un CLI o servidor MCP apuntado a tu instalación

La telemetría previa al login (\`$prelogin_step\`, \`$agent_handoff\`, \`$agent_init_step\`)
es silenciosa en una instalación self-hosted: no va nada a sheepit.ai cuando
\`SHEEPIT_API_URL\` está definida o el \`sheepit.config.json\` del directorio de trabajo
tiene un \`apiUrl\` (un config ilegible cuenta), y este servidor MCP tampoco envía nada
cuando ya tiene una key o un perfil guardado. Un perfil guardado no apunta
\`sheepit login\`: sin \`--host\` (o la variable o el config de arriba) va a Sheepit Cloud,
así que logueate con \`sheepit login --host <tu instalación> --device --no-input\`. Los eventos de uso van a tu
instalación. Un servidor MCP sin key ni perfil todavía no puede conocer tu instalación, y
un IDE suele arrancarlo fuera del proyecto: definí \`SHEEPIT_API_URL\` o
\`SHEEPIT_TELEMETRY=0\` en el entorno del host MCP.
`,
} as const;

/** A `self_host_*` topic's body with the silence rule appended; any other topic unchanged. */
export function withSelfHostTelemetry(topic: string, language: "en" | "es", body: string): string {
  return topic.startsWith("self_host_")
    ? `${body.trimEnd()}${SELF_HOST_TELEMETRY[language]}`
    : body;
}
