"use client";
import { useRef, useState } from "react";

/** 🎬 A chat message's video: as the timeline's (src/app/page.tsx), press anywhere to start,
 *  then the browser's own controls. Smaller, as the chat column is narrow. */
export function ChatVideo({ url }: { url: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [played, setPlayed] = useState(false);
  const [gone, setGone] = useState(false);
  if (gone) {
    // e.g. an iPhone's HEVC in a browser without it: the file itself can still be opened.
    return (
      <div style={{ fontSize: 13 }}>
        🎬 ここでは再生できません（<a href={url} target="_blank" rel="noreferrer">動画を開く</a>）
      </div>
    );
  }
  return (
    <div style={{ position: "relative", width: 280, maxWidth: "100%" }} data-cx="chat-video">
      <video
        ref={ref}
        src={url}
        playsInline
        preload="metadata"
        controls={played}
        onPlay={() => setPlayed(true)}
        onError={() => setGone(true)}
        style={{ display: "block", width: "100%", minHeight: 120, maxHeight: 320, borderRadius: 10, background: "#000" }}
      />
      {!played && (
        <button
          type="button"
          aria-label="動画を再生"
          onClick={() => {
            setPlayed(true);
            ref.current?.play().catch(() => {});
          }}
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            border: 0,
            padding: 0,
            cursor: "pointer",
            background: "rgba(0,0,0,0.22)",
            borderRadius: 10,
          }}
        >
          <span
            aria-hidden
            style={{ width: 46, height: 46, borderRadius: "50%", background: "rgba(0,0,0,0.7)", color: "#fff", fontSize: 18, display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            ▶
          </span>
        </button>
      )}
    </div>
  );
}
