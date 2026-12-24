import { useEffect, useRef, useState } from "react";

import { settings } from "../settings";
import type { Measurement } from "./measure";
import { OVERHANG_DEG } from "./overhang";
import { CUT_SIDES, type CutSide } from "./section";
import { pickedText, type Pick, type Topo } from "./topo";
import { formatArea, measurementText, type DisplayUnits } from "./units";
import { Viewer, type ControlsMode, type Projection, type ViewName, type ViewerBody, type ViewerTheme } from "./Viewer";

interface Props {
  bodies: ViewerBody[];
  hidden: Set<string>;
  bboxText: string | null;
  theme: "light" | "dark";
  controlsMode: ControlsMode;
  units: DisplayUnits;
  overlay?: React.ReactNode;
  /** Point-and-fix: the selection changed. `capture` renders the view (with highlights, labels in mm) as a PNG data URL. `shown`: what that view does to the model. */
  onSelection?: (picks: Pick[], measurement: Measurement | null, capture: () => string, shown: ViewChanges) => void;
  /** Measure mode went on or off. While it is on, the selection is set aside. */
  onMeasuring?: (on: boolean) => void;
  /** Bumped by the parent to clear the selection. */
  clearSignal?: number;
  /** Problem markers. */
  markers?: { location: [number, number, number]; body?: string; severity: "error" | "warning"; active: boolean }[];
  /** How many there are, including hidden ones. */
  markerCount?: number;
  /** Hide the markers, or show them all again if none are showing. */
  onToggleMarkers?: () => void;
  /** Glide to this location whenever `n` changes (clicking a problem). */
  focus?: { location: [number, number, number]; body?: string; n: number } | null;
}

/** Ways the view can differ from the model as built. */
export interface ViewChanges {
  exploded: boolean;
  cut: boolean;
  overhangs: boolean;
}

function readTheme(): ViewerTheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: v("--viewer-bg"),
    grid: v("--viewer-grid"),
    gridCenter: v("--viewer-grid-center"),
    edge: v("--viewer-edge"),
    accent: v("--accent"),
    text: v("--fg"),
    panel: v("--panel"),
  };
}

const VIEWS: [ViewName, string, string][] = [
  ["iso", "Iso", "0"],
  ["top", "Top", "7"],
  ["front", "Front", "1"],
  ["right", "Right", "3"],
];

