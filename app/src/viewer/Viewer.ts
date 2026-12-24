import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import { explodeOffsets, type Blocked } from "./explode";
import { measure, nextMeasurePicks, type Measurement } from "./measure";
import { addOverhangs, overhangArea, overhangGhost, type OverhangUniforms } from "./overhang";
import { Cap, cutPlane, type CutSide } from "./section";
import type { Pick, Topo, Vec3 } from "./topo";
import { samePick } from "./topo";
import { measurementValue, type DisplayUnits } from "./units";

export type ViewName = "iso" | "top" | "front" | "right" | "below";
export type Projection = "perspective" | "orthographic";
export type ControlsMode = "orbit" | "trackball";

export interface ViewerBody {
  name: string;
  color: string;
  glb: ArrayBuffer;
  /** cadkit's face/edge description (<body>.topo.json). Without it the body can't be picked. */
  topo?: Topo;
  /** cadkit's geometry hash. Same fingerprint, same faces and edges: the body is reused as is. */
  fingerprint?: string;
}

export interface ViewerTheme {
  background: string;
  grid: string;
  gridCenter: string;
  edge: string;
  accent: string;
  /** The measurement label: text on a panel. */
  text: string;
  panel: string;
}

const PICK_PX = 7; // how close (CSS px) the cursor must be to an edge to pick it instead of the face
const CLICK_SLOP_PX = 4; // a press that moves further than this is a drag (rotate), not a click

const FOV = 35;
const UP = new THREE.Vector3(0, 0, 1); // CAD convention: Z is up, units are millimetres

/** Direction from the target towards the camera for each preset view. */
const VIEW_DIRS: Record<ViewName, THREE.Vector3> = {
  iso: new THREE.Vector3(1, -1, 0.85).normalize(),
  top: new THREE.Vector3(0, -1e-4, 1).normalize(), // a hair off the pole keeps +Y pointing up on screen
  front: new THREE.Vector3(0, -1, 0),
  right: new THREE.Vector3(1, 0, 0),
  below: new THREE.Vector3(1, -1, -0.85).normalize(),
};

type Controls = OrbitControls | TrackballControls;

interface LoadedBody {
  /** What it was loaded from: setBodies keeps a body whose ViewerBody is the same object. */
  source: ViewerBody;
  root: THREE.Object3D;
  meshes: THREE.Mesh[];
  topo?: Topo;
  /** Bounding box in world mm, where build() put the body. */
  box: THREE.Box3;
  overhangs: OverhangUniforms;
  /** Overhangs showing through what is in front of them. */
  ghosts: THREE.Mesh[];
  /** Worked out when first asked for. */
  overhangMm2?: number;
  /** Closes the body where the section view cuts it. Made the first time it is cut. */
  cap?: Cap;
  /** CAD edges drawn from topo, in world mm; segEdge[i] is the edge id of segment i. */
  edges?: { lines: THREE.LineSegments; segs: Float32Array; segEdge: Int32Array };
}

/**
 * Three.js viewer for cadkit GLB output. Framework-free so it can be tested and reused;
 * the React component in ViewerPane.tsx owns one instance.
 */
