import { describe, expect, it } from "vitest";
import { MissingCredentialsError } from "./credentials.js";
import { buildConnectTool, DEVICE_LOGIN_COMMAND, LOGIN_COMMAND } from "./unconfigured.js";

const noCreds = async () => {
  throw new MissingCredentialsError("none");
};
const call = async (signals: () => never[] | string[]) => {
  const tool = buildConnectTool(noCreds as never, () => {}, signals as never);
  return tool.handler({}, {} as never);
};

describe("sheepit_connect login recommendation", () => {
  // #2432 review F2: an agent runs what it is handed, and an older CLI opens a page on the desktop
  // of whatever runs a bare login, so the device form is printed and recommended everywhere.
  it("prints and recommends the device login when nothing marks the environment as remote", async () => {
    const res = await call(() => []);
    expect(res.structuredContent).toMatchObject({
      recommended_login_command: DEVICE_LOGIN_COMMAND,
      login_command: LOGIN_COMMAND,
      environment_signals: [],
    });
    const text = (res.content as Array<{ text: string }>).map((c) => c.text).join("\n");
    expect(text).toContain(`Log in: ${DEVICE_LOGIN_COMMAND}`);
    expect(text).not.toContain(LOGIN_COMMAND);
  });

  it.each(["ci", "ssh", "container", "no_display", "sandbox"])(
    "%s recommends the device login",
    async (signal) => {
      const res = await call(() => [signal]);
      expect(res.structuredContent).toMatchObject({
        recommended_login_command: DEVICE_LOGIN_COMMAND,
        login_command: LOGIN_COMMAND,
        environment_signals: [signal],
      });
    },
  );
});
