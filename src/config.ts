/**
 * Environment configuration. Fails closed:
 * starting in live mode without the required secrets throws instead
 * of silently running unauthenticated or without an AI backend.
 */

export interface AppConfig {
  geminiApiKey: string | null;
  openlineApiKey: string | null;
  openlineServerUrl: string;
  deviceAuthSecret: string | null;
  port: number;
  liveMode: boolean;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { requireLive?: boolean } = {},
): AppConfig {
  const requireLive = options.requireLive ?? false;

  const geminiApiKey = env.GEMINI_API_KEY?.trim() || null;
  const deviceAuthSecret = env.DEVICE_AUTH_SECRET?.trim() || null;

  if (requireLive) {
    if (!geminiApiKey) {
      throw new Error(
        "GEMINI_API_KEY is required in live mode. Set it in the server environment only — never on the phone or in git.",
      );
    }
    if (!deviceAuthSecret) {
      throw new Error(
        "DEVICE_AUTH_SECRET is required in live mode. The device channel must be authenticated.",
      );
    }
  }

  const rawPort = env.PORT?.trim();
  const port = rawPort ? Number.parseInt(rawPort, 10) : 8080;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  return {
    geminiApiKey,
    openlineApiKey: env.OPENLINE_API_KEY?.trim() || null,
    openlineServerUrl: env.OPENLINE_SERVER_URL?.trim() || "http://127.0.0.1:8081",
    deviceAuthSecret,
    port,
    liveMode: requireLive,
  };
}
