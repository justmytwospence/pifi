import { afterEach } from "vitest";

// The terminal extension refuses a second active copy per process (a global shim plus `-e`);
// tests load it many times without a Pi session shutdown in between.
// The bridges also take their launch variables out of process.env once per process
// (launch-env.ts); put them back between tests, as a new Pi process would see them.
afterEach(() => {
  const g = globalThis as Record<symbol, unknown>;
  delete g[Symbol.for("pifi.terminal.loaded")];
  const taken = g[Symbol.for("pifi.launchEnv")] as Record<string, string> | undefined;
  if (taken) for (const [name, value] of Object.entries(taken)) process.env[name] ??= value;
  delete g[Symbol.for("pifi.launchEnv")];
});
