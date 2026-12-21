import type { IncomingMessage, ServerResponse } from "node:http";
import { getApp } from "./bootstrap";

/** Serverless entry (Vercel): every request goes through the shared Express app. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const { app } = await getApp();
    app(req as never, res as never);
  } catch (error) {
    console.error("startup failed", error);
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Retry-After", "5");
    res.end(
      JSON.stringify({
        error: { code: "STARTING", message: "The service is starting. Retry in a few seconds." },
      }),
    );
  }
}
