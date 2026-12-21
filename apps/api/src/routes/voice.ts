import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../context";
import { romanizeHindi } from "../domain/translit";
import { AppError, badRequest } from "../lib/errors";
import { perMinuteLimit, rawBody, requireAuth } from "../lib/http";

/** Below Vercel's 4.5 MB request cap; a minute of Opus audio is well under 1 MB. */
const MAX_AUDIO_BYTES = 4_000_000;
const AUDIO_TYPES = /^(audio\/|video\/webm|application\/octet-stream)/i;

const SpeakInput = z.object({ text: z.string().trim().min(1).max(600) });

/**
 * Voice in and out. Speech-to-text uses Whisper on Groq, biased toward Hinglish and dish names;
 * the web app falls back to the browser's own speech recognition and voices when this is unavailable.
 */
export function voiceRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = requireAuth(ctx);
  const limit = perMinuteLimit(30, "Too many voice requests this minute.");

  const speech = () => {
    if (!ctx.speech) {
      throw new AppError(
        "VOICE_UNAVAILABLE",
        "Server speech is not configured; use the browser's voice instead.",
        503,
      );
    }
    return ctx.speech;
  };

  /** Body: the raw recording (e.g. audio/webm from MediaRecorder). Returns { text }. */
  router.post("/voice/transcribe", auth, limit, rawBody(MAX_AUDIO_BYTES), async (req, res) => {
    const provider = speech();
    const mimeType = req.get("content-type") ?? "audio/webm";
    if (!AUDIO_TYPES.test(mimeType)) throw badRequest("UNSUPPORTED_AUDIO", "Send the recording as audio/*.");
    const audio = req.body as Buffer;
    if (!Buffer.isBuffer(audio) || audio.length < 512)
      throw badRequest("AUDIO_EMPTY", "No audio was received.");
    try {
      const { text } = await provider.transcribe(audio, { mimeType });
      res.json({ text: romanizeHindi(text) });
    } catch (error) {
      ctx.log.warn({ err: error }, "transcription failed");
      throw new AppError(
        "TRANSCRIPTION_FAILED",
        "Could not understand the recording. Try again or type.",
        502,
      );
    }
  });

  /** Body: { text }. Returns audio (WAV). Clients fall back to browser voices on any error. */
  router.post("/voice/speak", auth, limit, async (req, res) => {
    const provider = speech();
    const { text } = SpeakInput.parse(req.body ?? {});
    try {
      const { audio, contentType } = await provider.speak(text);
      res.set("Content-Type", contentType).send(audio);
    } catch (error) {
      ctx.log.warn({ err: error }, "speech synthesis failed");
      throw new AppError("TTS_UNAVAILABLE", "Spoken replies are unavailable right now.", 503);
    }
  });

  return router;
}
