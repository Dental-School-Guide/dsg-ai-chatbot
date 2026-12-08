"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getCrmContext } from "./browser";

/**
 * Free voice typing using the browser's built-in speech recognition
 * (Chrome, Edge, Safari). No AI service, no cost.
 * Only offered in chats opened from the mentorship dashboard for now.
 */

type RecognitionResultList = ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
type RecognitionResultEvent = { resultIndex: number; results: RecognitionResultList };
type RecognitionErrorEvent = { error?: string };

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: RecognitionResultEvent) => void) | null;
  onerror: ((e: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
};

function getRecognitionClass(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

const noopSubscribe = () => () => {};

/** True only in the browser, in a dashboard chat, when the browser supports voice typing. */
export function useVoiceTypingAvailable() {
  return useSyncExternalStore(
    noopSubscribe,
    () => !!getRecognitionClass() && !!getCrmContext(),
    () => false,
  );
}

/**
 * Start/stop voice typing. `onText` gets the full text to show in the box
 * (what was already typed + what is being said).
 */
export function useVoiceTyping(onText: (text: string) => void, onError: (message: string) => void) {
  const [listening, setListening] = useState(false);
  const recRef = useRef<Recognition | null>(null);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  const start = useCallback(
    (existingText: string) => {
      const Rec = getRecognitionClass();
      if (!Rec || recRef.current) return;
      const rec = new Rec();
      rec.lang = navigator.language || "en-US";
      rec.continuous = true;
      rec.interimResults = true;

      const before = existingText.trim();
      let finalText = "";

      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const chunk = e.results[i][0]?.transcript || "";
          if (e.results[i].isFinal) finalText += " " + chunk;
          else interim += " " + chunk;
        }
        const spoken = (finalText + interim).replace(/\s+/g, " ").trim();
        onText([before, spoken].filter(Boolean).join(" "));
      };
      rec.onerror = (e) => {
        if (e?.error === "not-allowed" || e?.error === "service-not-allowed") {
          onError("Microphone access is blocked. Allow the microphone for this site in your browser, then try again.");
        } else if (e?.error === "no-speech") {
          onError("Didn't catch that. Tap the mic and try speaking again.");
        } else if (e?.error && e.error !== "aborted") {
          onError("Voice typing stopped. Please try again.");
        }
      };
      rec.onend = () => {
        recRef.current = null;
        setListening(false);
      };

      recRef.current = rec;
      try {
        rec.start();
        setListening(true);
      } catch {
        recRef.current = null;
        onError("Voice typing couldn't start. Please try again.");
      }
    },
    [onText, onError],
  );

  // Stop listening if the chat box goes away
  useEffect(() => () => recRef.current?.abort(), []);

  return { listening, start, stop };
}
