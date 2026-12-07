// 3D plots in a reply: the page part. plot3d.ts reads the block and makes the geometry; this file puts
// it on screen with three.js (bundled in assets/vendor/three.min.js, loaded the first time a plot shows).
// Plain script: loaded by index.html after md.ts and draw.ts (uses add, icon, COPY_ICON, DRAW_COLORS).
//
// Each plot is a figure with a stage (the WebGL picture and its labels), a bar (Reset, Copy), sliders
// for its params, a legend, and the list of items that could not be drawn. Drag turns the plot,
// right-drag or Shift-drag moves it; the wheel zooms only once the plot has focus (click it), so the
// chat still scrolls. A browser allows only a few WebGL views at once: at most PLOT_MAX_LIVE plots
// keep one; the others show a still picture of themselves until they come into view again.
declare const THREE: any;

const PLOT_MAX_LIVE = 6;
const PLOT_LIB = 'assets/vendor/three.min.js';
const RESET_ICON = ['M3.2 6.2A5 5 0 1 1 3 8.5', 'M3 2.8v3.6h3.6'];
const PLAY_ICON = ['M5 3.5v9l7-4.5z'];
const PAUSE_ICON = ['M5.5 3.5v9', 'M10.5 3.5v9'];
const PLOT_RAMP = ['blue', 'teal', 'green', 'warn', 'orange'];

let plotLib: Promise<void> | null = null;
function plotLoadLib(): Promise<void> {
  if (typeof THREE !== 'undefined') return Promise.resolve();
  return (plotLib ??= new Promise<void>((ok, fail) => {
    const s = document.createElement('script');
    s.src = PLOT_LIB;
    s.onload = () => ok();
    s.onerror = () => {
      plotLib = null;
      fail(new Error('three.js did not load'));
    };
    document.head.appendChild(s);
  }));
}

/** Text with $...$ parts drawn by KaTeX (as in replies); the rest as plain text. */
function plotSetText(el: HTMLElement, text: string): void {
  el.replaceChildren();
  text.split(/(\$[^$]+\$)/).forEach((part) => {
    if (!part) return;
    if (part.length > 2 && part.startsWith('$') && part.endsWith('$') && typeof katex !== 'undefined') {
      const span = el.appendChild(document.createElement('span'));
      try {
        katex.render(part.slice(1, -1), span, { throwOnError: false, displayMode: false });
      } catch {
        span.textContent = part;
      }
    } else el.appendChild(document.createTextNode(part));
  });
}

const plotFmt = (v: number) => {
  const r = +v.toPrecision(4);
  return Math.abs(r) < 1e-10 ? '0' : String(r);
};

interface PlotLive {
  renderer: any;
  labels: any;
  scene: any;
  camera: any;
  controls: any;
  group: any | null;
  ro: ResizeObserver;
  raf: number;
  lineMats: any[];
}

const plotAll = new Set<PlotFigure>();
const plotClaimed = new Set<PlotFigure>();
let plotSweepSoon = 0;
let plotWatch: IntersectionObserver | null = null;

class PlotFigure {
  fig: HTMLElement;
  stage: HTMLElement;
  wait: HTMLElement;
  pic: HTMLImageElement;
  sliders: HTMLElement;
  legend: HTMLElement;
  errs: HTMLElement;
  probe: HTMLElement;
  pv: number[];
  box: PlotBox | null = null;
  live: PlotLive | null = null;
  cam: { pos: number[]; target: number[] } | null = null;
  visible = false;
  lastSeen = 0;
  palette = '';
  playing: number | null = null; // the slider being played
  playRaf = 0;
  pending = false; // a slider moved: rebuild on the next frame

