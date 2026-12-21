"use client";

import { LoaderCircle, Mic, Square } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/lib/format";
import { canRecognizeInBrowser, canRecord, recognizeOnce, startRecording, transcribe } from "@/lib/voice";

type Phase = "idle" | "listening" | "transcribing";

/**
 * Push to talk. With server speech it records and sends the audio to Whisper (good with Hinglish);
 * otherwise, or if that fails, it uses the browser's own speech recognition.
 */
export function VoiceButton({
  serverTranscription,
  disabled,
  onText,
}: {
  serverTranscription: boolean;
  disabled?: boolean;
  onText(text: string): void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const stopRef = useRef<(() => void) | null>(null);
  const supported = (serverTranscription && canRecord()) || canRecognizeInBrowser();

  async function viaBrowser() {
    const session = recognizeOnce();
    stopRef.current = session.stop;
    setPhase("listening");
    try {
      onText(await session.result);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setPhase("idle");
      stopRef.current = null;
    }
  }

  async function start() {
    if (!serverTranscription || !canRecord()) return viaBrowser();
    let recording: Awaited<ReturnType<typeof startRecording>>;
    try {
      recording = await startRecording();
    } catch {
      toast.error("Microphone access was blocked.");
      return;
    }
    setPhase("listening");
    stopRef.current = async () => {
      stopRef.current = null;
      setPhase("transcribing");
      try {
        const audio = await recording.stop();
        const text = await transcribe(audio);
        if (text.trim()) onText(text);
        else toast.message("Didn't catch that. Try again?");
        setPhase("idle");
      } catch {
        setPhase("idle");
        if (canRecognizeInBrowser()) {
          toast.message("Server voice is busy; using your browser's speech recognition.");
          void viaBrowser();
        } else {
          toast.error("Couldn't transcribe that. Try again or type.");
        }
      }
    };
  }

  const label =
    phase === "listening" ? "Stop and send" : phase === "transcribing" ? "Transcribing" : "Speak your order";
  return (
    <button
      type="button"
      className={cx(
        "icon-btn",
        phase === "listening" &&
          "bg-red-50 text-red-600 ring-2 ring-red-200 hover:bg-red-100 hover:text-red-700",
      )}
      title={supported ? label : "Voice input isn't supported in this browser"}
      aria-label={label}
      aria-pressed={phase === "listening"}
      disabled={!supported || disabled || phase === "transcribing"}
      onClick={() => (phase === "listening" ? stopRef.current?.() : void start())}
    >
      {phase === "transcribing" ? (
        <LoaderCircle className="size-5 animate-spin" />
      ) : phase === "listening" ? (
        <Square className="size-4 fill-current" />
      ) : (
        <Mic className="size-5" />
      )}
    </button>
  );
}