export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly model = new THREE.Group();
  private readonly persp: THREE.PerspectiveCamera;
  private readonly ortho: THREE.OrthographicCamera;
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private controls!: Controls;
  private controlsMode: ControlsMode = "orbit";
  private orthoHalfHeight = 50;
  private readonly bodies = new Map<string, LoadedBody>();
  private readonly hidden = new Set<string>();
  private readonly headlight = new THREE.DirectionalLight(0xffffff, 1.6);
  private readonly hemi = new THREE.HemisphereLight(0xffffff, 0x404650, 1.1);
  private grid: THREE.GridHelper | null = null;
  private theme: ViewerTheme;
  private needsRender = true;
  private frame = 0;
  /** Camera glide: target and camera position from -> to. */
  private animation: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; start: number } | null = null;
  private readonly resizeObserver: ResizeObserver;
  private readonly gizmo: Gizmo;
  private hasFitted = false;
  private readonly edgeLayer = new THREE.Group(); // CAD edges, world space (Z-up mm)
  private readonly highlightLayer = new THREE.Group();
  private readonly markerLayer = new THREE.Group(); // problem markers, world space
  private picks: Pick[] = [];
  /** Measure mode: its own picks, so measuring leaves the selection (and what the agent is told) alone. Null when off. */
  private measurePicks: Pick[] | null = null;
  private measurement: Measurement | null = null; // of the picks shown, in mm
  private measureLabel: { sprite: THREE.Sprite; width: number; height: number } | null = null; // size in CSS px
  private units: DisplayUnits = "mm";
  private hover: Pick | null = null;
  /** Exploded view: 0 (as built) to 1. Only drawing and picking move; topology and measurements stay as built. */
  private exploded = 0;
  /** Each body's move at 1, in world mm. Null until needed after the bodies changed. */
  private explodeMoves: Map<string, Vec3> | null = null;
  /** Section view: how much is cut away, from which side. Like the exploded view, it changes only drawing and picking. */
  private section: { side: CutSide; amount: number } = { side: "front", amount: 0 };
  /** The cut, in world mm. Every clipped material shares this object. */
  private readonly cut = new THREE.Plane();
  private readonly capLayer = new THREE.Group();
  private overhangs = false;
  private press: { x: number; y: number; box: boolean; moved: boolean } | null = null;
  private boxEl: HTMLDivElement | null = null;
  private hoverFrame = 0;
  /** Called whenever the selection changes (by the user, or cleared because the model rebuilt). */
  onSelectionChange: ((picks: Pick[], measurement: Measurement | null) => void) | null = null;
  /** Called whenever measure mode goes on or off (null) or measures something else. */
  onMeasureChange: ((picks: Pick[] | null, measurement: Measurement | null) => void) | null = null;

  constructor(private readonly container: HTMLElement, theme: ViewerTheme) {
    this.theme = theme;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true }); // the section view needs the stencil
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = "block";

    this.persp = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    for (const cam of [this.persp, this.ortho]) cam.up.copy(UP);
    this.camera = this.persp;
    this.persp.position.copy(VIEW_DIRS.iso).multiplyScalar(250);

    // cadkit's GLBs are in metres and rotated to glTF's Y-up; undo both so the scene is Z-up mm.
    this.model.rotation.x = Math.PI / 2;
    this.model.scale.setScalar(1000);
    this.scene.add(this.model, this.edgeLayer, this.capLayer, this.highlightLayer, this.markerLayer, this.hemi, this.headlight, this.headlight.target);

    this.makeControls(new THREE.Vector3());
    this.gizmo = new Gizmo();
    this.applyTheme();

    this.renderer.domElement.addEventListener("dblclick", this.onDoubleClick);
    // Capture phase, so a Ctrl+drag box can switch the camera controls off before they see it.
    container.addEventListener("pointerdown", this.onPointerDown, true);
    container.addEventListener("pointermove", this.onPointerMove);
    container.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("pointerup", this.onPointerUp);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.loop();
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener("dblclick", this.onDoubleClick);
    this.container.removeEventListener("pointerdown", this.onPointerDown, true);
    this.container.removeEventListener("pointermove", this.onPointerMove);
    this.container.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("pointerup", this.onPointerUp);
    cancelAnimationFrame(this.hoverFrame);
    this.controls.dispose();
    this.clearBodies();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------------------------------------------------------------- bodies

  /**
   * Replace all bodies. A body passed as the same ViewerBody object as last time is kept as it
   * is (useProject reuses them for unchanged fingerprints), so only changed bodies are parsed.
   * Parses first so the swap is atomic (no flicker).
   */
  async setBodies(bodies: ViewerBody[]) {
    const loader = new GLTFLoader();
    const fresh = bodies.filter((b) => this.bodies.get(b.name)?.source !== b);
    const parsed = await Promise.all(
      fresh.map(async (b) => {
        const gltf = await loader.parseAsync(b.glb.slice(0), "");
        return { body: b, root: gltf.scene };
      }),
    );
    const keep = new Set(bodies.filter((b) => !fresh.includes(b)).map((b) => b.name));
    for (const name of [...this.bodies.keys()]) if (!keep.has(name)) this.removeBody(name);
    for (const { body, root } of parsed) {
      const meshes: THREE.Mesh[] = [];
      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(body.color),
        metalness: 0.05,
        roughness: 0.62,
        side: THREE.DoubleSide,
        polygonOffset: true, // keep the edge lines on top of the faces
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      const overhangs = addOverhangs(material);
      const edgeMaterial = new THREE.LineBasicMaterial({ color: this.edgeColorFor(body.color) });
      root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const mesh = o as THREE.Mesh;
          mesh.material = material;
          mesh.userData.body = body.name;
          meshes.push(mesh);
          // Without cadkit's edge list (older builds, the browser preview), guess edges from creases.
          if (!body.topo) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 25), edgeMaterial));
        }
      });
      const ghosts = meshes.map((mesh) => {
        const ghost = overhangGhost(mesh.geometry, overhangs);
        mesh.add(ghost);
        return ghost;
      });
      root.visible = !this.hidden.has(body.name);
      this.model.add(root);
      this.model.updateMatrixWorld(true);
      const loaded: LoadedBody = { source: body, root, meshes, topo: body.topo, box: new THREE.Box3().setFromObject(root), overhangs, ghosts };
      if (body.topo) {
        loaded.edges = buildEdges(body.topo, edgeMaterial);
        loaded.edges.lines.visible = root.visible;
        this.edgeLayer.add(loaded.edges.lines);
      }
      this.bodies.set(body.name, loaded);
    }
    this.explodeMoves = null;
    this.placeBodies();
    // Face and edge ids belong to one build of a body: keep picks only on bodies that didn't change.
    this.hover = null;
    this.keepPicks((p) => keep.has(p.body));
    this.updateGrid();
    if (!this.hasFitted && bodies.length) {
      this.setView("iso");
      this.hasFitted = true;
    }
    this.invalidate();
  }

  private clearBodies() {
    for (const name of [...this.bodies.keys()]) this.removeBody(name);
  }

  private removeBody(name: string) {
    const body = this.bodies.get(name);
    if (!body) return;
    const { root, edges } = body;
    body.cap?.dispose();
    if (edges) {
      this.edgeLayer.remove(edges.lines);
      edges.lines.geometry.dispose();
      (edges.lines.material as THREE.Material).dispose();
    }
    this.model.remove(root);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.bodies.delete(name);
  }

  setVisible(name: string, visible: boolean) {
    if (visible) this.hidden.delete(name);
    else this.hidden.add(name);
    const b = this.bodies.get(name);
    if (b) {
      b.root.visible = visible;
      if (b.edges) b.edges.lines.visible = visible;
    }
    this.placeSection();
    this.keepPicks((p) => visible || p.body !== name);
    this.invalidate();
  }

  // ---------------------------------------------------------------- exploded view

  /** Pull the bodies apart: 0 is as built, 1 is fully apart. Hidden bodies keep their place in the order. */
  setExploded(amount: number) {
    const next = THREE.MathUtils.clamp(amount, 0, 1);
    if (next === this.exploded) return;
    const before = this.visibleBox();
    this.exploded = next;
    this.placeBodies();
    this.keepFraming(before, this.visibleBox());
    this.refreshHighlights();
  }

  /**
   * Move and zoom the camera along with the model's bounding sphere, so the model fills as much of
   * the view after as before. Pulling the bodies back together brings the first view back.
   */
  private keepFraming(before: THREE.Box3 | null, after: THREE.Box3 | null) {
    if (!before || !after) return;
    const [a, b] = [before, after].map((box) => box.getBoundingSphere(new THREE.Sphere()));
    const k = b.radius / a.radius;
    if (!Number.isFinite(k) || k <= 0) return;
    this.animation = null;
    for (const v of [this.target, this.camera.position]) v.sub(a.center).multiplyScalar(k).add(b.center);
    if (this.camera === this.ortho) {
      this.ortho.zoom /= k;
      this.updateProjection();
    }
    this.controls.update();
  }

  get isExploded(): boolean {
    return this.exploded > 0;
  }

  /** How far a body is drawn from where it was built, in world mm. */
  private moveOf(body: string | undefined): THREE.Vector3 {
    const move = body !== undefined && this.exploded ? this.explodeMoves?.get(body) : undefined;
    return move ? new THREE.Vector3(...move).multiplyScalar(this.exploded) : new THREE.Vector3();
  }

  private placeBodies() {
    if (this.exploded && !this.explodeMoves) {
      const boxes = [...this.bodies].map(([name, { box }]) => ({ name, min: box.min.toArray() as Vec3, max: box.max.toArray() as Vec3 }));
      this.putBodies(() => new THREE.Vector3()); // the rays need the bodies as built
      this.explodeMoves = explodeOffsets(boxes, this.blocked);
    }
    this.putBodies((name) => this.moveOf(name));
    for (const m of this.markerLayer.children) m.position.set(...(m.userData.location as Vec3)).add(this.moveOf(m.userData.body));
    for (const [name, b] of this.bodies) b.overhangs.overhangPlate.value = b.box.min.z + this.moveOf(name).z;
    this.placeSection();
    this.invalidate();
  }

  private putBodies(move: (name: string) => THREE.Vector3) {
    const toModel = this.model.matrixWorld.clone().invert(); // the model group has no translation
    for (const [name, { root, edges }] of this.bodies) {
      const by = move(name);
      edges?.lines.position.copy(by);
      root.position.copy(by).applyMatrix4(toModel);
    }
    this.model.updateMatrixWorld(true);
  }

  /** The share of rays from points on a body that hit the other body on the way out. */
  private blocked: Blocked = (body, base, { axis, sign }) => {
    const from = this.bodies.get(body)!.meshes;
    const against = this.bodies.get(base)!.meshes;
    const direction = new THREE.Vector3().setComponent(axis, sign);
    const ray = new THREE.Raycaster();
    let rays = 0;
    let hits = 0;
    for (const mesh of from) {
      const pos = mesh.geometry.getAttribute("position");
      const step = Math.max(1, Math.floor((pos.count * from.length) / 24));
      for (let i = 0; i < pos.count; i += step) {
        ray.set(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld), direction);
        ray.near = 0.2; // bodies that touch don't block each other
        rays++;
        if (ray.intersectObjects(against, false).length) hits++;
      }
    }
    return rays ? hits / rays : 0;
  };

  // ---------------------------------------------------------------- section view and overhangs

  /** Cut away the share `amount` (0 to 1) of what is shown, from one side. 0 shows everything. */
  setSection(side: CutSide, amount: number) {
    const next = { side, amount: THREE.MathUtils.clamp(amount, 0, 1) };
    if (next.side === this.section.side && next.amount === this.section.amount) return;
    this.section = next;
    this.hover = null;
    this.placeSection();
    this.updateCursor();
    this.refreshHighlights();
  }

  get isCut(): boolean {
    return this.section.amount > 0;
  }

  /** Paint surfaces that lean out so far that they need supports, with every body standing as modelled. */
  setOverhangs(on: boolean) {
    this.overhangs = on;
    this.placeSection(); // it sets the materials up
  }

  /** How much of each body hangs in the air. Bodies without overhangs have 0. */
  overhangAreas(): Map<string, number> {
    this.model.updateMatrixWorld(true);
    return new Map([...this.bodies].map(([name, b]) => [name, (b.overhangMm2 ??= overhangArea(b.meshes))]));
  }

  get showsOverhangs(): boolean {
    return this.overhangs;
  }

  /** Materials that belong to the model get cut with it. */
  private get clipping(): THREE.Plane[] | null {
    return this.isCut ? [this.cut] : null;
  }

  private placeSection() {
    const shown = this.visibleBox();
    if (this.isCut && shown) this.cut.copy(cutPlane(shown, this.section.side, this.section.amount));
    const spacing = shown ? Math.max(1, shown.getSize(new THREE.Vector3()).length() / 45) : 1;
    let order = 1;
    for (const [name, b] of this.bodies) {
      b.overhangs.overhangOn.value = this.overhangs ? 1 : 0;
      const materials = new Set<THREE.Material>([...b.meshes, ...b.ghosts].map((m) => m.material as THREE.Material));
      for (const g of b.ghosts) g.visible = this.overhangs;
      for (const m of b.meshes) for (const c of m.children) if (c instanceof THREE.LineSegments) materials.add(c.material);
      if (b.edges) materials.add(b.edges.lines.material as THREE.Material);
      for (const m of materials) m.clippingPlanes = this.clipping;
      if (this.isCut && !b.cap) {
        b.cap = new Cap(b.meshes, (b.meshes[0]?.material as THREE.MeshStandardMaterial | undefined)?.color ?? new THREE.Color(), this.cut, order);
        this.capLayer.add(b.cap.plane);
      }
      b.cap?.place(this.cut, b.box.clone().translate(this.moveOf(name)), spacing, this.isCut && b.root.visible);
      order++;
    }
    this.invalidate();
  }

  /** On the side that the section view has taken away. */
  private cutAway(point: THREE.Vector3): boolean {
    return this.isCut && this.cut.distanceToPoint(point) < -1e-3;
  }

  /** Shorten a segment to the part that the section view shows. False if none of it is. */
  private trimToCut(a: THREE.Vector3, b: THREE.Vector3): boolean {
    if (!this.isCut) return true;
    const [da, db] = [this.cut.distanceToPoint(a), this.cut.distanceToPoint(b)];
    if (da < 0 && db < 0) return false;
    if (da < 0) a.lerp(b, da / (da - db));
    else if (db < 0) b.lerp(a, db / (db - da));
    return true;
  }

  /** The first thing a ray meets that is drawn. `hit` is missing when that is a cut surface, which is not a face of the model. */
  private firstSeen(ray: THREE.Raycaster): { distance: number; point: THREE.Vector3; hit?: THREE.Intersection } | null {
    const hits = ray.intersectObjects(this.visibleBodies().flatMap(([, b]) => b.meshes), false);
    const hit = hits.find((h) => !this.cutAway(h.point));
    if (!hit) return null;
    if (this.isCut && hit.face) {
      const outward = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      const point = ray.ray.intersectPlane(this.cut, new THREE.Vector3());
      // Leaving a body it never entered: the ray went in through the cut
      if (outward.dot(ray.ray.direction) > 0 && point && this.cut.normal.dot(ray.ray.direction) > 0) {
        return { distance: point.distanceTo(ray.ray.origin), point };
      }
    }
    return { distance: hit.distance, point: hit.point, hit };
  }

  // ---------------------------------------------------------------- problem markers

  /** Markers at problem locations (mm). They keep a fixed size on screen, show through the model and move with their body. */
  setMarkers(markers: { location: Vec3; body?: string; severity: "error" | "warning"; active: boolean }[]) {
    for (const c of [...this.markerLayer.children]) {
      this.markerLayer.remove(c);
      ((c as THREE.Sprite).material as THREE.SpriteMaterial).dispose();
    }
    for (const m of markers) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: markerTexture(m.severity), depthTest: false, sizeAttenuation: false, transparent: true }),
      );
      sprite.userData = { location: m.location, body: m.body };
      sprite.position.set(...m.location).add(this.moveOf(m.body));
      sprite.scale.setScalar(m.active ? 0.06 : 0.04);
      sprite.renderOrder = m.active ? 21 : 20;
      this.markerLayer.add(sprite);
    }
    this.invalidate();
  }

  /** Glide to a point and frame about `radius` mm around it (a problem's location). */
  focusOn(location: Vec3, body?: string, radius = 20) {
    const target = new THREE.Vector3(...location).add(this.moveOf(body));
    const dir = this.camera.position.clone().sub(this.target).normalize();
    const halfFov = THREE.MathUtils.degToRad(FOV / 2);
    let camera: THREE.Vector3;
    if (this.camera === this.persp) {
      camera = target.clone().addScaledVector(dir, radius / Math.sin(halfFov));
    } else {
      camera = target.clone().addScaledVector(dir, this.camera.position.distanceTo(this.target));
      this.ortho.zoom = this.orthoHalfHeight / radius;
      this.updateProjection();
    }
    this.animation = { from: [this.target.clone(), this.camera.position.clone()], to: [target, camera], start: performance.now() };
    this.invalidate();
  }

  // ---------------------------------------------------------------- selection (point-and-fix)

  get selection(): Pick[] {
    return this.picks;
  }

  clearSelection() {
    if (this.picks.length) this.setPicks([]);
  }

  get measuring(): boolean {
    return this.measurePicks !== null;
  }

  /** Measure mode: clicks measure instead of selecting. Turning it off shows the selection again. */
  setMeasuring(on: boolean) {
    if (on !== this.measuring) this.setMeasurePicks(on ? [] : null);
  }

  /** The current view as a PNG data URL, highlights included (for .cad/selection.png). Its label is in mm, like everything the agent gets. */
  capture(): string {
    const shown = this.units;
    const measuring = this.measurePicks;
    if (measuring) this.showPicks(null); // the picture is of the selection
    this.setUnits("mm");
    this.needsRender = true;
    this.renderFrame();
    const png = this.renderer.domElement.toDataURL("image/png");
    this.setUnits(shown);
    if (measuring) this.showPicks(measuring);
    return png;
  }

  /** The units on the measurement label. */
  setUnits(units: DisplayUnits) {
    if (units === this.units) return;
    this.units = units;
    if (this.measurement) this.refreshHighlights();
  }

  private visibleBodies(): [string, LoadedBody][] {
    return [...this.bodies.entries()].filter(([, b]) => b.root.visible);
  }

  private ndcAt(clientX: number, clientY: number): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  }

  /** World point (mm) to CSS pixels relative to the canvas. */
  private toScreen(v: THREE.Vector3, out: THREE.Vector2): THREE.Vector2 {
    const p = v.clone().project(this.camera);
    const { x: w, y: h } = this.renderer.getSize(new THREE.Vector2());
    return out.set(((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h);
  }

  /** First mesh hit along the ray through a screen point (NDC). */
  private castAt(ndc: THREE.Vector2): THREE.Intersection | undefined {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    return this.firstSeen(ray)?.hit;
  }

  /** Whether a world point is the first thing seen along its line of sight (not hidden by a face). */
  private isVisible(point: THREE.Vector3): boolean {
    if (this.cutAway(point)) return false;
    const ndc = point.clone().project(this.camera);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.camera);
    const hit = this.firstSeen(ray);
    if (!hit) return true;
    const along = point.clone().sub(ray.ray.origin).dot(ray.ray.direction);
    return hit.distance >= along - Math.max(0.05, along * 0.002);
  }

  /** What is under the cursor: an edge within a few pixels, else the face, else nothing. */
  private pickAt(clientX: number, clientY: number): Pick | null {
    const ndc = this.ndcAt(clientX, clientY);
    const hit = this.castAt(ndc);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const cursor = new THREE.Vector2(clientX - rect.left, clientY - rect.top);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const sa = new THREE.Vector2();
    const sb = new THREE.Vector2();
    let best: { pick: Pick; d: number } | null = null;
    for (const [name, body] of this.visibleBodies()) {
      if (!body.edges) continue;
      const { segs, segEdge } = body.edges;
      const move = this.moveOf(name);
      for (let i = 0; i < segEdge.length; i++) {
        a.fromArray(segs, i * 6).add(move);
        b.fromArray(segs, i * 6 + 3).add(move);
        if (!this.trimToCut(a, b)) continue;
        this.toScreen(a, sa);
        this.toScreen(b, sb);
        const t = segmentT(cursor, sa, sb);
        const d = cursor.distanceTo(sa.clone().lerp(sb, t));
        if (d > PICK_PX || (best && d >= best.d)) continue;
        const onEdge = a.clone().lerp(b, t);
        if (!this.isVisible(onEdge)) continue; // behind the model
        best = { pick: { body: name, kind: "edge", id: segEdge[i] }, d };
      }
    }
    if (best) return best.pick;
    if (!hit) return null;
    const mesh = hit.object as THREE.Mesh;
    const ids = mesh.geometry.getAttribute("_face_id");
    const body = mesh.userData.body as string;
    if (!ids || !hit.face || !this.bodies.get(body)?.topo) return null;
    return { body, kind: "face", id: Math.round(ids.getX(hit.face.a)) };
  }

  /** Box select: visible edges entirely inside the box; if there are none, visible faces. */
  private pickInBox(x0: number, y0: number, x1: number, y1: number): Pick[] {
    const [l, r, t, btm] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
    const rect = this.renderer.domElement.getBoundingClientRect();
    const inside = (v: THREE.Vector3) => {
      const s = this.toScreen(v, new THREE.Vector2());
      const x = s.x + rect.left;
      const y = s.y + rect.top;
      return x >= l && x <= r && y >= t && y <= btm;
    };
    const v = new THREE.Vector3();
    const edges: Pick[] = [];
    const faces: Pick[] = [];
    for (const [name, body] of this.visibleBodies()) {
      if (!body.topo) continue;
      const move = this.moveOf(name);
      for (const e of body.topo.edges) {
        if (e.points.every((p) => inside(v.fromArray(p).add(move))) && this.isVisible(v.fromArray(e.mid).add(move))) edges.push({ body: name, kind: "edge", id: e.id });
      }
      for (const f of body.topo.faces) {
        if (!f.point) continue;
        const [lo, hi] = f.bbox;
        const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]));
        if (corners.every((c) => inside(c.add(move))) && this.isVisible(v.fromArray(f.point).add(move))) faces.push({ body: name, kind: "face", id: f.id });
      }
    }
    return edges.length ? edges : faces;
  }

  private setPicks(next: Pick[]) {
    this.picks = next;
    this.showPicks(this.measurePicks);
    this.onSelectionChange?.(next, this.measuring ? this.measureOf(next) : this.measurement);
  }

  private setMeasurePicks(next: Pick[] | null) {
    this.showPicks(next);
    this.updateCursor();
    this.onMeasureChange?.(next, next && this.measurement);
  }

  /** Highlight and measure these measure-mode picks, or the selection if null. */
  private showPicks(measuring: Pick[] | null) {
    this.measurePicks = measuring;
    this.measurement = this.measureOf(measuring ?? this.picks);
    this.refreshHighlights();
  }

  /** Drop the picks that no longer apply, from the selection and from measure mode. */
  private keepPicks(keep: (p: Pick) => boolean) {
    if (this.measurePicks?.some((p) => !keep(p))) this.setMeasurePicks(this.measurePicks.filter(keep));
    if (this.picks.some((p) => !keep(p))) this.setPicks(this.picks.filter(keep));
    else this.refreshHighlights();
  }

  private updateCursor() {
    this.renderer.domElement.style.cursor = this.measuring ? "crosshair" : this.hover ? "pointer" : "";
  }

  private measureOf(picks: Pick[]): Measurement | null {
    const topos = new Map<string, Topo>();
    for (const [name, b] of this.bodies) if (b.topo) topos.set(name, b.topo);
    return measure(picks, topos, (body, id) => {
      for (const mesh of this.bodies.get(body)?.meshes ?? []) {
        const tris = faceTriangles(mesh, id, this.moveOf(body));
        if (tris) return tris;
      }
      return null;
    });
  }

  /**
   * The measurement: a dashed line between the two points and a label, both in front of the model.
   * In an exploded view the line follows the bodies; the label still says what it is as built.
   */
  private drawMeasurement(m: Measurement, picks: Pick[], w: number, h: number) {
    const [move, moveTo] = [picks[0], picks[picks.length - 1]].map((p) => this.moveOf(p?.body));
    if (m.from && m.to) {
      const from = new THREE.Vector3(...m.from).add(move);
      const to = new THREE.Vector3(...m.to).add(moveTo);
      const length = from.distanceTo(to);
      if (length > 1e-3) {
        const geo = new LineSegmentsGeometry().setPositions([...from.toArray(), ...to.toArray()]);
        const dash = length / 21; // starts and ends on a dash
        const under = new LineMaterial({ color: new THREE.Color(this.theme.panel), linewidth: 5, depthTest: false, transparent: true });
        const over = new LineMaterial({
          color: new THREE.Color(this.theme.text),
          linewidth: 2,
          depthTest: false,
          transparent: true,
          dashed: true,
          dashSize: dash,
          gapSize: dash,
        });
        for (const [i, mat] of [under, over].entries()) {
          mat.resolution.set(w, h);
          const line = new LineSegments2(geo, mat);
          line.computeLineDistances();
          line.renderOrder = 11 + i;
          this.highlightLayer.add(line);
        }
      }
    }
    const { texture, width, height } = measureTexture(measurementValue(m, this.units), this.theme);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, toneMapped: false }));
    sprite.position.set(...m.at).add(move.lerp(moveTo, 0.5));
    sprite.center.set(0.5, -0.35); // above the point, so it doesn't cover a short line
    sprite.renderOrder = 30;
    this.highlightLayer.add(sprite);
    this.measureLabel = { sprite, width, height };
  }

  /** Keep the label the same size on screen, in either projection. */
  private scaleMeasureLabel(viewHeight: number) {
    if (!this.measureLabel) return;
    const { sprite, width, height } = this.measureLabel;
    let mmHigh: number; // how much of the world the view shows, top to bottom, at the label
    if (this.camera === this.persp) {
      const ahead = this.camera.getWorldDirection(new THREE.Vector3());
      mmHigh = 2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * Math.max(0.1, sprite.position.clone().sub(this.camera.position).dot(ahead));
    } else mmHigh = (2 * this.orthoHalfHeight) / this.ortho.zoom;
    const px = mmHigh / viewHeight;
    sprite.scale.set(width * px, height * px, 1);
  }

  private refreshHighlights() {
    this.measureLabel = null;
    for (const c of [...this.highlightLayer.children]) {
      this.highlightLayer.remove(c);
      const o = c as THREE.Mesh;
      o.geometry?.dispose();
      if (c instanceof THREE.Sprite) c.material.map?.dispose();
      (o.material as THREE.Material | undefined)?.dispose();
    }
    const accent = new THREE.Color(this.theme.accent || "#7dd3c0");
    const { x: w, y: h } = this.renderer.getSize(new THREE.Vector2());
    const add = (p: Pick, strong: boolean) => {
      const body = this.bodies.get(p.body);
      if (!body?.root.visible || !body.topo) return;
      const move = this.moveOf(p.body);
      if (p.kind === "edge") {
        const e = body.topo.edges.find((x) => x.id === p.id);
        if (!e) return;
        const pos: number[] = [];
        for (let i = 0; i + 1 < e.points.length; i++) pos.push(...e.points[i], ...e.points[i + 1]);
        const geo = new LineSegmentsGeometry().setPositions(pos);
        const mat = new LineMaterial({ color: accent, linewidth: strong ? 4 : 3, transparent: !strong, opacity: strong ? 1 : 0.6, depthTest: false });
        mat.resolution.set(w, h);
        mat.clippingPlanes = this.clipping;
        const line = new LineSegments2(geo, mat);
        line.position.copy(move);
        line.renderOrder = 10;
        this.highlightLayer.add(line);
        return;
      }
      for (const mesh of body.meshes) {
        const geo = faceGeometry(mesh, p.id, move);
        if (!geo) continue;
        const mat = new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: strong ? 0.55 : 0.3,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
          clippingPlanes: this.clipping ?? undefined,
        });
        const overlay = new THREE.Mesh(geo, mat);
        overlay.position.copy(move);
        overlay.renderOrder = 5;
        this.highlightLayer.add(overlay);
      }
    };
    const picks = this.measurePicks ?? this.picks;
    for (const p of picks) add(p, true);
    if (this.hover && !picks.some((p) => samePick(p, this.hover!))) add(this.hover, false);
    if (this.measurement) this.drawMeasurement(this.measurement, picks, w, h);
    this.invalidate();
  }

  private onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    const box = (ev.ctrlKey || ev.metaKey) && !this.measuring;
    this.press = { x: ev.clientX, y: ev.clientY, box, moved: false };
    if (box) {
      this.controls.enabled = false; // the drag draws a box instead of panning
      this.boxEl = document.createElement("div");
      this.boxEl.className = "select-box";
      this.container.appendChild(this.boxEl);
      this.updateBox(ev.clientX, ev.clientY);
    }
  };

  private onPointerMove = (ev: PointerEvent) => {
    if (this.press) {
      if (Math.hypot(ev.clientX - this.press.x, ev.clientY - this.press.y) > CLICK_SLOP_PX) this.press.moved = true;
      if (this.press.box) this.updateBox(ev.clientX, ev.clientY);
      return;
    }
    if (ev.buttons) return; // rotating or panning
    const { clientX, clientY } = ev;
    cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = requestAnimationFrame(() => {
      const pick = this.pickAt(clientX, clientY);
      if (pick === this.hover || (pick && this.hover && samePick(pick, this.hover))) return;
      this.hover = pick;
      this.updateCursor();
      this.refreshHighlights();
    });
  };

  private onPointerLeave = () => {
    cancelAnimationFrame(this.hoverFrame);
    if (this.hover) {
      this.hover = null;
      this.updateCursor();
      this.refreshHighlights();
    }
  };

  private onPointerUp = (ev: PointerEvent) => {
    const press = this.press;
    this.press = null;
    if (!press || ev.button !== 0) return;
    if (press.box) {
      this.controls.enabled = true;
      this.boxEl?.remove();
      this.boxEl = null;
      if (!press.moved) return;
      const found = this.pickInBox(press.x, press.y, ev.clientX, ev.clientY);
      this.setPicks(ev.shiftKey ? mergePicks(this.picks, found) : found);
      return;
    }
    if (press.moved) return; // that was a rotate
    const pick = this.pickAt(ev.clientX, ev.clientY);
    if (this.measurePicks) {
      this.setMeasurePicks(nextMeasurePicks(this.measurePicks, pick, this.measurement));
    } else if (ev.shiftKey) {
      if (!pick) return;
      const has = this.picks.some((p) => samePick(p, pick));
      this.setPicks(has ? this.picks.filter((p) => !samePick(p, pick)) : [...this.picks, pick]);
    } else {
      this.setPicks(pick ? [pick] : []);
    }
  };

  private updateBox(x: number, y: number) {
    if (!this.press || !this.boxEl) return;
    const rect = this.container.getBoundingClientRect();
    const l = Math.min(this.press.x, x) - rect.left;
    const t = Math.min(this.press.y, y) - rect.top;
    Object.assign(this.boxEl.style, {
      left: `${l}px`,
      top: `${t}px`,
      width: `${Math.abs(x - this.press.x)}px`,
      height: `${Math.abs(y - this.press.y)}px`,
    });
  }

  /** Bounding box of the visible bodies in mm (world space), as drawn or as built, or null if nothing is shown. */
  private visibleBox(asBuilt = false): THREE.Box3 | null {
    const box = new THREE.Box3();
    for (const [name, b] of this.visibleBodies()) box.union(asBuilt ? b.box : b.box.clone().translate(this.moveOf(name)));
    return box.isEmpty() ? null : box;
  }

  // ---------------------------------------------------------------- camera

  get projection(): Projection {
    return this.camera === this.persp ? "perspective" : "orthographic";
  }

  private get target(): THREE.Vector3 {
    return this.controls.target;
  }

  /** Switch projection keeping the view direction, target and apparent size (no jump). */
  setProjection(p: Projection) {
    if (p === this.projection) return;
    const target = this.target.clone();
    const dir = this.camera.position.clone().sub(target).normalize();
    const quat = this.camera.quaternion.clone();
    const halfFov = THREE.MathUtils.degToRad(FOV / 2);
    if (p === "orthographic") {
      const dist = this.persp.position.distanceTo(target);
      this.orthoHalfHeight = dist * Math.tan(halfFov);
      this.ortho.zoom = 1;
      this.ortho.position.copy(target).addScaledVector(dir, Math.max(dist, this.sceneRadius() * 4));
      this.ortho.quaternion.copy(quat);
      this.camera = this.ortho;
    } else {
      const halfH = this.orthoHalfHeight / this.ortho.zoom;
      const dist = halfH / Math.tan(halfFov);
      this.persp.position.copy(target).addScaledVector(dir, dist);
      this.persp.quaternion.copy(quat);
      this.camera = this.persp;
    }
    this.updateProjection();
    this.makeControls(target);
    this.invalidate();
  }

  setControlsMode(mode: ControlsMode) {
    if (mode === this.controlsMode) return;
    this.controlsMode = mode;
    this.makeControls(this.target.clone());
  }

  setView(view: ViewName) {
    const target = this.target.clone();
    const dir = VIEW_DIRS[view];
    const dist = this.camera.position.distanceTo(target);
    this.camera.position.copy(target).addScaledVector(dir, dist);
    this.camera.up.copy(UP); // trackball mode may have rolled the camera
    this.camera.lookAt(target);
    this.fit();
  }

  /** Frame the visible bodies (or everything) without changing the view direction. */
  fit() {
    const box = this.visibleBox() ?? new THREE.Box3(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 50));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1) * 1.12;
    const dir = this.camera.position.clone().sub(this.target).normalize();
    const aspect = this.aspect();
    const halfFov = THREE.MathUtils.degToRad(FOV / 2);
    const halfFovMin = aspect < 1 ? Math.atan(Math.tan(halfFov) * aspect) : halfFov;
    this.target.copy(sphere.center);
    if (this.camera === this.persp) {
      this.persp.position.copy(sphere.center).addScaledVector(dir, r / Math.sin(halfFovMin));
    } else {
      this.orthoHalfHeight = aspect < 1 ? r / aspect : r;
      this.ortho.zoom = 1;
      this.ortho.position.copy(sphere.center).addScaledVector(dir, r * 4);
      this.updateProjection();
    }
    this.camera.lookAt(sphere.center);
    this.controls.update();
    this.invalidate();
  }

  setTheme(theme: ViewerTheme) {
    this.theme = theme;
    this.applyTheme();
  }

  invalidate() {
    this.needsRender = true;
  }

  // ---------------------------------------------------------------- internals

  private makeControls(target: THREE.Vector3) {
    this.controls?.dispose();
    const dom = this.renderer.domElement;
    if (this.controlsMode === "orbit") {
      const c = new OrbitControls(this.camera, dom);
      c.zoomToCursor = true;
      c.screenSpacePanning = true;
      c.enableDamping = false;
      c.zoomSpeed = 1.2;
      // Left rotates (Shift/Ctrl+left pans), middle and right pan, wheel zooms toward the cursor.
      c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
      this.controls = c;
    } else {
      const c = new TrackballControls(this.camera, dom);
      c.rotateSpeed = 3;
      c.zoomSpeed = 1.2;
      c.panSpeed = 0.9;
      c.staticMoving = true;
      c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
      this.controls = c;
    }
    this.controls.target.copy(target);
    this.controls.addEventListener("change", () => this.invalidate());
    this.controls.update();
    this.invalidate();
  }

  private aspect() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    return w / h;
  }

  private updateProjection() {
    const a = this.aspect();
    this.persp.aspect = a;
    this.persp.updateProjectionMatrix();
    this.ortho.left = -this.orthoHalfHeight * a;
    this.ortho.right = this.orthoHalfHeight * a;
    this.ortho.top = this.orthoHalfHeight;
    this.ortho.bottom = -this.orthoHalfHeight;
    this.ortho.updateProjectionMatrix();
  }

  private resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.updateProjection();
    if (this.controls instanceof TrackballControls) this.controls.handleResize();
    this.refreshHighlights(); // fat-line widths are in pixels and need the new size
    this.invalidate();
  }

  private sceneRadius() {
    const box = this.visibleBox();
    return box ? box.getBoundingSphere(new THREE.Sphere()).radius : 100;
  }

  private updateGrid() {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as THREE.Material).dispose();
    }
    const box = this.visibleBox(true); // the plate stays put when the bodies are pulled apart
    const size = box ? Math.max(box.max.x - box.min.x, box.max.y - box.min.y) : 100;
    const extent = Math.max(200, Math.ceil((size * 3) / 100) * 100);
    this.grid = new THREE.GridHelper(extent, extent / 10, this.theme.gridCenter, this.theme.grid);
    this.grid.rotation.x = Math.PI / 2; // GridHelper lies in XZ; CAD build plate is XY
    this.grid.position.z = box ? Math.min(0, box.min.z) - 0.01 : 0;
    this.scene.add(this.grid);
  }

  private applyTheme() {
    this.renderer.setClearColor(new THREE.Color(this.theme.background), 1);
    this.updateGrid();
    for (const { meshes, edges } of this.bodies.values()) {
      for (const m of meshes) {
        const color = (m.material as THREE.MeshStandardMaterial).color;
        const edgeColor = this.edgeColorFor("#" + color.getHexString());
        m.children.forEach((c) => c instanceof THREE.LineSegments && (c.material as THREE.LineBasicMaterial).color.set(edgeColor));
        if (edges) (edges.lines.material as THREE.LineBasicMaterial).color.set(edgeColor);
      }
    }
    this.refreshHighlights();
    this.invalidate();
  }

  private edgeColorFor(bodyColor: string): THREE.Color {
    // Edges a little darker than the body read as CAD edges on light and dark parts.
    const c = new THREE.Color(bodyColor);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    return new THREE.Color().setHSL(hsl.h, hsl.s * 0.6, hsl.l > 0.5 ? hsl.l * 0.55 : Math.max(0.04, hsl.l * 0.45));
  }

  private onDoubleClick = (ev: MouseEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = this.firstSeen(ray);
    if (!hit) return;
    // Glide so the clicked point becomes the orbit pivot at the centre of the view.
    const delta = hit.point.clone().sub(this.target);
    this.animation = {
      from: [this.target.clone(), this.camera.position.clone()],
      to: [hit.point.clone(), this.camera.position.clone().add(delta)],
      start: performance.now(),
    };
  };

  private loop = () => {
    this.frame = requestAnimationFrame(this.loop);
    if (this.animation) {
      const t = Math.min(1, (performance.now() - this.animation.start) / 220);
      const e = 1 - Math.pow(1 - t, 3);
      this.target.lerpVectors(this.animation.from[0], this.animation.to[0], e);
      this.camera.position.lerpVectors(this.animation.from[1], this.animation.to[1], e);
      if (t >= 1) this.animation = null;
      this.invalidate();
    }
    this.controls.update();
    this.renderFrame();
  };

  private renderFrame() {
    if (!this.needsRender) return;
    this.needsRender = false;
    this.headlight.position.copy(this.camera.position);
    this.headlight.target.position.copy(this.target);
    // setViewport/setScissor take CSS pixels; three applies the device pixel ratio itself.
    const { x: w, y: h } = this.renderer.getSize(new THREE.Vector2());
    this.scaleMeasureLabel(h);
    this.renderer.setViewport(0, 0, w, h);
    this.renderer.setScissorTest(false);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.gizmo.render(this.renderer, this.camera, this.target, w);
  }
}

