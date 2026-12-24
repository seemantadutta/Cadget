import { useEffect, useMemo, useState } from "react";

import { useBackend } from "../backend/context";
import type { PrinterProfile, ProjectInfo, Slicer } from "../backend/types";
import { settings, type ThemeChoice } from "../settings";
import type { DisplayUnits } from "../viewer/units";
import type { ControlsMode } from "../viewer/Viewer";
import { Dialog } from "./Dialog";
import { volumeText } from "./format";

export type PrefsSection = "printer" | "printing" | "appearance" | "viewer" | "terminals" | "export" | "undo";

const SECTIONS: { id: PrefsSection; label: string }[] = [
  { id: "printer", label: "Printer" },
  { id: "printing", label: "Fit and filament" },
  { id: "appearance", label: "Appearance" },
  { id: "viewer", label: "Viewer" },
  { id: "terminals", label: "Terminals" },
  { id: "export", label: "Export" },
  { id: "undo", label: "Undo" },
];

interface Props {
  initialSection: PrefsSection;
  project: ProjectInfo | null;
  theme: ThemeChoice;
  controls: ControlsMode;
  units: DisplayUnits;
  onTheme: (t: ThemeChoice) => void;
  onControls: (c: ControlsMode) => void;
  onUnits: (u: DisplayUnits) => void;
  onPrinter: (id: string) => Promise<void>;
  /** The infill or the filament price changed. */
  onEstimate: () => void;
  onClose: () => void;
}

