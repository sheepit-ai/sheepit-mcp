/**
 * The kill-switch section of the `flag_patterns` help topic (CLI + MCP), English and Spanish.
 * Pure i18n data, split out of help-content-{en,es}.ts to keep those under their size baseline.
 * Same translation contract: tool names, flags and identifiers stay byte-identical.
 */

export const KILL_SWITCH_HELP_EN = `## Killing a flag in incident response

\`sheepit flags kill <key> --reason="<incident detail>"\` flips the
kill-switch. Evaluation skips rules + experiment + rollout and returns the
flag's \`default_value\`. Audit-logged with the reason.

\`sheepit flags restore <key> --environment-id <uuid>\` undoes an
environment's kill; \`--project-wide\` undoes the one that applies to
every environment. One of the two is required. \`sheepit flags get <key>\`
shows which (\`kill_scope\`).

From this conversation:

  \`flag_kill { id, environment, reason }\` — \`environment\` is required: a slug
  (e.g. \`prd\`), an environment id, or \`"all"\` for a project-wide kill. There
  is no default. Each call records a new kill.
  \`flag_revive { id, environment }\` — closes the kill of that one scope.
  \`"all"\` closes the project-wide kill only; per-environment kills stay open,
  and a project-wide kill keeps the flag killed in every environment. The
  result lists the kills still open. No open kill in that scope → 404:
  NOT_KILLED_IN_SCOPE names the scopes that are open; NOT_KILLED means none is.
  \`flag_get\` lists every open kill (environment, since, by, reason);
  \`flag_list\` with \`killed: true\` lists the flags with an open kill.

Both writes need a secret key with the admin role; other keys get 403.`;

export const KILL_SWITCH_HELP_ES = `## Matar un flag durante un incidente

\`sheepit flags kill <key> --reason="<detalle del incidente>"\` voltea el
kill-switch. La evaluación se salta reglas + experimento + rollout y
devuelve el \`default_value\` del flag. Queda en el audit log con la razón.

\`sheepit flags restore <key> --environment-id <uuid>\` deshace el kill
de un entorno; \`--project-wide\` deshace el que aplica a todos los
entornos. Uno de los dos es obligatorio. \`sheepit flags get <key>\`
muestra cuál (\`kill_scope\`).

Desde esta conversación:

  \`flag_kill { id, environment, reason }\` — \`environment\` es obligatorio: un
  slug (p. ej. \`prd\`), un id de entorno, o \`"all"\` para un kill de todo el
  proyecto. No hay valor por defecto. Cada llamada registra un kill nuevo.
  \`flag_revive { id, environment }\` — cierra el kill de ese único alcance.
  \`"all"\` cierra solo el kill de todo el proyecto; los kills por entorno siguen
  abiertos, y un kill de todo el proyecto mantiene el flag apagado en todos los
  entornos. El resultado lista los kills que siguen abiertos. Sin kill abierto
  en ese alcance → 404: NOT_KILLED_IN_SCOPE nombra los alcances abiertos;
  NOT_KILLED significa que no hay ninguno.
  \`flag_get\` lista cada kill abierto (entorno, desde, quién, razón);
  \`flag_list\` con \`killed: true\` lista los flags con un kill abierto.

Las dos escrituras necesitan una secret key con rol admin; otras keys reciben 403.`;
