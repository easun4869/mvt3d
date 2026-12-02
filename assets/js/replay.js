// MVT-3D — 3D replay viewer
// Plays back real tracking output (skeletons + global IDs) reconstructed from a test recording.
// Data format: see data/replay.json → "layout". World coordinates are mm, Z up, floor z = 0.
import * as THREE from '../vendor/three/three.module.min.js';
import { OrbitControls } from '../vendor/three/OrbitControls.js';

const NAN16 = -32768;
const MAX_PEOPLE = 32;
const MISSED_MAX = 4;          // same as the visualiser: hide people not seen for > 4 frames
const TRAIL_FRAMES = 45;       // 3 s at 15 Hz
const ALARM = '#e0554b';
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// UI strings follow <html lang>. Static labels (buttons, hint) live in the HTML; these are the ones built at runtime.
const STR = {
  ja: {
    play: '再生', stop: '停止', stopLabel: '再生を停止',
    jump: (t, a, b) => `${t} 秒付近、ID ${a} と ID ${b} のすれ違いへ移動`,
    intrusion: '侵入検知', zone: 'デモエリア',
  },
  en: {
    play: 'Play', stop: 'Pause', stopLabel: 'Pause playback',
    jump: (t, a, b) => `Jump to the crossing of ID ${a} and ID ${b} at about ${t} s`,
    intrusion: 'INTRUSION', zone: 'Demo zone',
  },
  zh: {
    play: '播放', stop: '暂停', stopLabel: '暂停播放',
    jump: (t, a, b) => `跳转到约 ${t} 秒处 ID ${a} 与 ID ${b} 的交叉`,
    intrusion: '检测到闯入', zone: '演示区域',
  },
};
const T = STR[(document.documentElement.lang || 'ja').slice(0, 2).toLowerCase()] || STR.ja;

function parseFrames(buf, n) {
  const dv = new DataView(buf);
  const frames = [];
  let o = 0;
  for (let f = 0; f < n; f++) {
    const cnt = dv.getUint8(o++);
    const people = new Map();
    for (let k = 0; k < cnt; k++) {
      const id = dv.getUint8(o);
      const fl = dv.getUint8(o + 1);
      const missed = dv.getUint8(o + 2);
      o += 3;
      const kf = [dv.getInt16(o, true), dv.getInt16(o + 2, true), dv.getInt16(o + 4, true)];
      o += 6;
      let j = null;
      if (fl & 4) {
        j = new Float32Array(51);
        for (let q = 0; q < 51; q++, o += 2) {
          const v = dv.getInt16(o, true);
          j[q] = v === NAN16 ? NaN : v;
        }
      }
      people.set(id, { fl, missed, kf, j });
    }
    frames.push(people);
  }
  return frames;
}

class Replay {
  constructor(fig) {
    this.fig = fig;
    this.stage = fig.querySelector('.viewer-stage');
    this.gl = fig.querySelector('.viewer-gl');
    this.lab = fig.querySelector('.viewer-labels');
    this.alert = fig.querySelector('.viewer-alert');
    this.hint = fig.querySelector('.viewer-hint');
    this.fallback = fig.querySelector('.viewer-fallback');
    this.bar = fig.querySelector('.viewer-bar');
    this.btnPlay = fig.querySelector('[data-act="play"]');
    this.btnView = fig.querySelector('[data-act="view"]');
    this.btnSkel = fig.querySelector('[data-act="skel"]');
    this.btnZone = fig.querySelector('[data-act="zone"]');
    this.seek = fig.querySelector('.viewer-seek');
    this.timeEl = fig.querySelector('.viewer-time');
    this.evBox = fig.querySelector('.viewer-events');

    this.t = Number(fig.dataset.start) || 0;   // optional start time in seconds
    this.playing = !reduceMotion;
    this.showSkel = true;
    this.showZone = false;
    this.topView = false;
    this.visible = false;
    this.raf = 0;
    this.last = 0;
    this.camAnim = null;
  }

  fail(err) {
    if (err) console.warn('[replay]', err);
    this.fallback.hidden = false;
    this.bar.hidden = true;
    if (this.hint) this.hint.hidden = true;
    this.gl.hidden = true;
    this.lab.hidden = true;
  }