export function PreferencesDialog(props: Props) {
  const [section, setSection] = useState<PrefsSection>(props.initialSection);
  return (
    <Dialog title="Preferences" onClose={props.onClose} className="prefs">
      <div className="prefs-body">
        <nav className="prefs-nav" aria-label="Preferences sections">
          {SECTIONS.map((s) => (
            <button key={s.id} className={section === s.id ? "active" : ""} aria-current={section === s.id} onClick={() => setSection(s.id)}>
              {s.label}
            </button>
          ))}
        </nav>
        <div className="prefs-content">
          {section === "printer" && <PrinterSection project={props.project} onPrinter={props.onPrinter} />}
          {section === "printing" && <PrintingSection project={props.project} onEstimate={props.onEstimate} />}
          {section === "appearance" && (
            <section>
              <h3>Theme</h3>
              {(["system", "light", "dark"] as ThemeChoice[]).map((t) => (
                <label key={t} className="choice">
                  <input type="radio" name="theme" checked={props.theme === t} onChange={() => props.onTheme(t)} />
                  {t === "system" ? "Match the system" : t[0].toUpperCase() + t.slice(1)}
                </label>
              ))}
            </section>
          )}
          {section === "terminals" && <TerminalsSection />}
          {section === "export" && <ExportSection />}
          {section === "undo" && <UndoSection />}
          {section === "viewer" && (
            <section>
              <h3>Mouse controls</h3>
              {(["orbit", "trackball"] as ControlsMode[]).map((m) => (
                <label key={m} className="choice">
                  <input type="radio" name="controls" checked={props.controls === m} onChange={() => props.onControls(m)} />
                  {m === "orbit" ? "Orbit (Z stays up)" : "Trackball (free rotation)"}
                </label>
              ))}
              <h3>Show measurements in</h3>
              {(["mm", "in"] as DisplayUnits[]).map((u) => (
                <label key={u} className="choice">
                  <input type="radio" name="units" checked={props.units === u} onChange={() => props.onUnits(u)} />
                  {u === "mm" ? "Millimetres" : "Inches"}
                </label>
              ))}
              <p className="muted small">
                Only changes how the viewer shows sizes. Models and parameters stay in millimetres, and so does what your agent is told.
              </p>
              <h3>Keyboard</h3>
              <p className="muted small">With the view focused: 0 Iso · 7 Top · 1 Front · 3 Right · F Fit · P switch projection · M measure · E explode · X section · O overhangs</p>
            </section>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** The number in a text field, or null if it is empty or out of range. */
function numberIn(text: string, min: number, max: number): number | null {
  const v = text.trim() ? Number(text.replace(",", ".")) : NaN;
  return v >= min && v <= max ? v : null;
}

function PrintingSection({ project, onEstimate }: { project: ProjectInfo | null; onEstimate: () => void }) {
  const backend = useBackend();
  const [profiles, setProfiles] = useState<PrinterProfile[]>([]);
  const [printer, setPrinter] = useState(project?.profile.id ?? settings.get("lastPrinter"));
  const gapOf = (id: string) => settings.get("fitGaps")[id]?.toString() ?? "";
  const [gap, setGap] = useState(() => gapOf(printer));
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [infill, setInfill] = useState(String(settings.get("infillPercent")));
  const [price, setPrice] = useState(settings.get("filamentPrice")?.toString() ?? "");
  useEffect(() => {
    backend.listProfiles().then(setProfiles, (e) => setNote({ text: String(e), error: true }));
  }, [backend]);

  const value = numberIn(gap, 0, 2);
  const save = () => {
    const gaps = { ...settings.get("fitGaps") };
    if (value === null) delete gaps[printer];
    else gaps[printer] = value;
    settings.set("fitGaps", gaps);
  };
  const saveGap = () => {
    save();
    setNote({ text: value === null ? "Cleared. New projects use the printer's usual gap." : `Saved. New projects for this printer start with ${value} mm.` });
  };
  const applyHere = async () => {
    if (value === null) return;
    save();
    try {
      const { parameter } = await backend.setFit(value);
      setNote({
        text: parameter
          ? `${project!.name} now uses ${value} mm.`
          : `Saved in ${project!.name}. Its model has no fit_clearance parameter, so ask your agent to apply it.`,
      });
    } catch (e) {
      setNote({ text: String(e), error: true });
    }
  };

  return (
    <section>
      <h3>Fit gap</h3>
      <p className="muted small">
        The gap that parts need to fit together on your printer, on each side. To find it, create a project from the <b>Fit test</b>{" "}
        template, print it, and count the dots at the hole that fits best: each dot is 0.05 mm.
      </p>
      <div className="row">
        <select
          className="text-input"
          aria-label="Printer"
          value={printer}
          onChange={(e) => {
            setPrinter(e.target.value);
            setGap(gapOf(e.target.value));
            setNote(null);
          }}
        >
          {(profiles.some((p) => p.id === printer) ? profiles : [{ id: printer, name: project?.profile.name ?? printer }, ...profiles]).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input className="text-input mono short" aria-label="Fit gap in mm" value={gap} placeholder="0.20" onChange={(e) => setGap(e.target.value)} />
        <span className="muted">mm</span>
        <button className="btn" onClick={saveGap} disabled={value === null && !!gap.trim()}>
          Save
        </button>
      </div>
      {gap.trim() && value === null && <p className="error-text small">Enter a number from 0 to 2.</p>}
      {project && project.profile.id === printer && (
        <button className="link small" onClick={() => void applyHere()} disabled={value === null}>
          Also use it in {project.name}
          {project.fit_clearance_mm != null && ` (now ${project.fit_clearance_mm} mm)`}
        </button>
      )}
      {note && <p className={note.error ? "error-text small" : "muted small"}>{note.text}</p>}

      <h3>Filament estimate</h3>
      <div className="row">
        <label htmlFor="infill">Infill</label>
        <input
          id="infill"
          className="text-input mono short"
          value={infill}
          onChange={(e) => {
            setInfill(e.target.value);
            const v = numberIn(e.target.value, 0, 100);
            if (v === null) return;
            settings.set("infillPercent", v);
            onEstimate();
          }}
        />
        <span className="muted">%</span>
        <label htmlFor="price">Price of 1 kg</label>
        <input
          id="price"
          className="text-input mono short"
          value={price}
          placeholder="none"
          onChange={(e) => {
            setPrice(e.target.value);
            const v = numberIn(e.target.value, 0, 100000);
            if (v === null && e.target.value.trim()) return;
            settings.set("filamentPrice", v || null);
            onEstimate();
          }}
        />
      </div>
      {numberIn(infill, 0, 100) === null && <p className="error-text small">Infill is a number from 0 to 100.</p>}
      <p className="muted small">
        Each body's details in the sidebar show about how much filament it needs, and the cost if you enter a price, in any currency.
        Supports are not included; your slicer's number is more exact.
      </p>
    </section>
  );
}

function ExportSection() {
  const backend = useBackend();
  const [slicers, setSlicers] = useState<Slicer[] | null>(null);
  const [slicer, setSlicer] = useState(settings.get("slicer"));
  useEffect(() => {
    backend.listSlicers().then(setSlicers, () => setSlicers([]));
  }, [backend]);
  // A chosen slicer that was uninstalled falls back to the first one, like in the export dialog
  const current = slicers?.find((s) => s.id === slicer) ?? slicers?.[0];
  const [slicerError, setSlicerError] = useState<string | null>(null);
  const pickSlicer = (id: string) => {
    setSlicer(id);
    settings.set("slicer", id);
  };
  const chooseOther = async () => {
    setSlicerError(null);
    try {
      if (!(await backend.chooseSlicer())) return;
      setSlicers(await backend.listSlicers());
      pickSlicer("other");
    } catch (e) {
      setSlicerError(String(e));
    }
  };
  const [choose, setChoose] = useState(settings.get("exportChooseBodies"));
  return (
    <section>
      <h3>Bodies</h3>
      <label className="choice">
        <input
          type="checkbox"
          checked={choose}
          onChange={(e) => {
            setChoose(e.target.checked);
            settings.set("exportChooseBodies", e.target.checked);
          }}
        />
        Ask which bodies to export
      </label>
      <p className="muted small">The export dialog lists the bodies so you can leave some out. When off, every export includes all bodies.</p>
      <h3>Slicer</h3>
      {slicers?.map((s) => (
        <label key={s.id} className="choice" title={s.path}>
          <input type="radio" name="slicer" checked={s === current} onChange={() => pickSlicer(s.id)} />
          {s.name}
        </label>
      ))}
      <button className="btn small-btn" onClick={() => void chooseOther()}>
        Other program…
      </button>
      {slicerError && <p className="error-text small">{slicerError}</p>}
      <p className="muted small">
        {slicers?.length === 0
          ? "No slicer found. Cadget looks for Bambu Studio, OrcaSlicer and PrusaSlicer in their usual folders. For any other, choose its program file."
          : "The export dialog can open the model in this slicer."}
      </p>
    </section>
  );
}

const STEP_CHOICES = [50, 200, 1000];
const CACHE_CHOICES = [0, 100, 500, 2000];

function UndoSection() {
  const backend = useBackend();
  const [steps, setSteps] = useState(settings.get("undoSteps"));
  const [cacheMb, setCacheMb] = useState(settings.get("buildCacheMb"));
  const [error, setError] = useState<string | null>(null);
  const apply = (next: { steps: number; cacheMb: number }) => {
    setSteps(next.steps);
    setCacheMb(next.cacheMb);
    settings.set("undoSteps", next.steps);
    settings.set("buildCacheMb", next.cacheMb);
    backend.setLimits({ steps: next.steps, cache_mb: next.cacheMb }).then(
      () => setError(null),
      (e) => setError(String(e)),
    );
  };
  return (
    <section>
      <h3>Changes to remember</h3>
      <label className="choice">
        <select className="text-input" value={steps} onChange={(e) => apply({ steps: Number(e.target.value), cacheMb })}>
          {STEP_CHOICES.map((n) => (
            <option key={n} value={n}>
              {n} changes
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">For each project. Lowering this drops the oldest changes the next time something changes.</p>
      <h3>Build cache</h3>
      <label className="choice">
        <select className="text-input" value={cacheMb} onChange={(e) => apply({ steps, cacheMb: Number(e.target.value) })}>
          {CACHE_CHOICES.map((mb) => (
            <option key={mb} value={mb}>
              {mb === 0 ? "Off" : mb < 1000 ? `${mb} MB` : `${mb / 1000} GB`}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">
        Keeps recent builds of each project in its <code>.cad</code> folder, so undo shows the model right away instead of after a
        rebuild. The least recently used builds are dropped first. Off deletes the open project's cache.
      </p>
      {error && <p className="error-text small">{error}</p>}
    </section>
  );
}

function TerminalsSection() {
  const [confirm, setConfirm] = useState(settings.get("confirmCloseTerminals"));
  return (
    <section>
      <h3>Leaving a project</h3>
      <label className="choice">
        <input
          type="checkbox"
          checked={confirm}
          onChange={(e) => {
            setConfirm(e.target.checked);
            settings.set("confirmCloseTerminals", e.target.checked);
          }}
        />
        Ask before closing terminals I have used
      </label>
      <p className="muted small">
        Opening another project, starting a new one or closing the project closes its terminals, and stops anything running in them,
        such as an agent. Its conversation is kept and resumes when you reopen the project.
      </p>
    </section>
  );
}

function PrinterSection({ project, onPrinter }: { project: ProjectInfo | null; onPrinter: (id: string) => Promise<void> }) {
  const backend = useBackend();
  const [profiles, setProfiles] = useState<PrinterProfile[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    backend.listProfiles().then(setProfiles, (e) => setLoadError(String(e)));
  }, [backend]);

  const groups = useMemo(() => {
    const byVendor = new Map<string, PrinterProfile[]>();
    for (const p of profiles ?? []) {
      const v = p.vendor || "Other";
      byVendor.set(v, [...(byVendor.get(v) ?? []), p]);
    }
    // Real printers first, the generic fallbacks last.
    return [...byVendor.entries()].sort(([a], [b]) => Number(a === "Generic") - Number(b === "Generic") || a.localeCompare(b));
  }, [profiles]);

  if (!project) {
    return (
      <section>
        <h3>Printer</h3>
        <p className="muted">Open a project to choose its printer. Each project keeps its printer in its own project.toml.</p>
      </section>
    );
  }

  const current = project.profile.id;
  const choose = async (id: string) => {
    if (id === current || saving) return;
    setSaving(id);
    setError(null);
    try {
      await onPrinter(id);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <section>
      <h3>Printer for {project.name}</h3>
      <p className="muted small">
        Sets the build volume that <code>cadkit check</code> tests against. It is saved in this project's <code>project.toml</code>, so
        agents in the terminal use the same printer.
      </p>
      {loadError && <p className="error-text small">{loadError}</p>}
      {!profiles && !loadError && <p className="muted small">Loading printers…</p>}
      <div className="printer-list" role="radiogroup" aria-label="Printer">
        {groups.map(([vendor, list]) => (
          <div key={vendor} className="printer-group">
            <div className="printer-vendor">{vendor}</div>
            {list.map((p) => {
              const selected = p.id === current;
              return (
                <button
                  key={p.id}
                  role="radio"
                  aria-checked={selected}
                  className={selected ? "printer selected" : "printer"}
                  disabled={!!saving}
                  onClick={() => void choose(p.id)}
                >
                  <span className="radio-dot" aria-hidden="true" />
                  <span className="printer-name">{p.name}</span>
                  <span className="printer-volume mono">{saving === p.id ? "Saving…" : volumeText(p)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {error && <p className="error-text small">{error}</p>}
    </section>
  );
}