  constructor(readonly src: string, readonly plot: ParsedPlot, private o: MdOptions) {
    this.pv = plot.params.map((p) => p.value);
    this.fig = document.createElement('figure');
    this.fig.className = 'plot3d';
    this.stage = add(this.fig, 'div', 'plotstage');
    this.stage.tabIndex = 0;
    this.stage.setAttribute('role', 'img');
    this.stage.setAttribute('aria-label', plot.title || '3D plot');
    this.wait = add(this.stage, 'div', 'plotwait');
    this.wait.textContent = '3D plot';
    this.pic = add(this.stage, 'img', 'plotpic') as HTMLImageElement;
    this.pic.alt = '';
    this.pic.hidden = true;
    this.probe = add(this.fig, 'span', 'plotprobe');

    const bar = add(this.fig, 'div', 'drawbar plotbar');
    const button = (label: string, tip: string, paths: string[], click: (b: HTMLElement) => void) => {
      const b = add(bar, 'button', 'drawbtn');
      icon(b, paths, 13);
      add(b, 'span').textContent = label;
      b.title = tip;
      b.addEventListener('click', () => click(b));
    };
    button('Reset', 'Put the view back where it started', RESET_ICON, () => this.resetView());
    button('Copy', 'Copy the plot block', COPY_ICON, (b) => {
      this.o.copy('```plot3d\n' + this.src.trim() + '\n```\n');
      b.lastElementChild!.textContent = 'Copied';
      setTimeout(() => (b.lastElementChild!.textContent = 'Copy'), 1500);
    });

    if (plot.title) plotSetText(add(this.fig, 'figcaption', 'plottitle'), plot.title);
    this.sliders = add(this.fig, 'div', 'plotparams');
    plot.params.forEach((p, i) => this.slider(p, i));
    this.legend = add(this.fig, 'div', 'plotlegend');
    this.errs = add(this.fig, 'div', 'ploterr');
    this.showErrors(plot.errors);

    // focus: the wheel zooms the plot (and a pinch), Esc gives the wheel back to the chat
    this.stage.addEventListener('pointerdown', () => this.stage.focus({ preventScroll: true }));
    this.stage.addEventListener('focus', () => {
      this.fig.classList.add('active');
      if (this.live) this.live.controls.enableZoom = true;
    });
    this.stage.addEventListener('blur', () => {
      this.fig.classList.remove('active');
      if (this.live) this.live.controls.enableZoom = false;
    });
    this.stage.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.stage.blur();
    });
    plotAll.add(this);
    (plotWatch ??= new IntersectionObserver(plotSeen, { rootMargin: '300px 0px' })).observe(this.fig);
  }

  private slider(p: PlotParam, i: number): void {
    const row = add(this.sliders, 'label', 'plotparam');
    const greek = ['alpha', 'beta', 'gamma', 'delta', 'lambda', 'mu', 'omega', 'sigma', 'kappa'].includes(p.name);
    plotSetText(add(row, 'span', 'plotpname'), p.name.length === 1 ? `$${p.name}$` : greek ? `$\\${p.name}$` : p.name);
    const input = add(row, 'input') as HTMLInputElement;
    input.type = 'range';
    input.min = String(p.min);
    input.max = String(p.max);
    input.step = String(p.step);
    input.value = String(p.value);
    const out = add(row, 'span', 'plotpval');
    out.textContent = plotFmt(p.value);
    input.addEventListener('input', () => {
      this.pv[i] = Number(input.value);
      out.textContent = plotFmt(this.pv[i]);
      this.soon();
    });
    const play = add(row, 'button', 'plotplay') as HTMLButtonElement;
    play.type = 'button';
    play.title = `Play ${p.name}`;
    icon(play, PLAY_ICON, 12);
    play.addEventListener('click', (e) => {
      e.preventDefault();
      if (this.playing === i) return this.stopPlay();
      this.stopPlay();
      this.playing = i;
      play.replaceChildren();
      icon(play, PAUSE_ICON, 12);
      let last = performance.now();
      const step = (now: number) => {
        if (this.playing !== i || !this.fig.isConnected) return this.stopPlay();
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        let v = this.pv[i] + ((p.max - p.min) / 5) * dt; // the whole range in 5 s
        if (v > p.max) v = p.min;
        this.pv[i] = v;
        input.value = String(v);
        out.textContent = plotFmt(v);
        this.soon();
        this.playRaf = requestAnimationFrame(step);
      };
      this.playRaf = requestAnimationFrame(step);
    });
  }

  private stopPlay(): void {
    cancelAnimationFrame(this.playRaf);
    this.playing = null;
    this.sliders.querySelectorAll('.plotplay').forEach((b) => {
      b.replaceChildren();
      icon(b, PLAY_ICON, 12);
    });
  }

  private showErrors(list: string[]): void {
    this.errs.replaceChildren();
    for (const e of list.slice(0, 8)) add(this.errs, 'div').textContent = `Not drawn: ${e}`;
    if (list.length > 8) add(this.errs, 'div').textContent = `and ${list.length - 8} more`;
  }

  /** A slider moved: rebuild once on the next frame. */
  private soon(): void {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.live) {
        this.build();
        this.draw();
      } else this.pic.hidden = true; // the still picture is out of date
    });
  }

  // ---- colors: the app's own, read off the page, so a plot follows light/dark and the accent ----
  private color(name: string): string {
    const v = Object.hasOwn(DRAW_COLORS, name) ? DRAW_COLORS[name] : '--text-1';
    this.probe.style.color = `var(${v})`;
    return getComputedStyle(this.probe).color;
  }
  paletteKey(): string {
    return [...PLOT_COLOR_NAMES, 'border'].map((n) => this.color(n)).join('|');
  }

  // ---- the WebGL view ----
  async wake(): Promise<void> {
    this.lastSeen = performance.now();
    if (this.live) return;
    try {
      await plotLoadLib();
    } catch {
      this.wait.textContent = '3D plot (the 3D library did not load)';
      return;
    }
    if (this.live || !this.visible || !this.fig.isConnected) return;
    const lives = [...plotAll].filter((p) => p.live);
    if (lives.length >= PLOT_MAX_LIVE) {
      const out = lives.filter((p) => !p.visible).sort((a, b) => a.lastSeen - b.lastSeen)[0] ?? lives.sort((a, b) => a.lastSeen - b.lastSeen)[0];
      out.sleep();
    }
    let renderer: any;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      this.wait.textContent = '3D plot (WebGL is not available)';
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.localClippingEnabled = true;
    renderer.domElement.className = 'plotgl';
    this.stage.appendChild(renderer.domElement);
    const labels = new THREE.CSS2DRenderer();
    labels.domElement.className = 'plotlabels';
    this.stage.appendChild(labels.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 4 / 3, 0.01, 100);
    camera.up.set(0, 0, 1);
    scene.add(camera);
    scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(0.6, 0.8, 1.2);
    camera.add(sun); // a light from the viewer's side: the side you look at is always lit
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;
    controls.enableZoom = document.activeElement === this.stage;
    controls.zoomSpeed = 0.8;
    controls.addEventListener('change', () => this.kick());
    const ro = new ResizeObserver(() => this.resize());
    this.live = { renderer, labels, scene, camera, controls, group: null, ro, raf: 0, lineMats: [] };
    ro.observe(this.stage);
    this.palette = this.paletteKey();
    this.build();
    if (this.cam) {
      camera.position.fromArray(this.cam.pos);
      controls.target.fromArray(this.cam.target);
    } else this.resetView();
    this.resize();
    this.wait.hidden = true;
    this.pic.hidden = true;
  }

  /** Give the WebGL view back; a still picture of the plot stays in its place. */
  sleep(): void {
    const L = this.live;
    if (!L) return;
    this.stopPlay();
    try {
      this.draw();
      this.pic.src = L.renderer.domElement.toDataURL('image/png');
      this.pic.hidden = false;
    } catch {
      this.wait.hidden = false;
    }
    this.cam = { pos: L.camera.position.toArray(), target: L.controls.target.toArray() };
    cancelAnimationFrame(L.raf);
    L.ro.disconnect();
    L.controls.dispose();
    this.clearGroup();
    L.renderer.dispose();
    L.renderer.forceContextLoss();
    L.renderer.domElement.remove();
    L.labels.domElement.remove();
    this.live = null;
  }

  /** Gone from the page for good. */
  drop(): void {
    this.sleep();
    plotWatch?.unobserve(this.fig);
    plotAll.delete(this);
  }

  private resize(): void {
    const L = this.live;
    if (!L) return;
    const w = Math.max(1, this.stage.clientWidth), h = Math.max(1, this.stage.clientHeight);
    L.renderer.setSize(w, h, false);
    L.labels.setSize(w, h);
    L.camera.aspect = w / h;
    L.camera.updateProjectionMatrix();
    for (const m of L.lineMats) m.resolution.set(w, h);
    this.draw();
  }

  private kick(): void {
    const L = this.live;
    if (!L || L.raf) return;
    L.raf = requestAnimationFrame(() => {
      L.raf = 0;
      const moved = L.controls.update();
      this.draw();
      if (moved) this.kick();
    });
  }

  redraw(): void {
    this.draw();
  }

  private draw(): void {
    const L = this.live;
    if (!L) return;
    L.renderer.render(L.scene, L.camera);
    L.labels.render(L.scene, L.camera);
  }

  resetView(): void {
    const L = this.live;
    if (!L || !this.box) return;
    const h = this.half();
    const R = Math.hypot(h[0], h[1], h[2]);
    const dir = new THREE.Vector3(1, 0.75, 0.6).normalize(); // x toward you, y to the right, z up
    const dist = (R / Math.sin(((L.camera.fov / 2) * Math.PI) / 180)) * 1.02;
    L.camera.position.copy(dir.multiplyScalar(dist));
    L.controls.target.set(0, 0, 0);
    L.controls.minDistance = R * 0.3;
    L.controls.maxDistance = R * 8;
    L.controls.update();
    this.draw();
  }

  // ---- data -> world: the box is centred at 0 and scaled to about 2 across ----
  private scale(): number[] {
    const b = this.box!;
    const span = [b.x, b.y, b.z].map((r) => r[1] - r[0]);
    const big = Math.max(...span);
    // auto: true shape when the sides are close (a sphere stays round), else a cube (a tall z = x^2 - y^2 stays readable)
    const equal = this.plot.aspect === 'equal' || (this.plot.aspect === 'auto' && big / Math.min(...span) <= 1.6);
    return span.map((s) => 2 / (equal ? big : s));
  }
  private half(): number[] {
    const b = this.box!;
    const s = this.scale();
    return [b.x, b.y, b.z].map((r, a) => ((r[1] - r[0]) / 2) * s[a]);
  }

  private clearGroup(): void {
    const L = this.live;
    if (!L?.group) return;
    L.scene.remove(L.group);
    L.group.traverse((o: any) => {
      o.geometry?.dispose?.();
      const m = o.material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else m?.dispose?.();
    });
    L.group = null;
    L.lineMats = [];
  }

  /** Make the scene from the plot (again: after a slider moved, or the colors changed). */
  build(): void {
    const L = this.live;
    if (!L) return;
    const res = buildPlot(this.plot, this.pv, this.box ?? undefined);
    this.box = res.box;
    this.showErrors([...this.plot.errors, ...res.errors]);
    this.legend.replaceChildren();
    for (const l of res.legend) {
      const chip = add(this.legend, 'span', 'plotchip');
      add(chip, 'span', 'plotswatch').style.background = `var(${DRAW_COLORS[l.color]})`;
      plotSetText(add(chip, 'span'), l.label);
    }
    this.clearGroup();
    const g = new THREE.Group();
    L.group = g;
    L.scene.add(g);
    const b = this.box;
    const c = [b.x, b.y, b.z].map((r) => (r[0] + r[1]) / 2);
    const s = this.scale();
    const h = this.half();
    const W = (p: number[], k = 0) => new THREE.Vector3((p[k] - c[0]) * s[0], (p[k + 1] - c[1]) * s[1], (p[k + 2] - c[2]) * s[2]);
    const world = (pos: number[]) => {
      const out = new Float32Array(pos.length);
      for (let i = 0; i < pos.length; i++) out[i] = (pos[i] - c[i % 3]) * s[i % 3];
      return out;
    };
    const eps = 1e-3;
    const clip = [
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), h[0] + eps), new THREE.Plane(new THREE.Vector3(1, 0, 0), h[0] + eps),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), h[1] + eps), new THREE.Plane(new THREE.Vector3(0, 1, 0), h[1] + eps),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), h[2] + eps), new THREE.Plane(new THREE.Vector3(0, 0, 1), h[2] + eps),
    ];
    const col = (name: string) => new THREE.Color(this.color(name));
    const ramp = PLOT_RAMP.map(col);
    const rampAt = (t: number) => {
      const x = Math.max(0, Math.min(1, t)) * (ramp.length - 1);
      const i = Math.min(ramp.length - 2, Math.floor(x));
      return ramp[i].clone().lerp(ramp[i + 1], x - i);
    };
    const lineMat = (color: any, width: number, opts: Record<string, unknown> = {}) => {
      const m = new THREE.LineMaterial({ color, linewidth: width, clippingPlanes: clip, ...opts });
      m.resolution.set(this.stage.clientWidth || 600, this.stage.clientHeight || 450);
      L.lineMats.push(m);
      return m;
    };
    const label = (at: any, text: string, color: string, cls = 'plotlabel') => {
      const div = document.createElement('div');
      div.className = cls;
      div.style.color = `var(${Object.hasOwn(DRAW_COLORS, color) ? DRAW_COLORS[color] : '--text-1'})`;
      plotSetText(div, text);
      const o = new THREE.CSS2DObject(div);
      o.position.copy(at);
      g.add(o);
    };

    // ---- the frame: box edges, floor grid, axes through the origin, tick numbers ----
    const axes = this.plot.axes;
    const frameCol = col('border');
    if (axes === 'both' || axes === 'box') {
      const e: number[] = [];
      // the 12 edges: along each axis, at the four corners of the other two
      for (let a = 0; a < 3; a++) {
        const o1 = (a + 1) % 3, o2 = (a + 2) % 3;
        for (const s1 of [-1, 1])
          for (const s2 of [-1, 1]) {
            const p = [0, 0, 0], q = [0, 0, 0];
            p[a] = -h[a];
            q[a] = h[a];
            p[o1] = q[o1] = s1 * h[o1];
            p[o2] = q[o2] = s2 * h[o2];
            e.push(...p, ...q);
          }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(e, 3));
      g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: frameCol, transparent: true, opacity: 0.9 })));
      // floor grid at z = 0 when it is in the box, else on the floor
      const zf = b.z[0] <= 0 && b.z[1] >= 0 ? (0 - c[2]) * s[2] : -h[2];
      const gl: number[] = [];
      for (const t of plotTicks(b.x)) gl.push((t - c[0]) * s[0], -h[1], zf, (t - c[0]) * s[0], h[1], zf);
      for (const t of plotTicks(b.y)) gl.push(-h[0], (t - c[1]) * s[1], zf, h[0], (t - c[1]) * s[1], zf);
      const gg = new THREE.BufferGeometry();
      gg.setAttribute('position', new THREE.Float32BufferAttribute(gl, 3));
      g.add(new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ color: frameCol, transparent: true, opacity: 0.45 })));
      // tick numbers on the front edges (the view starts looking from +x, +y)
      const off = 0.09;
      for (const t of plotTicks(b.x)) label(new THREE.Vector3((t - c[0]) * s[0], h[1] + off, -h[2]), plotFmt(t), 'muted', 'plottick');
      for (const t of plotTicks(b.y)) label(new THREE.Vector3(h[0] + off, (t - c[1]) * s[1], -h[2]), plotFmt(t), 'muted', 'plottick');
      for (const t of plotTicks(b.z)) label(new THREE.Vector3(h[0] + off * 0.7, -h[1] - off * 0.7, (t - c[2]) * s[2]), plotFmt(t), 'muted', 'plottick');
      label(new THREE.Vector3(0, h[1] + off * 3, -h[2] - off), 'x', 'muted', 'plotaxisname');
      label(new THREE.Vector3(h[0] + off * 3, 0, -h[2] - off), 'y', 'muted', 'plotaxisname');
      label(new THREE.Vector3(h[0] + off * 2, -h[1] - off * 2, 0), 'z', 'muted', 'plotaxisname');
    }
    if (axes === 'both' || axes === 'origin') {
      const r = [b.x, b.y, b.z];
      for (let a = 0; a < 3; a++) {
        const o1 = (a + 1) % 3, o2 = (a + 2) % 3;
        if (r[o1][0] > 0 || r[o1][1] < 0 || r[o2][0] > 0 || r[o2][1] < 0) continue; // the axis is not in the box
        const p = [0, 0, 0], q = [0, 0, 0];
        p[a] = r[a][0];
        q[a] = r[a][1];
        const A = W(p), B = W(q);
        const geo = new THREE.LineGeometry();
        geo.setPositions([A.x, A.y, A.z, B.x, B.y, B.z]);
        g.add(new THREE.Line2(geo, lineMat(col('muted'), 1.6, { clippingPlanes: [] })));
        if (r[a][1] > 0) label(B.clone().add(B.clone().sub(A).normalize().multiplyScalar(0.07)), ['x', 'y', 'z'][a], 'text', 'plotaxisname origin');
      }
    }

    // ---- the items ----
    const shaft = new THREE.CylinderGeometry(1, 1, 1, 12).translate(0, 0.5, 0);
    const head = new THREE.ConeGeometry(1, 1, 18).translate(0, 0.5, 0);
    const ball = new THREE.SphereGeometry(1, 20, 14);
    const up = new THREE.Vector3(0, 1, 0);
    for (const ob of res.objs) {
      if (ob.kind === 'mesh') {
        if (!ob.idx.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(world(ob.pos), 3));
        geo.setIndex(ob.idx);
        geo.computeVertexNormals();
        if (ob.height) {
          const cols = new Float32Array(ob.pos.length);
          for (let i = 0; i < ob.pos.length; i += 3) {
            const cc = rampAt((ob.pos[i + 2] - b.z[0]) / (b.z[1] - b.z[0]));
            cols[i] = cc.r;
            cols[i + 1] = cc.g;
            cols[i + 2] = cc.b;
          }
          geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        }
        const see = ob.opacity < 0.99;
        g.add(
          new THREE.Mesh(
            geo,
            new THREE.MeshPhongMaterial({
              color: ob.height ? 0xffffff : col(ob.color), vertexColors: !!ob.height, side: THREE.DoubleSide, shininess: 30, specular: 0x1a1a1a,
              transparent: see, opacity: ob.opacity, depthWrite: !see, clippingPlanes: clip, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
            }),
          ),
        );
        if (ob.wire?.length) {
          const wg = new THREE.BufferGeometry();
          wg.setAttribute('position', new THREE.BufferAttribute(world(ob.wire), 3));
          g.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: col('text'), transparent: true, opacity: 0.16, clippingPlanes: clip, depthWrite: false })));
        }
      } else if (ob.kind === 'segs') {
        if (!ob.pos.length) continue;
        const geo = new THREE.LineSegmentsGeometry();
        geo.setPositions(world(ob.pos));
        let mat;
        if (ob.values?.length) {
          const lo = Math.min(...ob.values), hi = Math.max(...ob.values);
          const cols: number[] = [];
          for (const v of ob.values) {
            const cc = rampAt(hi > lo ? (v - lo) / (hi - lo) : 0.5);
            cols.push(cc.r, cc.g, cc.b, cc.r, cc.g, cc.b);
          }
          geo.setColors(cols);
          mat = lineMat(0xffffff, ob.width, { vertexColors: true });
        } else mat = lineMat(col(ob.color), ob.width);
        g.add(new THREE.LineSegments2(geo, mat));
      } else if (ob.kind === 'strip') {
        // one line per unbroken run of points (a pole breaks the curve)
        let run: number[] = [];
        const flush = () => {
          if (run.length >= 6) {
            const geo = new THREE.LineGeometry();
            geo.setPositions(world(run));
            const line = new THREE.Line2(geo, lineMat(col(ob.color), ob.width, ob.dashed ? { dashed: true, dashSize: 0.06, gapSize: 0.04 } : {}));
            if (ob.dashed) line.computeLineDistances();
            g.add(line);
          }
          run = [];
        };
        for (let i = 0; i + 2 < ob.pos.length; i += 3) {
          const p = ob.pos.slice(i, i + 3);
          if (p.every(Number.isFinite)) run.push(...p);
          else flush();
        }
        flush();
      } else if (ob.kind === 'arrows') {
        const n = ob.pos.length / 6;
        if (!n) continue;
        const mat = new THREE.MeshPhongMaterial({ color: ob.mags ? 0xffffff : col(ob.color), shininess: 40 });
        const shafts = new THREE.InstancedMesh(shaft, mat, n), heads = new THREE.InstancedMesh(head, mat, n);
        const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3();
        const lo = ob.mags ? Math.min(...ob.mags) : 0, hi = ob.mags ? Math.max(...ob.mags) : 1;
        for (let k = 0; k < n; k++) {
          const A = W(ob.pos, 6 * k), B = W(ob.pos, 6 * k + 3);
          const d = B.clone().sub(A);
          const len = d.length();
          if (!(len > 1e-9)) {
            M.makeScale(0, 0, 0);
            shafts.setMatrixAt(k, M);
            heads.setMatrixAt(k, M);
            continue;
          }
          d.divideScalar(len);
          Q.setFromUnitVectors(up, d);
          const hl = ob.thin ? Math.min(len * 0.4, 0.07) : Math.min(len * 0.35, 0.11);
          const hr = ob.thin ? hl * 0.38 : Math.min(0.042, hl * 0.42);
          const sr = ob.thin ? hr * 0.36 : 0.013;
          M.compose(A, Q, S.set(sr, len - hl, sr));
          shafts.setMatrixAt(k, M);
          M.compose(A.clone().addScaledVector(d, len - hl), Q, S.set(hr, hl, hr));
          heads.setMatrixAt(k, M);
          if (ob.mags) {
            const cc = rampAt(hi > lo ? (ob.mags[k] - lo) / (hi - lo) : 0.5);
            shafts.setColorAt(k, cc);
            heads.setColorAt(k, cc);
          }
        }
        g.add(shafts, heads);
      } else if (ob.kind === 'points') {
        const n = ob.pos.length / 3;
        const dots = new THREE.InstancedMesh(ball, new THREE.MeshPhongMaterial({ color: col(ob.color), shininess: 60 }), n);
        const M = new THREE.Matrix4();
        for (let k = 0; k < n; k++) {
          const P = W(ob.pos, 3 * k);
          M.makeScale(0.032, 0.032, 0.032).setPosition(P);
          dots.setMatrixAt(k, M);
        }
        g.add(dots);
      } else if (ob.kind === 'label') {
        const P = W(ob.at);
        label(P.add(new THREE.Vector3(0, 0, 0.07)), ob.text, ob.color);
      }
    }
  }
}

