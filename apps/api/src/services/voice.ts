import type Groq from "groq-sdk";
import { toFile } from "groq-sdk";

export interface SpeechProvider {
  transcribe(audio: Buffer, opts: { mimeType: string; language?: string }): Promise<{ text: string }>;
  speak(text: string): Promise<{ audio: Buffer; contentType: string }>;
}

/** Bias Whisper toward romanized Hinglish and the dish names on the menu. */
const TRANSCRIBE_PROMPT =
  "Food order in English or Hinglish (Hindi in Latin script). Haan, nahi, kar do, chahiye, theek hai. " +
  "Masala Dosa, Idli Sambar, Paneer Butter Masala, Hyderabadi Chicken Biryani, Veg Dum Biryani, Pav Bhaji, " +
  "Vada Pav, Pani Puri, Chole Bhature, Gulab Jamun, Rasmalai, Schezwan Fried Rice, Veg Manchurian, jain, eggetarian.";

const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
};

export function groqSpeech(groq: Groq, models: { stt: string; tts: string; voice: string }): SpeechProvider {
  return {
    async transcribe(audio, opts) {
      const base = opts.mimeType.split(";")[0]!.trim().toLowerCase();
      const file = await toFile(audio, `speech.${EXTENSIONS[base] ?? "webm"}`, {
        type: base || "audio/webm",
      });
      const result = await groq.audio.transcriptions.create({
        file,
        model: models.stt,
        prompt: TRANSCRIBE_PROMPT,
        response_format: "json",
        temperature: 0,
        ...(opts.language ? { language: opts.language } : {}),
      });
      return { text: (result.text ?? "").trim() };
    },
    async speak(text) {
      const res = await groq.audio.speech.create({
        model: models.tts,
        voice: models.voice,
        input: text.slice(0, 200),
        response_format: "wav",
      });
      return { audio: Buffer.from(await res.arrayBuffer()), contentType: "audio/wav" };
    },
  };
}
