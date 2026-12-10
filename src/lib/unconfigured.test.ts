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
  it("names only the browser login when nothing marks the environment as remote", async () => {
    const res = await call(() => []);
    expect(res.structuredContent).toMatchObject({
      recommended_login_command: LOGIN_COMMAND,
      environment_signals: [],
    });
    expect(JSON.stringify(res.content)).not.toContain("--device");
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