function mergePicks(a: Pick[], b: Pick[]) {
  return [...a, ...b.filter((p) => !a.some((q) => samePick(p, q)))];
}

/** Position (0..1) along segment ab of the point nearest to p. */
function segmentT(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
  const ab = b.clone().sub(a);
  const len2 = ab.lengthSq();
  return len2 ? THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / len2, 0, 1) : 0;
}

/** CAD edges from cadkit's topology as one LineSegments object, in world mm. */
function buildEdges(topo: Topo, material: THREE.LineBasicMaterial) {
  const pos: number[] = [];
  const segEdge: number[] = [];
  for (const e of topo.edges) {
    for (let i = 0; i + 1 < e.points.length; i++) {
      pos.push(...e.points[i], ...e.points[i + 1]);
      segEdge.push(e.id);
    }
  }
  const segs = new Float32Array(pos);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(segs, 3));
  return { lines: new THREE.LineSegments(geo, material), segs, segEdge: Int32Array.from(segEdge) };
}

/** The triangles of one B-rep face (by cadkit's _FACE_ID vertex attribute), in world mm as built: `move` is where the body is drawn. */
function faceTriangles(mesh: THREE.Mesh, faceId: number, move: THREE.Vector3): number[] | null {
  const g = mesh.geometry;
  const ids = g.getAttribute("_face_id");
  const posAttr = g.getAttribute("position");
  const index = g.getIndex();
  if (!ids || !posAttr || !index) return null;
  mesh.updateWorldMatrix(true, false);
  const out: number[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < index.count; i += 3) {
    if (Math.round(ids.getX(index.getX(i))) !== faceId) continue;
    for (let k = 0; k < 3; k++) {
      v.fromBufferAttribute(posAttr, index.getX(i + k)).applyMatrix4(mesh.matrixWorld).sub(move);
      out.push(v.x, v.y, v.z);
    }
  }
  return out.length ? out : null;
}