export function ViewerPane({ bodies, hidden, bboxText, theme, controlsMode, units, overlay, onSelection, onMeasuring, clearSignal, markers, markerCount = 0, onToggleMarkers, focus }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [projection, setProjection] = useState<Projection>(settings.get("projection"));
  const [hint, setHint] = useState(!settings.get("hintDismissed"));
  /** What measure mode has picked, as text. Null when it is off. */
  const [measure, setMeasure] = useState<{ what: string; count: number; measurement: Measurement | null } | null>(null);
  const measuring = measure !== null;
  /** Exploded view, 0 (as built) to 1. */
  const [exploded, setExploded] = useState(0);
  /** Section view: how much is cut away (0 = off), and from which side. */
  const [cut, setCut] = useState(0);
  const [cutSide, setCutSide] = useState<CutSide>("front");
  const [overhangs, setOverhangs] = useState(false);
  /** Overhang area per body, while overhangs are shown. */
  const [hanging, setHanging] = useState<Map<string, number> | null>(null);
  const [loaded, setLoaded] = useState(0); // counts models the viewer has finished loading
  const canExplode = bodies.length > 1;
  const canExplodeRef = useRef(canExplode);
  canExplodeRef.current = canExplode;
  const bodiesRef = useRef(bodies);
  bodiesRef.current = bodies;
  const selectionCb = useRef(onSelection);
  selectionCb.current = onSelection;

  useEffect(() => {
    if (clearSignal) viewer.current?.clearSelection();
  }, [clearSignal]);

  useEffect(() => viewer.current?.setMarkers(markers ?? []), [markers]);

  useEffect(() => {
    if (focus) viewer.current?.focusOn(focus.location, focus.body);
  }, [focus]);

  useEffect(() => {
    const v = new Viewer(host.current!, readTheme());
    viewer.current = v;
    v.onSelectionChange = (picks, measurement) => selectionCb.current?.(picks, measurement, () => v.capture(), { exploded: v.isExploded, cut: v.isCut, overhangs: v.showsOverhangs });
    v.onMeasureChange = (picks, measurement) => {
      const topos = new Map<string, Topo>();
      for (const b of bodiesRef.current) if (b.topo) topos.set(b.name, b.topo);
      setMeasure(picks && { what: pickedText(picks, topos), count: picks.length, measurement });
    };
    v.setProjection(settings.get("projection"));
    return () => {
      v.dispose();
      viewer.current = null;
    };
  }, []);

  useEffect(() => {
    viewer.current
      ?.setBodies(bodies)
      .then(() => setLoaded((n) => n + 1))
      .catch((e) => console.error("Could not load model", e));
  }, [bodies]);

  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    for (const b of bodies) v.setVisible(b.name, !hidden.has(b.name));
  }, [hidden, bodies]);

  useEffect(() => {
    // CSS variables change with the theme; read them after the browser applies the new attribute.
    requestAnimationFrame(() => viewer.current?.setTheme(readTheme()));
  }, [theme]);

  useEffect(() => viewer.current?.setControlsMode(controlsMode), [controlsMode]);

  useEffect(() => viewer.current?.setUnits(units), [units]);

  useEffect(() => viewer.current?.setExploded(exploded), [exploded]);

  useEffect(() => viewer.current?.setSection(cutSide, cut), [cutSide, cut]);

  useEffect(() => viewer.current?.setOverhangs(overhangs), [overhangs]);

  useEffect(() => setHanging(overhangs ? (viewer.current?.overhangAreas() ?? null) : null), [overhangs, loaded]);

  const empty = !bodies.length;
  useEffect(() => {
    if (empty) setCut(0); // another project
  }, [empty]);

  useEffect(() => {
    if (!canExplode) setExploded(0); // another project, or nothing left to pull apart
  }, [canExplode]);

  useEffect(() => {
    onMeasuring?.(measuring);
    return () => onMeasuring?.(false);
  }, [measuring, onMeasuring]);

  const chooseProjection = (p: Projection) => {
    viewer.current?.setProjection(p);
    setProjection(p);
    settings.set("projection", p);
  };

  // Keyboard: 0/7/1/3 views (numpad-style), F fit, P toggles projection, M toggles measuring, E the exploded view, X the section, O overhangs.
  useEffect(() => {
    /** A dialog or a file is in front of the model, so a change there would go unnoticed. */
    const unseen = () => !!document.querySelector(".backdrop") || !!host.current?.closest(".hidden");
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || t.closest("input:not([type=range]), textarea, [contenteditable]")) return;
      const view = VIEWS.find(([, , key]) => key === e.key);
      if (e.key === "Escape") {
        if (viewer.current?.measuring) viewer.current.setMeasuring(false);
        else if (viewer.current?.selection.length) viewer.current.clearSelection();
        else return;
      } else if (view) viewer.current?.setView(view[0]);
      else if (e.key === "f" || e.key === "F") viewer.current?.fit();
      else if (e.key === "p" || e.key === "P") chooseProjection(viewer.current?.projection === "perspective" ? "orthographic" : "perspective");
      else if (e.key === "m" || e.key === "M") {
        if (e.repeat || unseen()) return;
        viewer.current?.setMeasuring(!viewer.current.measuring);
      } else if (e.key === "e" || e.key === "E") {
        if (e.repeat || !canExplodeRef.current || unseen()) return;
        setExploded((x) => (x ? 0 : 1));
      } else if (e.key === "x" || e.key === "X") {
        if (e.repeat || !bodiesRef.current.length || unseen()) return;
        setCut((x) => (x ? 0 : 0.5));
      } else if (e.key === "o" || e.key === "O") {
        if (e.repeat || unseen()) return;
        setOverhangs((x) => !x);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const red = [...(hanging ?? [])].filter(([name, area]) => area > 0 && !hidden.has(name)).sort((a, b) => b[1] - a[1]);

  return (
    <div className="viewer-pane">
      <div className="toolbar" role="toolbar" aria-label="View">
        {VIEWS.map(([name, label, key]) => (
          <button key={name} className="btn" onClick={() => viewer.current?.setView(name)} title={`${label} view (${key})`}>
            {label}
          </button>
        ))}
        <span className="sep" />
        <div className="segmented" role="group" aria-label="Projection">
          <button aria-pressed={projection === "perspective"} onClick={() => chooseProjection("perspective")} title="Perspective (P)">
            Perspective
          </button>
          <button aria-pressed={projection === "orthographic"} onClick={() => chooseProjection("orthographic")} title="Orthographic (P)">
            Orthographic
          </button>
        </div>
        <span className="sep" />
        <button className="btn" onClick={() => viewer.current?.fit()} title="Fit model in view (F)">
          Fit
        </button>
        <button
          className="btn toggle"
          aria-pressed={measuring}
          onClick={() => viewer.current?.setMeasuring(!measuring)}
          title="Measure: click two faces or edges (M)"
        >
          Measure
        </button>
        {canExplode && (
          <label className="explode" title="Pull the bodies apart to look inside (E). Only the view changes; measurements stay as built.">
            Explode
            <input type="range" className="param-slider" min={0} max={1} step={0.01} value={exploded} onChange={(e) => setExploded(Number(e.target.value))} />
          </label>
        )}
        <span className="explode" title="Cut the model open to see walls and gaps inside (X). Only the view changes.">
          <label htmlFor="section-amount">Section</label>
          <select value={cutSide} onChange={(e) => setCutSide(e.target.value as CutSide)} aria-label="Side to cut away" disabled={empty}>
            {CUT_SIDES.map(([side, label]) => (
              <option key={side} value={side}>
                {label}
              </option>
            ))}
          </select>
          <input
            id="section-amount"
            type="range"
            className="param-slider"
            min={0}
            max={0.99}
            step={0.01}
            value={cut}
            disabled={empty}
            onChange={(e) => setCut(Number(e.target.value))}
          />
        </span>
        <button
          className="btn toggle"
          aria-pressed={overhangs}
          onClick={() => setOverhangs(!overhangs)}
          title={`Paint surfaces red that lean out more than ${OVERHANG_DEG}° and may need supports, with each body standing as it is modelled (O)`}
        >
          Overhangs
        </button>
        {markerCount > 0 && (
          <button
            className="btn"
            onClick={onToggleMarkers}
            title={markers?.length ? "Hide the problem markers until the next rebuild or check. The Problems list keeps them." : "Show the problem markers again"}
          >
            {markers?.length ? "Hide" : "Show"} problem markers ({markers?.length || markerCount})
          </button>
        )}
        <div className="grow" />
        {bboxText && (
          <span className="mono muted" title="Bounding box of the visible bodies">
            {bboxText}
          </span>
        )}
      </div>
      <div className="viewport" ref={host}>
        {hint && (
          <div className="hint">
            {controlsMode === "orbit"
              ? "Click a face or edge to point at it (Shift adds, Ctrl+drag boxes, Esc clears) · M measures · Left-drag rotates · Right- or middle-drag pans · Scroll zooms · Double-click sets the orbit point"
              : "Click a face or edge to point at it (Shift adds, Ctrl+drag boxes, Esc clears) · M measures · Left-drag rotates freely · Right- or middle-drag pans · Scroll zooms · Double-click sets the orbit point"}
            <button
              className="hint-close"
              aria-label="Dismiss hint"
              onClick={() => {
                setHint(false);
                settings.set("hintDismissed", true);
              }}
            >
              ×
            </button>
          </div>
        )}
        {overhangs && hanging && [...hanging.keys()].some((name) => !hidden.has(name)) && (
          <div className={hint ? "overhang-note low" : "overhang-note"} role="status">
            {red.length ? (
              <>
                <span>
                  <strong>May need supports:</strong>{" "}
                  {red
                    .slice(0, 4)
                    .map(([name, area]) => `${name} ${formatArea(area, units)}`)
                    .join(" · ")}
                  {red.length > 4 && ` · ${red.length - 4} more`}
                  <span className="muted"> · in red, for each body as it stands here</span>
                </span>
                <button className="btn small-btn" onClick={() => viewer.current?.setView("below")}>
                  View from below
                </button>
              </>
            ) : (
              <span>No overhangs on the bodies shown, standing as they are here.</span>
            )}
            <button className="hint-close" aria-label="Hide overhangs" onClick={() => setOverhangs(false)}>
              ×
            </button>
          </div>
        )}
        {measure && (
          <div className="selection-chip" role="status">
            <div className="selection-text">
              <span className="selection-what">{measure.what || "Measure: click two faces or edges"}</span>
              {measure.measurement && <span className="selection-measure">{measurementText(measure.measurement, units)}</span>}
            </div>
            <span className="muted small">{measure.count === 1 ? "Click a second one · Esc ends" : measure.count ? "Click to measure again · Esc ends" : "Esc ends"}</span>
            <button className="close" aria-label="Stop measuring" onClick={() => viewer.current?.setMeasuring(false)}>
              ×
            </button>
          </div>
        )}
        {overlay}
      </div>
    </div>
  );
}
