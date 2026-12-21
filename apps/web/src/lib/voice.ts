"use client";

import { api, request } from "./api";
import { plainText } from "./format";

// ---------------------------------------------------------------- speaking replies

let currentAudio: HTMLAudioElement | null = null;

export function stopSpeaking() {
  if (typeof window === "undefined") return;
  window.speechSynthesis?.cancel();
  currentAudio?.pause();
  currentAudio = null;
}

function pickVoice(lang: string): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => v.lang === lang) ??
    voices.find((v) => v.lang.startsWith(lang.slice(0, 2)) && /india/i.test(v.name)) ??
    voices.find((v) => v.lang.startsWith("en"))
  );
}

/** Reads a reply aloud: the browser's own voices first, the server's speech model as a fallback. */
export async function speak(markdown: string): Promise<void> {
  const text = plainText(markdown);
  if (!text) return;
  stopSpeaking();
  if ("speechSynthesis" in window) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-IN";
    const voice = pickVoice("en-IN");
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
    return;
  }
  try {
    const res = await request("/api/voice/speak", { method: "POST", body: { text: text.slice(0, 600) } });
    currentAudio = new Audio(URL.createObjectURL(await res.blob()));
    await currentAudio.play();
  } catch {
    // speaking is best effort
  }
}

// ---------------------------------------------------------------- listening

interface RecognitionResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface BrowserRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: RecognitionResultEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type RecognitionCtor = new () => BrowserRecognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function canRecord(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

export function canRecognizeInBrowser(): boolean {
  return recognitionCtor() !== null;
}

/** Browser speech recognition (Chrome, Edge, Safari): resolves with what was heard. */
export function recognizeOnce(): { result: Promise<string>; stop(): void } {
  const Ctor = recognitionCtor();
  if (!Ctor)
    return { result: Promise.reject(new Error("Voice input is not supported in this browser.")), stop() {} };
  const recognition = new Ctor();
  recognition.lang = "en-IN";
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  const result = new Promise<string>((resolve, reject) => {
    let heard = "";
    recognition.onresult = (e) => {
      heard = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? "")
        .join(" ")
        .trim();
    };
    recognition.onerror = (e) =>
      reject(new Error(e.error === "not-allowed" ? "Microphone access was blocked." : "Didn't catch that."));
    recognition.onend = () => (heard ? resolve(heard) : reject(new Error("Didn't catch that.")));
  });
  recognition.start();
  return { result, stop: () => recognition.stop() };
}

const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

/** Records from the microphone until stop() (or 30 s), for server-side transcription. */
export async function startRecording(): Promise<{ stop(): Promise<Blob>; cancel(): void }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" }));
    };
  });
  recorder.start();
  const limit = setTimeout(() => recorder.state === "recording" && recorder.stop(), 30_000);
  return {
    async stop() {
      clearTimeout(limit);
      if (recorder.state === "recording") recorder.stop();
      return stopped;
    },
    cancel() {
      clearTimeout(limit);
      if (recorder.state === "recording") recorder.stop();
    },
  };
}

/** Sends a recording to Whisper on the server; Hindi script comes back romanized. */
export async function transcribe(audio: Blob): Promise<string> {
  const { text } = await api<{ text: string }>("/api/voice/transcribe", {
    method: "POST",
    body: audio,
    headers: { "Content-Type": audio.type || "audio/webm" },
  });
  return text;
}
