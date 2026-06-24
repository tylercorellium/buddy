// Minimal ambient declaration for `@corellium/corellium-api` (ships no types).
// Covers only the surface the shell-exec / agent tooling uses. The library is
// CommonJS (`module.exports = { Corellium, ... }`); with esModuleInterop the
// named import resolves cleanly.
declare module '@corellium/corellium-api' {
  /** A live connection to the on-device agent. */
  export interface Agent {
    /** Wait until the device/agent is ready (on iOS, until SpringBoard launches). */
    ready(): Promise<void>;
    /** Run a shell command on the device and resolve with its result. */
    shellExec(cmd: string): Promise<unknown>;
    /** Close the agent connection. */
    disconnect(): void;
  }

  export interface Instance {
    /** Default agent connection for this instance. */
    agent(): Promise<Agent>;
    /** A fresh agent connection (for blocking/long-lived operations). */
    newAgent(): Promise<Agent>;
  }

  export interface CorelliumToken {
    token: string;
    expiration: Date | string | number;
  }

  export interface CorelliumOptions {
    endpoint: string;
    apiToken?: string;
    username?: string;
    password?: string;
    totpToken?: string;
    /** Pre-existing token; when its expiration is >15m out, used verbatim (no login). */
    token?: CorelliumToken;
  }

  export class Corellium {
    constructor(options: CorelliumOptions);
    login(): Promise<void>;
    getInstance(id: string | { id: string; throwIfNotOn?: boolean }): Promise<Instance>;
  }
}
