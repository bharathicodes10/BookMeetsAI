"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Vapi from "@vapi-ai/web";
import { useAuth } from "@clerk/nextjs";

import { ASSISTANT_ID, DEFAULT_VOICE, VOICE_SETTINGS } from "@/lib/constants";
import { getVoice } from "@/lib/utils";
import { IBook, Messages } from "@/types";
import {
  startVoiceSession,
  endVoiceSession,
  cancelVoiceSession,
} from "../lib/actions/sessions.action";

const VAPI_API_KEY = process.env.NEXT_PUBLIC_VAPI_API_KEY;

const TIMER_INTERVAL_MS = 1000;

export type CallStatus =
  | "idle"
  | "connecting"
  | "starting"
  | "listening"
  | "thinking"
  | "speaking";

export function useVapi(book: IBook) {
  const { userId } = useAuth();

  const [status, setStatus] = useState<CallStatus>("idle");
  const [messages, setMessages] = useState<Messages[]>([]);
  const [currentMessage, setCurrentMessage] = useState("");
  const [currentUserMessage, setCurrentUserMessage] = useState("");
  const [duration, setDuration] = useState(0);
  const [limitError, setLimitError] = useState<string | null>(null);

  const vapiRef = useRef<InstanceType<typeof Vapi> | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const limitSecondsRef = useRef<number | null>(null);
  const isStoppingRef = useRef(false);

  const voice = book.persona || DEFAULT_VOICE;

  // Safe to call more than once: a call can end through several events.
  const finishSession = () => {
    const sessionId = sessionIdRef.current;
    if (!sessionId) return;
    sessionIdRef.current = null;
    endVoiceSession(sessionId).catch((error) =>
      console.error("END SESSION ERROR:", error),
    );
  };

  //db save
  const saveMessageToDB = async (message: Messages) => {
  if (!userId || !book?._id) return;

  try {
    await fetch("/api/chat/save", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        userId,
        bookId: book._id,
        message,
      }),
    });
  } catch (error) {
    console.error("SAVE MESSAGE ERROR:", error);
  }
};

const fetchChatHistory = async () => {
  if (!userId || !book?._id) return;

  try {
    const res = await fetch(
      `/api/chat/get?userId=${userId}&bookId=${book._id}`
    );

    const data = await res.json();

    if (data.messages) {
      setMessages(data.messages);
    }
  } catch (error) {
    console.error("FETCH CHAT HISTORY ERROR:", error);
  }
};

  // ✅ INIT VAPI ONLY ONCE
  useEffect(() => {
    if (!vapiRef.current) {
      if (!VAPI_API_KEY) {
        throw new Error("VAPI key missing");
      }
      vapiRef.current = new Vapi(VAPI_API_KEY);
    }
  }, []);

  // ✅ LOAD OLD CHAT HISTORY
