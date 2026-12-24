import { useEffect, useState } from "react";

import { APP_NAME } from "../config";
import type { BuildStatus } from "../state/useProject";

interface Props {
  projectName: string | null;
  status: BuildStatus;
  lastBuiltAt: Date | null;
  bodyCount: number;
  errorCount: number;
  checking: boolean;
  onParts: () => void;
  onCheck: () => void;
  onExport: () => void;
  onOpen: () => void;
}

function ago(d: Date, now: number) {
  const s = Math.max(0, Math.round((now - d.getTime()) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/** Two meshing gears, as in the app icon (src-tauri/icons/icon.svg). */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fillRule="evenodd" aria-hidden="true">
      <path fill="var(--accent)" d="M13.64 12.10L15.29 13.82L14.17 15.15L12.19 13.82L10.60 14.74L10.76 17.12L9.05 17.42L8.38 15.13L6.57 14.81L5.17 16.74L3.66 15.87L4.62 13.69L3.44 12.28L1.13 12.85L0.54 11.21L2.67 10.17L2.67 8.33L0.54 7.28L1.13 5.64L3.44 6.21L4.62 4.80L3.66 2.63L5.17 1.76L6.57 3.68L8.38 3.36L9.05 1.07L10.76 1.38L10.60 3.75L12.19 4.67L14.17 3.34L15.29 4.68L13.64 6.39L14.27 8.12L16.63 8.38L16.63 10.12L14.27 10.37ZM11.39 9.25a2.90 2.90 0 1 0 -5.80 0a2.90 2.90 0 1 0 5.80 0Z" />
      <path fill="var(--logo-2)" d="M15.84 14.34L15.08 12.10L16.83 11.46L17.69 13.67L19.31 13.96L20.88 12.18L22.30 13.37L20.81 15.22L21.38 16.77L23.70 17.23L23.38 19.06L21.04 18.70L19.98 19.96L20.74 22.21L19.00 22.84L18.13 20.63L16.51 20.35L14.95 22.13L13.53 20.94L15.01 19.09L14.44 17.54L12.12 17.07L12.44 15.25L14.79 15.60ZM19.66 17.15a1.75 1.75 0 1 0 -3.50 0a1.75 1.75 0 1 0 3.50 0Z" />
    </svg>
  );
}

export function TopBar({ projectName, status, lastBuiltAt, bodyCount, errorCount, checking, onParts, onCheck, onExport, onOpen }: Props) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  let pill: { cls: string; text: string } | null = null;
  if (status === "building") pill = { cls: "pill building", text: "Building…" };
  else if (status === "error") pill = { cls: "pill error", text: "Build failed · see Build log" };
  else if (status === "built" && lastBuiltAt) {
    const extra = errorCount ? ` · ${errorCount} problem${errorCount === 1 ? "" : "s"}` : ` · ${bodyCount} bodies`;
    pill = { cls: errorCount ? "pill warn" : "pill ok", text: `Built ${ago(lastBuiltAt, now)}${extra}` };
  }

  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <span className="app-name">{APP_NAME}</span>
        {projectName && (
          <>
            <span className="muted">/</span>
            <button className="project-name mono" onClick={onOpen} title="Open another project folder">
              {projectName}
            </button>
          </>
        )}
      </div>
      <div className="grow" />
      {pill && (
        <div className={pill.cls} role="status">
          <span className="dot" />
          {pill.text}
        </div>
      )}
      <button className="btn" onClick={onParts} title="Sizes of boards, motors, batteries, inserts and other bought parts">
        Parts
      </button>
      <button className="btn" onClick={onCheck} disabled={!projectName || checking} title="Full check: walls, small features, renders (Ctrl+Shift+C)">
        {checking ? "Checking…" : "Check"}
      </button>
      <button className="btn primary" onClick={onExport} disabled={!projectName || !bodyCount} title="Export STEP, STL or 3MF (Ctrl+Shift+E)">
        Export…
      </button>
    </header>
  );
}
