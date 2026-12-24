import { useEffect, useMemo, useRef, useState } from "react";

import { useBackend } from "../backend/context";
import type { LibraryPart } from "../backend/types";
import { formatBox, formatLength, type DisplayUnits } from "../viewer/units";
import { Dialog } from "./Dialog";
import { filterParts, offsetText, partCode, valueName } from "./parts";

interface Props {
  units: DisplayUnits;
  /** Why a part can't be sent to an agent right now, or null if it can. */
  cannotSend: string | null;
  onSend: (part: LibraryPart) => void;
  onClose: () => void;
}

/** View → Parts Library…: the sizes `cadkit parts` knows, to look up and to hand to an agent. */
export function PartsDialog({ units, cannotSend, onSend, onClose }: Props) {
  const backend = useBackend();
  const [parts, setParts] = useState<LibraryPart[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => search.current?.focus(), []);
  useEffect(() => {
    let gone = false;
    backend.listParts().then(
      (p) => !gone && setParts(p),
      (e) => !gone && setError(String(e)),
    );
    return () => {
      gone = true;
    };
  }, [backend]);

  const shown = useMemo(() => filterParts(parts ?? [], query), [parts, query]);
  const part = shown.find((p) => p.id === chosen) ?? shown[0];
  const categories = [...new Set(shown.map((p) => p.category))];

  return (
    <Dialog title="Parts library" className="parts-dialog" onClose={onClose}>
      <div className="parts-body">
        <div className="parts-list">
          <input
            ref={search}
            className="text-input"
            type="search"
            placeholder="Search parts"
            aria-label="Search parts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <nav aria-label="Parts">
            {categories.map((c) => (
              <div key={c}>
                <h3>{c}</h3>
                {shown
                  .filter((p) => p.category === c)
                  .map((p) => (
                    <button key={p.id} className={p === part ? "active" : ""} aria-current={p === part} onClick={() => setChosen(p.id)}>
                      {p.name}
                    </button>
                  ))}
              </div>
            ))}
            {parts && !shown.length && <p className="muted small">No part matches. Your agent can add one to this project from the maker's drawing.</p>}
            {!parts && !error && <p className="muted small">Loading…</p>}
          </nav>
        </div>
        <div className="parts-detail">
          {error && <p className="error-text">{error}</p>}
          {part && <PartDetail key={part.id} part={part} units={units} cannotSend={cannotSend} onSend={() => onSend(part)} />}
        </div>
      </div>
    </Dialog>
  );
}

function PartDetail({ part, units, cannotSend, onSend }: { part: LibraryPart; units: DisplayUnits; cannotSend: string | null; onSend: () => void }) {
  const [copied, setCopied] = useState(false);
  const len = (mm: number) => formatLength(mm, units);
  const code = partCode(part.id);
  const rows: [string, string][] = [
    ["Size", part.diameter ? `Ø ${len(part.diameter)} × ${len(part.size[2])}` : formatBox(part.size, units)],
    ...(part.bore ? [["Bore", `Ø ${len(part.bore)}`] as [string, string]] : []),
    ...(part.holes?.length
      ? [["Holes", `${part.holes.length}${part.hole_diameter ? ` × Ø ${len(part.hole_diameter)}` : ""}`] as [string, string]]
      : []),
    ...(part.screw ? [["Screw", part.screw + (part.screw_hole ? `, needs a ${len(part.screw_hole)} hole to pass through` : "")] as [string, string]] : []),
    ...Object.entries(part.values ?? {}).map(([k, v]) => [valueName(k), len(v)] as [string, string]),
  ];
  return (
    <>
      <h2>{part.name}</h2>
      <PartDrawing part={part} />
      <dl className="parts-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {part.ports && (
        <>
          <h3>Connectors, seen from above</h3>
          <ol className="parts-ports">
            {part.ports.map((p) => (
              <li key={p.name}>
                {p.name} <span className="muted">· {offsetText(p, units)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {part.notes && <p className="small">{part.notes}</p>}
      <p className="muted small parts-source">Source: {part.source}</p>
      <div className="parts-actions">
        <button className="btn primary" disabled={!!cannotSend} title={cannotSend ?? "Puts it in your agent's prompt, without sending"} onClick={onSend}>
          Add to prompt
        </button>
        <button
          className="btn"
          title="For your own model.py"
          onClick={() =>
            void navigator.clipboard.writeText(code).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? "Copied" : "Copy code"}
        </button>
        <code>{code}</code>
      </div>
      {cannotSend && <p className="muted small">{cannotSend}</p>}
    </>
  );
}

/** The part from above, to scale: outline, holes, and connectors numbered as in the list. */
function PartDrawing({ part }: { part: LibraryPart }) {
  const [w, h] = part.size;
  const unit = Math.max(w, h) / 100; // line widths and text that look the same for every part
  const pad = 9 * unit;
  const v = part.values ?? {};
  return (
    <svg className="parts-drawing" viewBox={`${-w / 2 - pad} ${-h / 2 - pad} ${w + 2 * pad} ${h + 2 * pad}`} strokeWidth={0.7 * unit} role="img" aria-label={`${part.name} from above`}>
      {part.diameter ? <circle r={part.diameter / 2} /> : <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={part.corner_radius ?? 0} />}
      {part.bore && <circle className="hole" r={part.bore / 2} />}
      {part.kind === "motor" && (
        <>
          <circle r={v.pilot_diameter / 2} />
          <circle r={v.shaft_diameter / 2} />
        </>
      )}
      {part.holes?.map(([x, y]) => <circle key={`${x},${y}`} className="hole" cx={x} cy={-y} r={(part.hole_diameter ?? 2) / 2} />)}
      {part.ports?.map((p, i) => {
        const flat = p.side === "top" || p.side === "bottom";
        const x = flat ? p.at : p.side === "right" ? w / 2 : -w / 2;
        const y = flat ? (p.side === "top" ? -h / 2 : h / 2) : -p.at;
        const out = p.side === "right" || p.side === "bottom" ? 1 : -1;
        return (
          <g key={p.name} className="port">
            <circle cx={x} cy={y} r={1.6 * unit} />
            <text x={x + (flat ? 0 : out * 5.5 * unit)} y={y + (flat ? out * 5.5 * unit : 0)} fontSize={6 * unit}>
              {i + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