useEffect(() => {
  fetchChatHistory();
}, [userId, book?._id]);

  // ✅ EVENT LISTENERS
  useEffect(() => {
    const vapi = vapiRef.current;
    if (!vapi) return;

    // 🚨 prevent duplicate attachment
    let attached = false;
    if ((vapi as any)._hasListeners) return;
    (vapi as any)._hasListeners = true;

    const handlers = {
      "call-start": () => {
        setStatus("starting");

        startTimeRef.current = Date.now();

        timerRef.current = setInterval(() => {
          if (startTimeRef.current) {
            const elapsed = Math.floor(
              (Date.now() - startTimeRef.current) / 1000,
            );
            setDuration(elapsed);
          }
        }, TIMER_INTERVAL_MS);
      },

      "call-end": () => {
        setStatus("idle");

        // Vapi ends the call at the time limit, so explain why it stopped.
        const limitSeconds = limitSecondsRef.current;
        if (
          startTimeRef.current &&
          limitSeconds &&
          (Date.now() - startTimeRef.current) / 1000 >= limitSeconds - 2
        ) {
          setLimitError(
            `This conversation reached its ${limitSeconds / 60}-minute limit.`,
          );
        }
        finishSession();

        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }

        startTimeRef.current = null;
        setDuration(0);
      },

      "speech-start": () => {
        setStatus("speaking");
      },

      "speech-end": () => {
        setStatus("listening");
      },

      message: async (message: any) => {
  if (message.type !== "transcript") return;

  if (message.transcriptType === "final") {
    const newMessage = {
      role: message.role,
      content: message.transcript,
      timestamp: Date.now(),
    };

    setMessages((prev) => {
      const isDupe = prev.some(
        (m) =>
          m.role === message.role && m.content === message.transcript,
      );

      if (isDupe) return prev;

      return [...prev, newMessage];
    });

    await saveMessageToDB(newMessage);
  }
},
      // message: (message: any) => {
      //   if (message.type !== "transcript") return;

      //   if (message.transcriptType === "final") {
      //     setMessages((prev) => {
      //       const isDupe = prev.some(
      //         (m) =>
      //           m.role === message.role && m.content === message.transcript,
      //       );
      //       return isDupe
      //         ? prev
      //         : [
      //             ...prev,
      //             {
      //               role: message.role,
      //               content: message.transcript,
      //               timestamp: Date.now(),
      //             },
      //           ];
      //     });
      //   }
      // },

      error: (err: any) => {
        console.error(err);
        setStatus("idle");
        finishSession();
      },
    };

    Object.entries(handlers).forEach(([event, handler]) => {
      vapi.on(event as any, handler as any);
    });

    return () => {
      Object.entries(handlers).forEach(([event, handler]) => {
        vapi.off(event as any, handler as any);
      });

      (vapi as any)._hasListeners = false;
    };
  }, []);

  // Leaving the page doesn't end a call by itself, and it would keep using credits.
  useEffect(() => {
    return () => {
      if (!sessionIdRef.current) return;
      vapiRef.current?.stop();
      finishSession();
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // ✅ START
  const start = useCallback(async () => {
    if (!userId || !vapiRef.current) return;

    setStatus("connecting");
    setLimitError(null);

    let sessionId: string | undefined;
    // A call that never connected shouldn't use up one of the user's sessions.
    const undoSession = () => {
      sessionIdRef.current = null;
      if (sessionId) {
        cancelVoiceSession(sessionId).catch(console.error);
      }
    };

    try {
      const session = await startVoiceSession(String(book._id));
      if (!session.success || !session.sessionId) {
        setLimitError(session.error ?? "Couldn't start the conversation.");
        setStatus("idle");
        return;
      }

      sessionId = session.sessionId;
      sessionIdRef.current = sessionId;
      const limitSeconds = (session.maxDurationMinutes ?? 3) * 60;
      limitSecondsRef.current = limitSeconds;

      const call = await vapiRef.current.start(ASSISTANT_ID, {
        maxDurationSeconds: limitSeconds,
        firstMessage: `Hey, have you read ${book.title}?`,
        variableValues: {
          title: book.title,
          author: book.author,
          bookId: book._id,
        },
        voice: {
          provider: "11labs",
          voiceId: getVoice(voice).id,
          model: "eleven_turbo_v2_5",
          ...VOICE_SETTINGS,
        },
      });

      // Vapi returns null rather than throwing when a call fails to start.
      if (!call) {
        undoSession();
        setLimitError("Couldn't start the conversation. Please try again.");
        setStatus("idle");
      }
    } catch (err) {
      console.error(err);
      undoSession();
      setStatus("idle");
    }
  }, [book._id, book.title, book.author, userId, voice]);

  // ✅ STOP
  const stop = useCallback(() => {
    if (!vapiRef.current) return;

    console.log("🛑 STOP CLICKED");

    isStoppingRef.current = true;

    vapiRef.current.stop();
    finishSession();

    // 🔥 force UI reset immediately
    setStatus("idle");
    setCurrentMessage("");
    setCurrentUserMessage("");

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    startTimeRef.current = null;
  }, []);
  const isActive =
    status === "starting" ||
    status === "listening" ||
    status === "thinking" ||
    status === "speaking";
  return {
    status,
    messages,
    isActive,
    currentMessage,
    currentUserMessage,
    duration,
    start,
    stop,
    limitError,
  };
}

export default useVapi;
