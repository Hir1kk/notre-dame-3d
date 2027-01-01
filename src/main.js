import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? b : c);
const store = {
  get(k) { try { return localStorage.getItem('nd21061.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('nd21061.' + k, v); } catch { /* хранилище недоступно */ } },
};
const calm = matchMedia('(prefers-reduced-motion: reduce)');

async function unpack(id) {
  const raw = Uint8Array.from(atob($(id).textContent.trim()), (c) => c.charCodeAt(0));
  return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// этапы истории собора: по ним сгруппированы шаги
const ERAS = [
  { s: 1, y: '1163–1182', t: 'Хор' },
  { s: 120, y: '1182–1200', t: 'Трансепт' },
  { s: 173, y: '1200–1225', t: 'Фасад и своды' },
  { s: 275, y: '1225–1786', t: 'Башни и крыша' },
  { s: 371, y: '1789–1860', t: 'Шпиль' },
];

async function boot() {
  const [jb, bin] = await Promise.all([unpack('model-json'), unpack('model-bin')]);
  const M = JSON.parse(new TextDecoder().decode(jb));
  const { parts, frames, builds, colors } = M;
  const LAST = M.pages.length;
  const byCode = new Map(colors.map((c, i) => [c.code, i])); // в списках деталей лежат коды LDraw
  for (const l of [...frames.map((f) => f.parts), ...M.tot]) for (const x of l) x[1] = byCode.get(x[1]);
  const view = (T, [o, n]) => new T(bin, o, n);
  const iPart = view(Uint16Array, M.inst.p), iCol = view(Uint8Array, M.inst.c), iMat = view(Float32Array, M.inst.m);

  // ---------- геометрия ----------
  const geos = parts.map((p) => {
    const attr = (a) => { const s = view(Int16Array, a), f = new Float32Array(s.length); for (let i = 0; i < f.length; i++) f[i] = s[i] * p.s; return new THREE.BufferAttribute(f, 3); };
    const solids = p.g.map((g) => {
      const b = new THREE.BufferGeometry();
      b.setAttribute('position', attr(g.v));
      b.setAttribute('normal', new THREE.BufferAttribute(view(Int8Array, g.n), 3, true));
      b.setIndex(new THREE.BufferAttribute(view(g.w ? Uint32Array : Uint16Array, g.i), 1));
      return { c: g.c, b };
    });
    let e = null;
    if (p.e) { e = new THREE.BufferGeometry(); e.setAttribute('position', attr(p.e)); }
    return { solids, e };
  });
  const FALLBACK = { 0: '#23292e', 16: '#ffffff' };
  const SOFT = { 0: '#24282d', 15: '#f3f3f0', 19: '#dcc294', 28: '#9a8c6c', 71: '#a0a5a8', 72: '#666b70', 2: '#2f8a4c', 288: '#25573a', 330: '#84855c', 70: '#6e4526' }; // чуть мягче печатных цветов LDraw
  const colHex = (c) => SOFT[c.code] || c.h;
  const cols = colors.map((c) => ({ ...c, body: new THREE.Color(colHex(c)), edge: [0, 10375].includes(c.code) ? new THREE.Color('#98a2ab') : c.code === 15 || c.a ? new THREE.Color('#8f989e') : new THREE.Color(colHex(c)).multiplyScalar(0.3) }));
  const fixedColor = (code) => { const c = colors.find((x) => x.code === code); return new THREE.Color(c ? colHex(c) : FALLBACK[code] || '#333333'); };

  const solidMat = (o = {}) => new THREE.MeshStandardMaterial({ roughness: 0.48, metalness: 0, side: THREE.DoubleSide, shadowSide: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, ...o });
  const matMain = solidMat(), matGlass = solidMat({ transparent: true, opacity: 0.42, depthWrite: false }), matEdge = new THREE.LineBasicMaterial({ transparent: true });
  const matFixed = new Map();
  const fixedMat = (c) => { if (!matFixed.has(c)) matFixed.set(c, solidMat({ color: fixedColor(c) })); return matFixed.get(c); };
  const matMask = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, color: 0xffffff });

  // ---------- сцена ----------
  const stage = $('stage');
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene(), flip = new THREE.Group(), root = new THREE.Group();
  root.rotation.x = Math.PI; flip.add(root); scene.add(flip);
  const camera = new THREE.PerspectiveCamera(24, 1, 10, 20000);
  const addLights = (rd, s, cam, head) => {
    const pm = new THREE.PMREMGenerator(rd); s.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; s.environmentIntensity = 0.4; pm.dispose();
    s.add(new THREE.HemisphereLight(0xffffff, 0xd9d4cb, 0.5));
    const d = new THREE.DirectionalLight(0xffffff, head); d.position.set(-0.4, 0.5, 1); cam.add(d); s.add(cam);
  };
  addLights(renderer, scene, camera, 0.4);
  // солнце закреплено в мире, тень пересчитывается только при смене шага
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  const sun = new THREE.DirectionalLight(0xfffaf2, 1.35); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 4; scene.add(sun, sun.target);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.42, depthWrite: false })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; floor.renderOrder = -1; scene.add(floor);
  let shadowDirty = true;
  function light(box) {
    const c = box.getCenter(new THREE.Vector3()), R = Math.max(40, box.getSize(new THREE.Vector3()).length() / 2);
    sun.target.position.copy(c); sun.position.copy(c).add(new THREE.Vector3(-0.55, 1.15, 0.75).normalize().multiplyScalar(R * 3));
    const k = sun.shadow.camera; k.left = k.bottom = -R * 1.25; k.right = k.top = R * 1.25; k.near = R; k.far = R * 6; k.updateProjectionMatrix();
    sun.shadow.normalBias = R / 700; sun.shadow.bias = -0.0004;
    floor.position.set(c.x, box.min.y - 0.5, c.z); floor.scale.setScalar(R * 8); shadowDirty = true;
  }
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.12; controls.zoomToCursor = true;

  const batches = new Map(), instBatch = new Array(M.count), instLocal = new Uint32Array(M.count);
  const count = new Map(), bkey = (i) => iPart[i] + (cols[iCol[i]].a ? 'g' : 's');
  for (let i = 0; i < M.count; i++) count.set(bkey(i), (count.get(bkey(i)) || 0) + 1);
  const dyn = (n, k) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(n * k), k); a.setUsage(THREE.DynamicDrawUsage); return a; };
  function instanced(obj, cap, m, c) { obj.isInstancedMesh = true; obj.instanceMatrix = m; obj.instanceColor = c; obj.morphTexture = null; obj.count = 0; obj.frustumCulled = false; return obj; }
  for (const [k, cap] of count) {
    const p = parseInt(k), glass = k.endsWith('g'), g = geos[p];
    const b = { m: dyn(cap, 16), c: dyn(cap, 3), e: dyn(cap, 3), mm: dyn(cap, 16), objs: [], masks: [], n: 0, k: 0 };
    for (const s of g.solids) {
      const main = s.c === 16;
      const o = instanced(new THREE.Mesh(s.b, main ? (glass ? matGlass : matMain) : fixedMat(s.c)), cap, b.m, main ? b.c : null);
      if (glass) o.renderOrder = 2; else o.castShadow = true;
      o.receiveShadow = true;
      const q = instanced(new THREE.Mesh(s.b, matMask), cap, b.mm, null); q.layers.set(1);
      b.objs.push(o); b.masks.push(q); root.add(o, q);
    }
    if (g.e) { const o = instanced(new THREE.LineSegments(g.e, matEdge), cap, b.m, b.e); o.renderOrder = 1; b.objs.push(o); root.add(o); }
    batches.set(k, b);
  }
  for (let i = 0; i < M.count; i++) instBatch[i] = batches.get(bkey(i));

  const m4 = new Float32Array(16);
  function matrixOf(i, dy = 0) { // строки 3×4 -> столбцы; dy в координатах LDraw (−Y вверх)
    const o = i * 12;
    m4[0] = iMat[o]; m4[1] = iMat[o + 4]; m4[2] = iMat[o + 8]; m4[3] = 0;
    m4[4] = iMat[o + 1]; m4[5] = iMat[o + 5]; m4[6] = iMat[o + 9]; m4[7] = 0;
    m4[8] = iMat[o + 2]; m4[9] = iMat[o + 6]; m4[10] = iMat[o + 10]; m4[11] = 0;
    m4[12] = iMat[o + 3]; m4[13] = iMat[o + 7] + dy; m4[14] = iMat[o + 11]; m4[15] = 1;
    return m4;
  }

  // ---------- контур новых деталей ----------
  const rt = new THREE.WebGLRenderTarget(4, 4, { samples: 4, depthBuffer: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { t: { value: rt.texture }, px: { value: new THREE.Vector2() }, r: { value: 2 } },
    vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `varying vec2 u; uniform sampler2D t; uniform vec2 px; uniform float r;
      void main(){ float c = texture2D(t, u).r, m = 0.;
        for (int i = 0; i < 16; i++) { float a = float(i) * .3926991; m = max(m, texture2D(t, u + vec2(cos(a), sin(a)) * px * r).r); }
        float e = clamp(m - c, 0., 1.); if (e < .02) discard; gl_FragColor = vec4(.47, .72, 1., e); }`,
  }));
  quad.frustumCulled = false;
  const qs = new THREE.Scene(); qs.add(quad); const qc = new THREE.Camera();
  renderer.autoClear = false;

  let dirty = true;
  const draw = () => {
    const bg = scene.background; scene.background = null;
    camera.layers.set(1); renderer.setRenderTarget(rt); renderer.setClearColor(0, 1); renderer.clear(); renderer.render(scene, camera);
    camera.layers.set(0); if (shadowDirty) { renderer.shadowMap.needsUpdate = true; shadowDirty = false; } renderer.setRenderTarget(null); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(scene, camera);
    renderer.render(qs, qc); scene.background = bg;
  };

  // ---------- кадр ----------
  let cur = -1, anim = null, camAnim = null, only = null, dim = store.get('dim') === '1', fresh = [];
  const BG = new THREE.Color('#2b3137'), tmpC = new THREE.Color();
  const each = (rs, fn) => { for (const [a, b] of rs) for (let i = a; i < b; i++) fn(i); };
  const upSign = () => (flipped ? 1 : -1); // куда «вверх» в LDraw
  let flipped = false;

  function fill(f) {
    for (const b of batches.values()) { b.n = 0; }
    const isNew = new Set(); each(f.nw, (i) => isNew.add(i));
    fresh = [...isNew];
    each(f.vis, (i) => {
      const b = instBatch[i], n = b.n++, c = cols[iCol[i]];
      instLocal[i] = n; b.m.array.set(matrixOf(i), n * 16);
      const d = dim && !isNew.has(i);
      (d ? tmpC.copy(c.body).lerp(BG, 0.68) : tmpC.copy(c.body)).toArray(b.c.array, n * 3);
      (d ? tmpC.copy(c.edge).lerp(BG, 0.68) : tmpC.copy(c.edge)).toArray(b.e.array, n * 3);
    });
    for (const b of batches.values()) { b.m.needsUpdate = b.c.needsUpdate = b.e.needsUpdate = true; for (const o of b.objs) { o.count = b.n; o.visible = b.n > 0; } }
    mask(); dirty = true;
  }
  function mask(dy = 0) {
    for (const b of batches.values()) b.k = 0;
    for (const i of fresh) {
      if (only && !(iPart[i] === only[0] && iCol[i] === only[1]) && !(only[2] && iPart[i] === only[2] && iCol[i] === only[1])) continue;
      const b = instBatch[i]; b.mm.array.set(matrixOf(i, dy), b.k++ * 16);
    }
    for (const b of batches.values()) { if (b.k) b.mm.needsUpdate = true; for (const o of b.masks) { o.count = b.k; o.visible = b.k > 0; } }
    dirty = true;
  }
  function lift(dy) {
    const touched = new Set();
    for (const i of fresh) { const b = instBatch[i]; b.m.array.set(matrixOf(i, dy), instLocal[i] * 16); touched.add(b); }
    for (const b of touched) b.m.needsUpdate = true;
    mask(dy);
  }

  // ---------- камера ----------
  const D = Math.PI / 180;
  function rotM([x, y, z]) {
    const R = (a, b, c) => { const m = new THREE.Matrix4().makeRotationX(a * D); m.multiply(new THREE.Matrix4().makeRotationY(b * D)); return m.multiply(new THREE.Matrix4().makeRotationZ(c * D)); };
    return R(x, y, z);
  }
  function orient(rot) {
    let m;
    if (!rot) m = rotM([30, 45, 0]);
    else if (rot[3] === 'ABS') m = rotM(rot);
    else m = rotM([30, 45, 0]).multiply(rotM(rot));
    const e = m.elements; // строки матрицы: e[r], e[r+4], e[r+8]
    const dir = new THREE.Vector3(-e[2], e[6], e[10]), up = new THREE.Vector3(-e[1], e[5], e[9]);
    const fl = up.y < -0.05;
    if (fl) { dir.x *= -1; dir.y *= -1; }
    return { dir: dir.normalize(), fl };
  }
  const corner = new THREE.Vector3(), M4 = new THREE.Matrix4();
  function bounds(rs, fl) {
    const box = new THREE.Box3();
    each(rs, (i) => {
      const bb = parts[iPart[i]].bb; M4.fromArray(matrixOf(i));
      for (let k = 0; k < 8; k++) {
        corner.set(bb[k & 1 ? 3 : 0], bb[k & 2 ? 4 : 1], bb[k & 4 ? 5 : 2]).applyMatrix4(M4);
        corner.y *= -1; corner.z *= -1; if (fl) { corner.x *= -1; corner.y *= -1; }
        box.expandByPoint(corner);
      }
    });
    return box;
  }
  function fitPose(box, dir, pad = 1.12, at) {
    const t = at || box.getCenter(new THREE.Vector3()), f = dir.clone().negate();
    const r = new THREE.Vector3().crossVectors(f, Math.abs(f.y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0)).normalize(), u = new THREE.Vector3().crossVectors(r, f);
    const tv = Math.tan((camera.fov * D) / 2), th = tv * camera.aspect; let dist = 0;
    for (let k = 0; k < 8; k++) {
      corner.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).sub(t);
      dist = Math.max(dist, Math.abs(corner.dot(r)) / th - corner.dot(f), Math.abs(corner.dot(u)) / tv - corner.dot(f));
    }
    return { pos: t.clone().addScaledVector(dir, Math.max(dist * pad, 420)), tgt: t };
  }
  // центр вращения переезжает на новые детали кадра, чтобы место сборки было посередине экрана
  const centerOf = (f, fl) => bounds(f.nw.length ? f.nw : f.vis, fl).getCenter(new THREE.Vector3());
  function stepPose(f, dir, fl) {
    const box = bounds(f.vis, fl), c = centerOf(f, fl), whole = fitPose(box, dir), around = fitPose(box, dir, 1.04, c);
    // отъезжаем, чтобы собранное осталось в кадре, но не дальше чем на 30% от обычного
    const d = Math.min(around.pos.distanceTo(c), whole.pos.distanceTo(whole.tgt) * 1.3);
    return { pos: c.clone().addScaledVector(dir, d), tgt: c };
  }
  // свой угол и масштаб сохраняются, меняется только центр
  const recenter = (pos, tgt, c) => ({ pos: pos.clone().sub(tgt).add(c), tgt: c });
  const views = new Map(); let ctx = null, rkey = null, touched = false;
  controls.addEventListener('start', () => { touched = true; camAnim = null; });
  controls.addEventListener('change', () => { dirty = true; });
  function flyTo(pose, instant) {
    if (instant || calm.matches) { camera.position.copy(pose.pos); controls.target.copy(pose.tgt); camAnim = null; controls.update(); dirty = true; return; }
    const from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target)), to = new THREE.Spherical().setFromVector3(pose.pos.clone().sub(pose.tgt));
    let dt = to.theta - from.theta; dt = Math.atan2(Math.sin(dt), Math.cos(dt));
    camAnim = { t0: performance.now(), from, to, dt, a: controls.target.clone(), b: pose.tgt };
  }
  function frameView(f, instant) {
    const key = f.t ? 'c' + f.s + f.up.join() + f.t : 'm' + (f.b ? f.b.join() : ''), rk = JSON.stringify(f.rot), o = orient(f.rot);
    if (ctx !== null) views.set(ctx, { pos: camera.position.clone(), tgt: controls.target.clone(), rkey, touched, fl: flipped });
    const same = key === ctx && rk === rkey, was = views.get(key);
    const fl = o.fl; if (fl !== flipped) { flipped = fl; flip.rotation.z = fl ? Math.PI : 0; }
    if (!same && was && was.touched && was.rkey === rk) { touched = true; flyTo(recenter(was.pos, was.tgt, centerOf(f, fl)), true); }
    else if (same && touched) flyTo(recenter(camera.position, controls.target, centerOf(f, fl)), instant);
    else { touched = false; flyTo(stepPose(f, o.dir, fl), instant || key !== ctx); }
    ctx = key; rkey = rk; light(bounds(f.vis, fl));
  }

  // ---------- миниатюры ----------
  const tr = new THREE.WebGLRenderer({ antialias: true, alpha: true }); tr.setPixelRatio(1); tr.setSize(168, 168);
  const ts = new THREE.Scene(), tg = new THREE.Group(), tc = new THREE.PerspectiveCamera(20, 1, 1, 20000); tg.rotation.x = Math.PI; ts.add(tg); addLights(tr, ts, tc, 1.45);
  const thumbs = new Map(), tMat = new Map(), HINGE = parts.findIndex((p) => p.id === '2430');
  const twin = (p) => (parts[p].id === '2429' ? HINGE : null);
  const thumbMat = (c, edge) => {
    const k = c + (edge ? 'e' : ''); if (!tMat.has(k)) tMat.set(k, edge ? new THREE.LineBasicMaterial({ color: cols[c].edge, transparent: true, opacity: 0.5 }) : solidMat({ color: cols[c].body, ...(cols[c].a ? { transparent: true, opacity: 0.55 } : {}) }));
    return tMat.get(k);
  };
  function shoot(key, items) {
    if (thumbs.has(key)) return thumbs.get(key);
    tg.clear(); const box = new THREE.Box3();
    for (const [p, c, mat] of items) {
      const add = (o) => { if (mat) { o.matrixAutoUpdate = false; o.matrix.fromArray(mat); } tg.add(o); };
      for (const s of geos[p].solids) add(new THREE.Mesh(s.b, s.c === 16 ? thumbMat(c) : fixedMat(s.c)));
      if (geos[p].e) add(new THREE.LineSegments(geos[p].e, thumbMat(c, true)));
      const bb = parts[p].bb, m = new THREE.Matrix4(); if (mat) m.fromArray(mat);
      for (let k = 0; k < 8; k++) { corner.set(bb[k & 1 ? 3 : 0], bb[k & 2 ? 4 : 1], bb[k & 4 ? 5 : 2]).applyMatrix4(m); corner.y *= -1; corner.z *= -1; box.expandByPoint(corner); }
    }
    const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2, d = new THREE.Vector3(0.62, 0.62, 0.85).normalize();
    tc.position.copy(c).addScaledVector(d, r / Math.sin(10 * D) * 0.98); tc.lookAt(c); tc.near = r; tc.far = r * 20; tc.updateProjectionMatrix();
    tr.render(ts, tc); const url = tr.domElement.toDataURL(); thumbs.set(key, url); return url;
  }
  const partThumb = (p, c) => shoot(p + '_' + c, twin(p) ? [[p, c], [HINGE, c]] : [[p, c]]);
  const groupThumb = (key, rs, share = 1) => { const a = []; each(rs, (i) => a.push(i)); return shoot(key, a.slice(0, a.length / share).map((i) => [iPart[i], iCol[i], [...matrixOf(i)]])); };

  // ---------- панель ----------
  const first = new Array(LAST + 2).fill(0), lastOf = new Array(LAST + 2).fill(0);
  frames.forEach((f, i) => { lastOf[f.s] = i; }); for (let i = frames.length - 1; i >= 0; i--) first[frames[i].s] = i;
  const eraOf = (s) => ERAS.findLast((e) => e.s <= s);

  function thumbImg(url) { const im = h('img'); if (url) im.src = url; im.alt = ''; im.width = im.height = 84; return im; }
  function tile(url, qty, name, sub, hi) {
    const li = h('li', 'tile'), b = h('button', 'main'); b.type = 'button';
    const tx = h('span', 'tx'); tx.append(h('span', 'nm', name)); if (sub) tx.append(h('span', 'cl', sub));
    b.append(thumbImg(url), h('strong', null, qty + '×'), tx); li.append(b);
    if (hi) {
      const on = () => { only = hi; mask(); }, off = () => { only = null; mask(); };
      b._on = on; b.setAttribute('aria-pressed', 'false');
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') on(); });
      b.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { const s = $('parts').querySelector('.main.on'); if (s) s._on(); else off(); } });
      b.addEventListener('click', () => {
        const was = b.classList.contains('on');
        $('parts').querySelectorAll('.main.on').forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
        if (was) off(); else { b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); on(); }
      });
    } else b.disabled = true;
    return li;
  }
  const partTile = ([p, c, q], hi) => tile(partThumb(p, c), q, parts[p].name, cols[c].n, hi ? [p, c, twin(p)] : null);

  function panel(f) {
    const s = f.s;
    const main = !f.t, bl = (f.b || []).map((i) => builds[i]), inner = bl[bl.length - 1];
    $('stepno').value = s; $('stepno').style.width = `${String(s).length + 0.1}ch`;
    const mates = (n) => `${n} ${plural(n, 'штука', 'штуки', 'штук')}`, times = (n) => `${n} ${plural(n, 'раз', 'раза', 'раз')}`;
    let title, note = '';
    if (!main) {
      title = f.t; note = f.Q > 1 ? `Соберите ${f.Q} ${plural(f.Q, 'одинаковый узел', 'одинаковых узла', 'одинаковых узлов')}. Детали ниже указаны на один.` : 'Маленький узел для этого шага. Соберите его отдельно.';
    } else if (f.place) { title = `Установите: ${f.place[0][0]}`; note = f.place[0][1] > 1 ? `Нужно ${mates(f.place[0][1])}.` : 'Готовый узел встаёт на место.'; }
    else if (inner) { title = inner.t; note = `Собираем отдельно, шаги ${inner.a}–${inner.end - 1}.`; if (inner.q > 1) note += ` Узел нужен ${times(inner.q)}: повторите эти шаги.`; const o = bl[bl.length - 2]; if (o && o.q > 1) note += ` Всё вместе входит в узел «${o.t}», он тоже нужен ${times(o.q)}.`; }
    else title = f.subs.length ? 'Установите узлы на место' : 'Добавьте детали';
    if (s === LAST && main) note = 'Поставьте шпиль на место, и Нотр-Дам собран.';
    if (orient(f.rot).fl) note += (note ? ' ' : '') + 'Переверните сборку: на экране она показана снизу.';
    $('title').textContent = title; $('note').textContent = note; $('note').hidden = !note;
    $('sub').hidden = main; if (!main) $('sub').textContent = `Действие ${f.i} из ${f.n}`;
    const ul = $('parts'), out = f.parts.map((x) => partTile(x, true));
    for (const [t, q] of f.subs) {
      const src = frames.findLast((x, i) => i < cur && x.s === s && x.t === t && x.i === x.n);
      if (src) out.unshift(tile(groupThumb('g' + s + t, src.vis), q, t, 'готовый узел'));
    }
    if (f.place) out.unshift(tile(groupThumb('b' + s, f.nw, f.place[0][1]), f.place[0][1], f.place[0][0], 'готовый узел'));
    ul.replaceChildren(...out); document.querySelector('.scroll').scrollTop = ul.scrollLeft = 0;
    $('all').hidden = lastOf[s] === first[s]; $('all').open = false; $('alllist').replaceChildren();
    const sum = M.tot[s - 1].reduce((a, x) => a + x[2], 0); $('allsum').textContent = `Все детали шага ${s}: ${mates(sum)}`;
    $('page').textContent = `В инструкции LEGO 21061 это страница ${M.pages[s - 1]}.`;
    $('prev').disabled = cur === 0; $('next').disabled = cur === frames.length - 1;
    const e = eraOf(s); $('era').textContent = `${e.t}, ${e.y}`; $('range').value = s; $('range').setAttribute('aria-valuetext', `Шаг ${s}, ${e.t}`);
    $('track').style.setProperty('--k', (s - 1) / (LAST - 1));
    eras.forEach((b, i) => { if (ERAS[i] === e) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    dots.forEach((d, i) => { d.classList.toggle('done', s >= ERAS[i].s); d.classList.toggle('here', s === ERAS[i].s); });
    $('live').textContent = `Шаг ${s}. ${title}.`;
  }
  $('all').addEventListener('toggle', () => { if ($('all').open && !$('alllist').childElementCount) $('alllist').append(...M.tot[frames[cur].s - 1].map((x) => partTile(x, false))); });

  // ---------- шкала ----------
  const pos = (s) => (s - 1) / (LAST - 1);
  const eraButton = (e, cls, text) => { const b = h('button', cls, text); b.type = 'button'; b.style.setProperty('--p', pos(e.s)); b.title = `${e.t}, ${e.y}, с шага ${e.s}`; b.setAttribute('aria-label', b.title); b.addEventListener('click', () => go(first[e.s])); return b; };
  const eras = ERAS.map((e) => eraButton(e, null, e.t)), dots = ERAS.map((e) => eraButton(e, 'dot'));
  $('eras').append(...eras); $('track').append(...dots);
  $('range').addEventListener('input', (e) => go(first[+e.target.value]));
  // ---------- навигация ----------
  function go(i, instant) {
    i = Math.max(0, Math.min(frames.length - 1, i)); if (i === cur) return;
    const fwd = i === cur + 1, f = frames[i]; cur = i; only = null; anim = null;
    frameView(f, instant); fill(f); panel(f); store.set('frame', i);
    if (fwd && !instant && !calm.matches) {
      draw(); // тень считается по итоговому месту, до подъёма деталей
      const b = bounds(f.vis, false).getSize(corner).length(); anim = { t0: performance.now(), d: Math.min(80, 18 + b * 0.1) * upSign() }; lift(anim.d); }
  }
  const step = (d) => { const s = frames[cur].s; go(d > 0 ? (s < LAST ? first[s + 1] : frames.length - 1) : cur > first[s] ? first[s] : first[Math.max(1, s - 1)]); };
  const isle = $('next'), back = $('prev');
  isle.addEventListener('click', () => go(cur + 1)); back.addEventListener('click', () => go(cur - 1));
  const jump = () => { const n = parseInt($('stepno').value, 10); if (n >= 1 && n <= LAST) { if (n !== frames[cur].s) go(first[n]); } $('stepno').value = frames[cur].s; };
  $('stepno').addEventListener('change', jump); $('stepform').addEventListener('submit', (e) => { e.preventDefault(); jump(); $('stepno').blur(); });
  $('stepno').addEventListener('focus', (e) => e.target.select());
  addEventListener('keydown', (e) => {
    if (e.target.matches('input') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (k) { e.preventDefault(); e.shiftKey ? step(k) : go(cur + k); }
  });
  $('reset').addEventListener('click', () => { const f = frames[cur], o = orient(f.rot); touched = false; flyTo(fitPose(bounds(f.vis, o.fl), o.dir)); });
  $('focus').addEventListener('click', () => { const f = frames[cur]; touched = true; const dir = camera.position.clone().sub(controls.target).normalize(); flyTo(fitPose(bounds(f.nw, flipped), dir, 1.7)); });
  const dimB = $('dim'), showDim = () => dimB.setAttribute('aria-pressed', dim); showDim();
  dimB.addEventListener('click', () => { dim = !dim; store.set('dim', dim ? 1 : 0); showDim(); fill(frames[cur]); });

  // ---------- цикл ----------
  function size() {
    const w = stage.clientWidth, hh = stage.clientHeight; if (!w || !hh) return;
    renderer.setSize(w, hh); camera.aspect = w / hh; camera.updateProjectionMatrix();
    const pr = renderer.getPixelRatio(); rt.setSize(w * pr, hh * pr); quad.material.uniforms.px.value.set(1 / (w * pr), 1 / (hh * pr)); quad.material.uniforms.r.value = 1.9 * pr;
    if (cur >= 0 && !touched) { const f = frames[cur], o = orient(f.rot); flyTo(stepPose(f, o.dir, o.fl), true); }
    dirty = true;
  }
  new ResizeObserver(size).observe(stage);
  const ease = (t) => 1 - (1 - t) ** 3, sph = new THREE.Spherical();
  renderer.setAnimationLoop((now) => {
    if (camAnim) {
      const t = Math.min(1, Math.max(0, (now - camAnim.t0) / 450)), k = ease(t), a = camAnim;
      sph.set(a.from.radius + (a.to.radius - a.from.radius) * k, a.from.phi + (a.to.phi - a.from.phi) * k, a.from.theta + a.dt * k);
      controls.target.lerpVectors(a.a, a.b, k); camera.position.setFromSpherical(sph).add(controls.target); if (t === 1) camAnim = null; dirty = true;
    }
    if (anim) { const t = Math.min(1, Math.max(0, (now - anim.t0) / 420)); lift(anim.d * (1 - ease(t))); if (t === 1) anim = null; }
    controls.update();
    if (dirty) { const d = camera.position.distanceTo(controls.target); camera.near = Math.max(4, d - 2200); camera.far = d + 2600; camera.updateProjectionMatrix(); dirty = false;
      const ppu = renderer.domElement.height / (2 * d * Math.tan((camera.fov * D) / 2)); matEdge.opacity = Math.min(0.6, 0.1 + ppu * 0.28); // рёбра тонкие, вдали почти исчезают
      draw(); }
  });
  size();
  const q = new URLSearchParams(location.hash.slice(1)).get('step');
  go(q ? first[Math.min(LAST, Math.max(1, +q || 1))] : Math.min(+store.get('frame') || 0, frames.length - 1), true);
  document.body.classList.add('ready');
  window.__nd = { view: () => [controls.target.toArray(), camera.position.clone().sub(controls.target).toArray()], go, frames, first, cur: () => cur, info: () => renderer.info.render, draw };
}

boot().catch((e) => { console.error(e); $('load').textContent = 'Не удалось запустить 3D. Откройте файл в свежей версии Chrome, Edge, Firefox или Safari и проверьте, что в браузере включено аппаратное ускорение.'; });