  async init() {
    const src = new URL(this.fig.dataset.src, document.baseURI);
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.gl, antialias: true, preserveDrawingBuffer: true });
    } catch (e) {
      this.fail(e);
      return;
    }
    try {
      const meta = await (await fetch(src)).json();
      const [fb, rb] = await Promise.all([
        fetch(new URL(meta.files.frames, src)).then((r) => r.arrayBuffer()),
        fetch(new URL(meta.files.room, src)).then((r) => r.arrayBuffer()),
      ]);
      this.meta = meta;
      this.frames = parseFrames(fb, meta.n_frames);
      this.room = new Int16Array(rb);
    } catch (e) {
      this.fail(e);
      return;
    }
    this.fps = this.meta.fps;
    this.duration = this.meta.n_frames / this.fps;
    this.cx = (this.meta.bounds.x[0] + this.meta.bounds.x[1]) / 2;
    this.cy = (this.meta.bounds.y[0] + this.meta.bounds.y[1]) / 2;
    this.colors = {};
    for (const [id, c] of Object.entries(this.meta.colors)) this.colors[id] = new THREE.Color(c);
    this.alarmColor = new THREE.Color(ALARM);
    this.edges = this.meta.edges.filter(([a, b]) => a >= 5 && b >= 5);   // body only; head drawn as the ID dot

    this.buildScene();
    this.bindUI();
    this.buildEvents();
    // the static trajectory figure stays visible until the 3D replay is ready (also covers file:// and no-JS)
    this.fallback.hidden = true;
    this.bar.hidden = false;
    if (this.hint) this.hint.hidden = false;
    this.resize();
    new ResizeObserver(() => this.resize()).observe(this.stage);
    new IntersectionObserver((ents) => {
      this.visible = ents[0].isIntersecting;
      if (this.visible) this.start(); else this.stop();
    }, { threshold: 0.05 }).observe(this.stage);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stop(); else if (this.visible) this.start();
    });
    this.seek.max = String(this.meta.n_frames - 1);
    this.updateButtons();
    this.draw();
  }

  // world mm (Z up) → scene metres (Y up)
  v(x, y, z, out = new THREE.Vector3()) {
    return out.set((x - this.cx) / 1000, z / 1000, -(y - this.cy) / 1000);
  }

  buildScene() {
    const scene = (this.scene = new THREE.Scene());
    this.renderer.setClearColor(0x101215, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    this.camera = new THREE.PerspectiveCamera(38, 4 / 3, 0.1, 100);
    this.target = new THREE.Vector3(0, 0.7, 0);
    this.views = {
      persp: { pos: new THREE.Vector3(7.0, 9.4, 12.2), target: this.target.clone() },
      top: { pos: new THREE.Vector3(0, 15.5, 0.01), target: new THREE.Vector3(0, 0, 0) },
    };
    this.camera.position.copy(this.views.persp.pos);
    this.camera.lookAt(this.target);

    const controls = (this.controls = new OrbitControls(this.camera, this.gl));
    controls.target.copy(this.target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.enableZoom = false;   // keep the page wheel-scrollable
    controls.enablePan = false;
    controls.maxPolarAngle = Math.PI / 2 - 0.08;
    controls.rotateSpeed = 0.6;
    this.gl.style.touchAction = 'pan-y';   // vertical swipes still scroll the page on phones
    controls.addEventListener('start', () => {
      if (this.hint) this.hint.hidden = true;
      this.camAnim = null;
    });

    // room point cloud, shaded by height
    const n = this.room.length / 3;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const tmp = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const z = this.room[i * 3 + 2];
      this.v(this.room[i * 3], this.room[i * 3 + 1], z, tmp).toArray(pos, i * 3);
      const g = 0.13 + 0.15 * Math.min(Math.max(z / 2400, 0), 1);   // dim: the room is context, people are the subject
      col[i * 3] = g; col[i * 3 + 1] = g * 1.05; col[i * 3 + 2] = g * 1.16;
    }
    const cloud = new THREE.BufferGeometry();
    cloud.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    cloud.setAttribute('color', new THREE.BufferAttribute(col, 3));
    scene.add(new THREE.Points(cloud, new THREE.PointsMaterial({ size: 0.028, vertexColors: true })));

    // floor grid (1 m) and room outline
    const b = this.meta.bounds;
    const w = (b.x[1] - b.x[0]) / 1000;
    const d = (b.y[1] - b.y[0]) / 1000;
    const grid = new THREE.GridHelper(Math.ceil(Math.max(w, d)), Math.ceil(Math.max(w, d)), 0x2c3137, 0x23272c);
    scene.add(grid);
    const outline = new THREE.BufferGeometry().setFromPoints([
      this.v(b.x[0], b.y[0], 0), this.v(b.x[1], b.y[0], 0), this.v(b.x[1], b.y[1], 0), this.v(b.x[0], b.y[1], 0),
    ]);
    scene.add(new THREE.LineLoop(outline, new THREE.LineBasicMaterial({ color: 0x4a5059 })));

    // cameras: small square + optical axis
    const camPts = [];
    this.camLabels = [];
    for (const c of this.meta.cameras) {
      const p = this.v(...c.pos);
      const dir = new THREE.Vector3(c.dir[0], c.dir[2], -c.dir[1]).normalize();
      camPts.push(p, p.clone().addScaledVector(dir, 0.9));
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.14), new THREE.MeshBasicMaterial({ color: 0x8fa6c8 }));
      box.position.copy(p);
      scene.add(box);
      this.camLabels.push({ name: c.name, p });
    }
    scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(camPts),
      new THREE.LineBasicMaterial({ color: 0x6f86a8 })));

    // danger-zone demo: box outline + floor fill
    const z = this.meta.zone;
    this.zoneGroup = new THREE.Group();
    if (z) {
      const zx = (z.x[1] - z.x[0]) / 1000, zy = (z.y[1] - z.y[0]) / 1000, zh = (z.z[1] - z.z[0]) / 1000;
      const center = this.v((z.x[0] + z.x[1]) / 2, (z.y[0] + z.y[1]) / 2, (z.z[0] + z.z[1]) / 2);
      this.zoneLineMat = new THREE.LineBasicMaterial({ color: ALARM, transparent: true, opacity: 0.55 });
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(zx, zh, zy)), this.zoneLineMat);
      edges.position.copy(center);
      this.zoneFillMat = new THREE.MeshBasicMaterial({ color: ALARM, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false });
      const fill = new THREE.Mesh(new THREE.PlaneGeometry(zx, zy), this.zoneFillMat);
      fill.rotation.x = -Math.PI / 2;
      fill.position.set(center.x, 0.005, center.z);
      this.zoneGroup.add(edges, fill);
      this.zoneLabel = this.v(z.x[0], z.y[1], z.z[1]);
    }
    this.zoneGroup.visible = this.showZone;
    scene.add(this.zoneGroup);

    // people: ID dots (instanced), floor drop lines, skeletons, trails
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.075, 14, 10), new THREE.MeshBasicMaterial(), MAX_PEOPLE);
    this.dots.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PEOPLE * 3), 3);
    this.dots.count = 0;
    this.dots.frustumCulled = false;
    scene.add(this.dots);

    const mkLines = (maxVerts, alpha) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxVerts * 3), 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(maxVerts * 4), 4).setUsage(THREE.DynamicDrawUsage));
      g.setDrawRange(0, 0);
      const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: alpha, depthWrite: false }));
      m.frustumCulled = false;
      scene.add(m);
      return m;
    };
    this.skel = mkLines(MAX_PEOPLE * (this.edges.length + 1) * 2, 1.0);
    this.drops = mkLines(MAX_PEOPLE * 2, 1.0);
    this.trails = mkLines(MAX_PEOPLE * TRAIL_FRAMES * 2, 1.0);
  }

  bindUI() {
    this.btnPlay.addEventListener('click', () => { this.playing = !this.playing; this.updateButtons(); this.kick(); });
    this.btnView.addEventListener('click', () => { this.topView = !this.topView; this.flyTo(this.topView ? 'top' : 'persp'); this.updateButtons(); });
    this.btnSkel.addEventListener('click', () => { this.showSkel = !this.showSkel; this.updateButtons(); this.kick(); });
    this.btnZone.addEventListener('click', () => {
      this.showZone = !this.showZone;
      this.zoneGroup.visible = this.showZone;
      this.updateButtons();
      this.kick();
    });
    this.seek.addEventListener('input', () => { this.t = Number(this.seek.value) / this.fps; this.kick(); });
  }

  // crossing scenes: one button per event, jumps to 2 s before the closest approach
  buildEvents() {
    const evs = this.meta.events || [];
    if (!this.evBox || !evs.length) return;
    for (const ev of evs) {
      const b = document.createElement('button');
      b.type = 'button';
      const mm = String(Math.floor(ev.t / 60)).padStart(2, '0');
      const ss = String(Math.floor(ev.t % 60)).padStart(2, '0');
      b.textContent = `${mm}:${ss}  ID ${ev.ids[0]} × ID ${ev.ids[1]}`;
      b.setAttribute('aria-label', T.jump(Math.round(ev.t), ev.ids[0], ev.ids[1]));
      b.addEventListener('click', () => {
        this.t = Math.max(0, ev.t - 2);
        this.playing = true;
        this.updateButtons();
        this.kick();
      });
      this.evBox.append(b);
    }
    this.evBox.hidden = false;
  }

  updateButtons() {
    this.btnPlay.textContent = this.playing ? T.stop : T.play;
    this.btnPlay.setAttribute('aria-label', this.playing ? T.stopLabel : T.play);
    this.btnView.setAttribute('aria-pressed', String(this.topView));
    this.btnSkel.setAttribute('aria-pressed', String(this.showSkel));
    this.btnZone.setAttribute('aria-pressed', String(this.showZone));
    if (!this.showZone) this.alert.hidden = true;
  }

  flyTo(name) {
    const to = this.views[name];
    if (reduceMotion) {
      this.camera.position.copy(to.pos);
      this.controls.target.copy(to.target);
      this.kick();
      return;
    }
    this.camAnim = {
      t0: performance.now(), dur: 700,
      p0: this.camera.position.clone(), p1: to.pos.clone(),
      q0: this.controls.target.clone(), q1: to.target.clone(),
    };
    this.kick();
  }

  resize() {
    const r = this.stage.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.lab.width = Math.round(r.width * dpr);
    this.lab.height = Math.round(r.height * dpr);
    this.labScale = dpr;
    this.kick();
  }

  start() {
    if (this.raf) return;
    this.last = performance.now();
    const loop = (now) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min((now - this.last) / 1000, 0.1);
      this.last = now;
      if (this.playing) this.t = (this.t + dt) % this.duration;
      this.draw(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  kick() {
    if (!this.raf) this.draw();
  }

  // ── per-frame state (linear interpolation between 15 Hz samples) ──
  sample(t) {
    const n = this.meta.n_frames;
    const fi = Math.min(t * this.fps, n - 1);
    const i = Math.floor(fi);
    const a = fi - i;
    const A = this.frames[i];
    const B = this.frames[Math.min(i + 1, n - 1)];
    const out = [];
    for (const [id, p] of A) {
      if (p.missed > MISSED_MAX) continue;
      const q = B.get(id);
      const kf = q && q.missed <= MISSED_MAX
        ? p.kf.map((v, k) => v + (q.kf[k] - v) * a)
        : p.kf;
      let j = p.j;
      if (p.j && q && q.j) {
        j = new Float32Array(51);
        for (let k = 0; k < 51; k++) {
          const u = p.j[k], w = q.j[k];
          j[k] = Number.isNaN(w) ? u : u + (w - u) * a;
        }
      }
      out.push({ id, kf, j, alarm: (p.fl & 2) !== 0, observed: (p.fl & 1) !== 0 });
    }
    return { i, people: out };
  }

  headOf(j) {
    let x = 0, y = 0, z = 0, c = 0;
    for (let k = 0; k < 5; k++) {
      const X = j[k * 3];
      if (Number.isNaN(X) || Number.isNaN(j[k * 3 + 1]) || Number.isNaN(j[k * 3 + 2])) continue;
      x += X; y += j[k * 3 + 1]; z += j[k * 3 + 2]; c++;
    }
    return c ? [x / c, y / c, z / c] : null;
  }

  draw(now = performance.now()) {
    if (!this.frames) return;
    if (this.camAnim) {
      const k = Math.min((now - this.camAnim.t0) / this.camAnim.dur, 1);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.camera.position.lerpVectors(this.camAnim.p0, this.camAnim.p1, e);
      this.controls.target.lerpVectors(this.camAnim.q0, this.camAnim.q1, e);
      if (k >= 1) this.camAnim = null;
    }
    this.controls.update();

    const { i, people } = this.sample(this.t);
    const tmp = new THREE.Vector3();
    const mat = new THREE.Matrix4();
    const sp = this.skel.geometry.attributes.position.array, sc = this.skel.geometry.attributes.color.array;
    const dp = this.drops.geometry.attributes.position.array, dc = this.drops.geometry.attributes.color.array;
    let ns = 0, nd = 0, nDots = 0;
    this.labelItems = [];
    this.posById = new Map();
    const intruders = [];

    for (const p of people) {
      if (nDots >= MAX_PEOPLE) break;
      const alarm = this.showZone && p.alarm;
      const color = alarm ? this.alarmColor : (this.colors[p.id] || this.alarmColor);
      let head = null;
      if (this.showSkel && p.j) {
        head = this.headOf(p.j);
        for (const [a, b] of this.edges) {
          const ja = p.j.subarray(a * 3, a * 3 + 3), jb = p.j.subarray(b * 3, b * 3 + 3);
          if (Number.isNaN(ja[0]) || Number.isNaN(jb[0])) continue;
          this.v(ja[0], ja[1], ja[2], tmp).toArray(sp, ns * 3); color.toArray(sc, ns * 4); sc[ns * 4 + 3] = 0.95; ns++;
          this.v(jb[0], jb[1], jb[2], tmp).toArray(sp, ns * 3); color.toArray(sc, ns * 4); sc[ns * 4 + 3] = 0.95; ns++;
        }
        // neck: shoulder midpoint → head
        const l = p.j.subarray(15, 18), r = p.j.subarray(18, 21);
        if (head && !Number.isNaN(l[0]) && !Number.isNaN(r[0])) {
          this.v((l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2, tmp).toArray(sp, ns * 3);
          color.toArray(sc, ns * 4); sc[ns * 4 + 3] = 0.95; ns++;
          this.v(...head, tmp).toArray(sp, ns * 3); color.toArray(sc, ns * 4); sc[ns * 4 + 3] = 0.95; ns++;
        }
      }
      const at = head || p.kf;
      const pos = this.v(at[0], at[1], at[2]);
      mat.makeTranslation(pos.x, pos.y, pos.z);
      this.dots.setMatrixAt(nDots, mat);
      this.dots.setColorAt(nDots, color);
      nDots++;
      // vertical line to the floor: this is also how the danger-zone check models a person
      pos.toArray(dp, nd * 3); color.toArray(dc, nd * 4); dc[nd * 4 + 3] = alarm ? 0.9 : 0.28; nd++;
      tmp.set(pos.x, 0, pos.z).toArray(dp, nd * 3); color.toArray(dc, nd * 4); dc[nd * 4 + 3] = alarm ? 0.9 : 0.28; nd++;
      this.labelItems.push({ text: `ID ${p.id}`, p: pos, color: alarm ? ALARM : this.meta.colors[p.id] });
      this.posById.set(p.id, { pos: pos.clone(), kf: p.kf });
      if (alarm) intruders.push(p.id);
    }
    this.dots.count = nDots;
    this.dots.instanceMatrix.needsUpdate = true;
    if (this.dots.instanceColor) this.dots.instanceColor.needsUpdate = true;
    this.skel.geometry.setDrawRange(0, ns);
    this.skel.geometry.attributes.position.needsUpdate = true;
    this.skel.geometry.attributes.color.needsUpdate = true;
    this.drops.geometry.setDrawRange(0, nd);
    this.drops.geometry.attributes.position.needsUpdate = true;
    this.drops.geometry.attributes.color.needsUpdate = true;

    // trails: last 3 s of tracker positions on the floor plane
    const tp = this.trails.geometry.attributes.position.array, tc = this.trails.geometry.attributes.color.array;
    let nt = 0;
    const maxT = tp.length / 3;
    const ids = new Set(people.map((p) => p.id));
    for (const id of ids) {
      const color = this.colors[id];
      for (let k = Math.max(1, i - TRAIL_FRAMES + 1); k <= i && nt + 2 <= maxT; k++) {
        const a = this.frames[k - 1].get(id), b = this.frames[k].get(id);
        if (!a || !b || a.missed || b.missed) continue;
        const fade = 0.08 + 0.5 * (1 - (i - k) / TRAIL_FRAMES);
        this.v(a.kf[0], a.kf[1], 10, tmp).toArray(tp, nt * 3); color.toArray(tc, nt * 4); tc[nt * 4 + 3] = fade; nt++;
        this.v(b.kf[0], b.kf[1], 10, tmp).toArray(tp, nt * 3); color.toArray(tc, nt * 4); tc[nt * 4 + 3] = fade; nt++;
      }
    }
    this.trails.geometry.setDrawRange(0, nt);
    this.trails.geometry.attributes.position.needsUpdate = true;
    this.trails.geometry.attributes.color.needsUpdate = true;

    if (this.zoneLineMat) {
      const on = intruders.length > 0;
      this.zoneLineMat.opacity = on ? 1 : 0.55;
      this.zoneFillMat.opacity = on ? 0.24 : 0.08;
    }
    if (this.showZone && intruders.length) {
      this.alert.hidden = false;
      this.alert.textContent = `${T.intrusion}  ${intruders.map((g) => 'ID ' + g).join(' · ')}`;
    } else {
      this.alert.hidden = true;
    }

    this.renderer.render(this.scene, this.camera);
    this.drawLabels();

    const f = Math.min(Math.floor(this.t * this.fps), this.meta.n_frames - 1);
    if (Number(this.seek.value) !== f) this.seek.value = String(f);
    this.timeEl.textContent = `${this.t.toFixed(1).padStart(4, '0')} / ${this.duration.toFixed(1)} s`;
  }

  drawLabels() {
    const ctx = this.lab.getContext('2d');
    const s = this.labScale || 1;
    const W = this.lab.width, H = this.lab.height;
    ctx.clearRect(0, 0, W, H);
    ctx.font = `${11 * s}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.textBaseline = 'alphabetic';
    const v = new THREE.Vector3();
    const put = (p, text, color, dx, dy) => {
      v.copy(p).project(this.camera);
      if (v.z > 1 || v.z < -1) return;
      const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
      ctx.fillStyle = color;
      ctx.fillText(text, x + dx * s, y + dy * s);
    };
    for (const c of this.camLabels) put(c.p, c.name, '#7f8a99', 7, -6);
    if (this.showZone && this.zoneLabel) {
      const z = this.meta.zone.z;
      put(this.zoneLabel, `${T.zone} Z ${z[0] / 1000}–${z[1] / 1000} m`, ALARM, 4, -6);
    }
    for (const it of this.labelItems) put(it.p, it.text, it.color, 8, -8);

    // around a crossing: dashed line between the two people + live horizontal distance
    for (const ev of this.meta.events || []) {
      if (Math.abs(this.t - ev.t) > 2.0) continue;
      const A = this.posById.get(ev.ids[0]), B = this.posById.get(ev.ids[1]);
      if (!A || !B) continue;
      const pa = A.pos.clone().project(this.camera), pb = B.pos.clone().project(this.camera);
      if (pa.z > 1 || pb.z > 1) continue;
      const ax = (pa.x * 0.5 + 0.5) * W, ay = (-pa.y * 0.5 + 0.5) * H;
      const bx = (pb.x * 0.5 + 0.5) * W, by = (-pb.y * 0.5 + 0.5) * H;
      ctx.save();
      ctx.setLineDash([4 * s, 3 * s]);
      ctx.strokeStyle = '#e8e6df';
      ctx.lineWidth = s;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.restore();
      const d = Math.hypot(A.kf[0] - B.kf[0], A.kf[1] - B.kf[1]) / 1000;
      ctx.fillStyle = '#e8e6df';
      ctx.fillText(`${d.toFixed(2)} m`, (ax + bx) / 2 + 8 * s, (ay + by) / 2 + 14 * s);
    }
  }
}

const fig = document.querySelector('.viewer[data-src]');
if (fig) new Replay(fig).init();