function faceGeometry(mesh: THREE.Mesh, faceId: number, move: THREE.Vector3): THREE.BufferGeometry | null {
  const out = faceTriangles(mesh, faceId, move);
  if (!out) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  return geo;
}

/** The measurement label: text on a rounded panel in the theme's colours. Sizes are CSS px. */
function measureTexture(text: string, theme: ViewerTheme) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  const font = "600 13px Inter, system-ui, sans-serif";
  g.font = font;
  const width = Math.ceil(g.measureText(text).width) + 18;
  const height = 26;
  const sharp = 2 * Math.min(window.devicePixelRatio || 1, 2);
  c.width = width * sharp;
  c.height = height * sharp;
  g.scale(sharp, sharp);
  g.beginPath();
  g.roundRect(1, 1, width - 2, height - 2, 6);
  g.fillStyle = theme.panel;
  g.fill();
  g.lineWidth = 1.5;
  g.strokeStyle = theme.accent;
  g.stroke();
  g.font = font;
  g.fillStyle = theme.text;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, width / 2, height / 2 + 1);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, width, height };
}

/** Small XYZ axis indicator in the bottom-right corner that turns with the view. */
class Gizmo {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);

  constructor() {
    const axes: [THREE.Vector3, string, string][] = [
      [new THREE.Vector3(1, 0, 0), "#F87171", "X"],
      [new THREE.Vector3(0, 1, 0), "#34D399", "Y"],
      [new THREE.Vector3(0, 0, 1), "#60A5FA", "Z"],
    ];
    for (const [dir, color, label] of axes) {
      this.scene.add(new THREE.ArrowHelper(dir, new THREE.Vector3(), 1, color, 0.28, 0.16));
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(label, color), depthTest: false }));
      sprite.position.copy(dir).multiplyScalar(1.35);
      sprite.scale.setScalar(0.5);
      this.scene.add(sprite);
    }
    this.camera.up.copy(UP);
  }

  render(renderer: THREE.WebGLRenderer, main: THREE.Camera, target: THREE.Vector3, w: number) {
    const size = 96; // CSS pixels
    this.camera.position.copy(main.position).sub(target).setLength(4);
    this.camera.quaternion.copy(main.quaternion);
    renderer.setViewport(w - size - 8, 8, size, size);
    renderer.setScissor(w - size - 8, 8, size, size);
    renderer.setScissorTest(true);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
  }
}

const markerTextures = new Map<string, THREE.Texture>();

/** A round marker: red for errors, amber for warnings, with a white ring so it reads on any part. */
function markerTexture(severity: "error" | "warning"): THREE.Texture {
  const cached = markerTextures.get(severity);
  if (cached) return cached;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.beginPath();
  g.arc(32, 32, 26, 0, Math.PI * 2);
  g.fillStyle = severity === "error" ? "#ef4444" : "#f59e0b";
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = "#ffffff";
  g.stroke();
  g.fillStyle = "#ffffff";
  g.font = "700 34px Inter, system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("!", 32, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  markerTextures.set(severity, t);
  return t;
}

function labelTexture(text: string, color: string): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = color;
  g.font = "600 44px Inter, system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 32, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
