import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { MARK_PATH } from "@/components/brand/Logo";

/**
 * The social preview card and the touch icon. Both are rendered once, at build time (they read
 * nothing per request), so the fonts are read from `node_modules` there and never at run time.
 */

const GEIST = path.join(process.cwd(), "node_modules/geist/dist/fonts");

async function font(file: string): Promise<ArrayBuffer> {
  const bytes = await readFile(path.join(GEIST, file));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function Mark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32">
      <defs>
        <linearGradient id="m" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8B7CFF" />
          <stop offset="1" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#m)" />
      <path d={MARK_PATH} fill="none" stroke="#fff" strokeWidth="2.75" strokeLinecap="round" />
    </svg>
  );
}

const SIGNALS = ["process", "file", "network", "registry", "identity"];

/** 1200 × 630: the mark, the name, the promise, and the signals the agent reads. */
export async function socialCard(): Promise<ImageResponse> {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "#09090D",
          backgroundImage:
            "radial-gradient(circle at 85% 0%, rgba(139,124,255,0.35), transparent 45%), radial-gradient(circle at 100% 100%, rgba(34,211,238,0.18), transparent 40%), linear-gradient(0deg, rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)",
          backgroundSize: "100% 100%, 100% 100%, 48px 48px, 48px 48px",
          color: "#EDEDF3",
          fontFamily: "Geist",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <Mark size={64} />
          <span style={{ fontSize: 44, fontWeight: 600, letterSpacing: "-0.03em" }}>synthaea</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <span style={{ fontSize: 68, fontWeight: 600, letterSpacing: "-0.04em", lineHeight: 1.05, maxWidth: 900 }}>
            Open endpoint detection that decides on the device.
          </span>
          <span style={{ fontSize: 28, color: "#A1A1B0", maxWidth: 860 }}>
            Windows and Linux sensors, on-device models, and one console for the whole fleet.
          </span>
        </div>
        <div style={{ display: "flex", gap: 12, fontFamily: "Geist Mono", fontSize: 20, color: "#A1A1B0" }}>
          {SIGNALS.map((signal) => (
            <span
              key={signal}
              style={{ display: "flex", padding: "8px 16px", border: "1px solid #2A2A36", borderRadius: 8, background: "rgba(17,17,23,0.8)" }}
            >
              {signal}
            </span>
          ))}
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      fonts: [
        { name: "Geist", data: await font("geist-sans/Geist-SemiBold.ttf"), weight: 600 },
        { name: "Geist Mono", data: await font("geist-mono/GeistMono-Regular.ttf"), weight: 400 },
      ],
    }
  );
}

/** 180 × 180: the mark alone, full bleed, for a home screen. */
export function touchIcon(): ImageResponse {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex" }}>
        <Mark size={180} />
      </div>
    ),
    { width: 180, height: 180 }
  );
}
