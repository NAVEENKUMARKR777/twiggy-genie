import { getApp } from "./bootstrap";

/** Long-running entry for local development and container hosts. */
const { app, runtime } = await getApp();
const { env, log } = runtime.ctx;

const server = app.listen(env.PORT, () => {
  log.info(
    { db: runtime.handle.kind, llm: Boolean(runtime.ctx.llm) },
    `Twiggy API on http://localhost:${env.PORT} (MCP at /mcp)`,
  );
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, "shutting down");
  server.closeAllConnections?.();
  server.close();
  await runtime.handle.close().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