function plotSeen(entries: IntersectionObserverEntry[]): void {
  for (const e of entries) {
    const f = [...plotAll].find((p) => p.fig === e.target);
    if (!f) continue;
    f.visible = e.isIntersecting;
    if (f.visible) void f.wake();
  }
}

/** After the chat is drawn: plots that did not come back are gone (their WebGL view is given back). */
function plotSweep(): void {
  plotSweepSoon = 0;
  plotClaimed.clear();
  for (const f of [...plotAll]) if (!f.fig.isConnected) f.drop();
}

/** A focused plot zooms with the wheel and a pinch (renderer.ts asks before it takes a pinch). */
function plotTakesWheel(e: WheelEvent): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && el.classList.contains('plotstage') && e.target instanceof Node && el.contains(e.target);
}

/** A ```plot3d block in a reply. Returns false if it is not a plot (it then shows as code). The chat is
 *  drawn again on every change, so a plot with the same text is moved into the new place, not made again:
 *  it keeps its view, its sliders and its WebGL view. */
function plotBlock(parent: HTMLElement, src: string, o: MdOptions): boolean {
  let f = [...plotAll].find((p) => p.src === src && !p.fig.isConnected && !plotClaimed.has(p));
  if (!f) {
    const plot = parsePlot(src);
    if (!plot || !plot.items.length) return false;
    f = new PlotFigure(src, plot, o);
  }
  plotClaimed.add(f);
  parent.appendChild(f.fig);
  if (f.live && f.fig.isConnected && f.palette !== f.paletteKey()) {
    // the theme or the accent changed (colors are read off the page, so only once it is in it)
    f.palette = f.paletteKey();
    f.build();
    requestAnimationFrame(() => f!.redraw());
  }
  if (!plotSweepSoon) plotSweepSoon = window.setTimeout(plotSweep, 0);
  return true;
}
