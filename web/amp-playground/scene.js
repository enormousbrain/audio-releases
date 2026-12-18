import * as THREE from 'three';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { GLTFLoader } from './vendor/three/GLTFLoader.js';

// QUAD Cue (Prototype A) — loads the parametric SolidCraft CAD model (quad-cue.glb,
// 300 W × 332 H × 200 D mm, 1:1 square Ø100 mm grille grid) and animates its CAD controls,
// live dark-glass OLEDs, audio-reactive speaker drivers, and kinematic rear tilt stand.
const FINISHES = {
  cream: { shell: '#eee5d1', edge: '#d5cbb4', accent: '#e85d2c', face: '#333a34', label: '#2e3638' },
  ink: { shell: '#373e3b', edge: '#262d2a', accent: '#ef7243', face: '#202824', label: '#d8ddd4' },
  sage: { shell: '#a6b39b', edge: '#84947a', accent: '#df6237', face: '#2f3a34', label: '#27312b' },
};

const PRESET_LABELS = {
  clean: 'GLASS',
  warm: 'WARM',
  fuzz: 'FUZZ',
  space: 'ECHO',
  'octave-down': 'OCTAVE',
  'synth-lead': 'LEAD',
  'synth-bass': 'SUB',
  'synth-pad': 'PAD',
};

const KEY_COLORS = ['#ebe1cc', '#494f56', '#dfa12b', '#e85d2c'];
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, Number(v) || 0));

// Exact CAD geometry constants matching docs/quad-cue.sc (1 scene unit = 100 mm).
const FOOT_H = 0.25;
const FOOT_Z = 0.28; // 72 mm aft of front (z = +1.00)
const TILT_DEPLOYED = THREE.MathUtils.degToRad(10.5);
const TILT_LEVEL = 0;

const DECK_ANGLE = Math.atan2(0.54, 0.90); // 30.964 deg back from vertical
const DECK_CENTER_Y = 2.87;
const DECK_CENTER_Z = 0.73;

const STAND_PIVOT_Y = 1.54;
const STAND_PIVOT_Z = -1.07;
const STAND_REACH = 1.82;
const STAND_SLEEVE_R = 0.05;
const STAND_BUILT_ANGLE = Math.acos((FOOT_H + STAND_PIVOT_Y - STAND_SLEEVE_R) / STAND_REACH);

function makeCanvasTexture(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { canvas, ctx, texture };
}

function makeBrushedMetalTexture() {
  const { canvas, ctx, texture } = makeCanvasTexture(512, 256);
  const grad = ctx.createLinearGradient(0, 0, 512, 256);
  grad.addColorStop(0, '#dadede');
  grad.addColorStop(0.35, '#cfd4d2');
  grad.addColorStop(0.65, '#e2e6e4');
  grad.addColorStop(1, '#c7cdcb');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 0; y < 256; y++) {
    const alpha = 0.025 + rand() * 0.055;
    ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${alpha.toFixed(3)})` : `rgba(50,58,60,${alpha.toFixed(3)})`;
    ctx.fillRect(0, y, 512, 1);
  }
  for (let i = 0; i < 420; i++) {
    const y = rand() * 256;
    const x = rand() * 512;
    const len = 30 + rand() * 140;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(40,48,52,0.05)';
    ctx.fillRect(x, y, len, 1);
  }
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** High-contrast dark-glass OLED main display (NOW / NEXT + beat pips). */
function paintOLED(ctx, state) {
  const { width: w, height: h } = ctx.canvas;
  ctx.fillStyle = '#06090b';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#1b262c';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  ctx.strokeStyle = '#24333a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w * 0.50, 24);
  ctx.lineTo(w * 0.50, h - 46);
  ctx.stroke();

  const isSlot = value => Number.isInteger(value) && value >= 1 && value <= 5;
  const isBypass = Boolean(state.bypass || state.presetSlot === 0);
  const current = isBypass ? 'DRY'
    : isSlot(state.presetSlot) ? String(state.presetSlot).padStart(2, '0') : 'MIX';
  const hasQueued = isSlot(state.queuedPresetSlot);
  const queued = hasQueued ? String(state.queuedPresetSlot).padStart(2, '0') : '--';

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.font = '600 24px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#7e99a6';
  ctx.fillText('NOW', w * 0.255, 34);
  ctx.fillStyle = hasQueued ? '#d5a85b' : '#586970';
  ctx.fillText('NEXT', w * 0.745, 34);

  ctx.save();
  ctx.font = '700 84px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.shadowBlur = 14;
  ctx.shadowColor = isBypass ? 'rgba(242, 110, 58, 0.55)' : 'rgba(220, 245, 255, 0.42)';
  ctx.fillStyle = isBypass ? '#ff7d4d' : '#f1f7f5';
  ctx.fillText(current, w * 0.255, 102);

  ctx.shadowBlur = hasQueued ? 14 : 0;
  ctx.shadowColor = 'rgba(247, 185, 75, 0.55)';
  ctx.fillStyle = hasQueued ? '#f8be56' : '#314149';
  ctx.fillText(queued, w * 0.745, 102);
  ctx.restore();

  const activeBeat = state.playing ? (Math.floor(state.beat || 1) - 1 + 4) % 4 : -1;
  const pipW = 24, pipH = 14, gap = 16;
  const totalW = 4 * pipW + 3 * gap;
  const startX = (w - totalW) / 2;
  const pipY = h - 30;
  for (let i = 0; i < 4; i++) {
    const active = i === activeBeat;
    ctx.save();
    if (active) {
      ctx.shadowBlur = 12;
      ctx.shadowColor = 'rgba(240, 104, 48, 0.85)';
      ctx.fillStyle = '#f26a30';
      ctx.fillRect(startX + i * (pipW + gap), pipY, pipW, pipH);
    } else if (i < 3 && !state.playing) {
      ctx.fillStyle = '#4a6069';
      ctx.fillRect(startX + i * (pipW + gap), pipY, pipW, pipH);
    } else {
      ctx.strokeStyle = '#3c4f57';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(startX + i * (pipW + gap) + 1.5, pipY + 1.5, pipW - 3, pipH - 3);
    }
    ctx.restore();
  }
}

/** Full-color square SPI OLED artwork for each Tone A / Tone B effect model. */
function paintEffect(ctx, id, isB) {
  const { width: w, height: h } = ctx.canvas;
  const label = PRESET_LABELS[id] || String(id || (isB ? 'B' : 'A')).toUpperCase().slice(0, 6);

  ctx.fillStyle = '#05080b';
  ctx.fillRect(0, 0, w, h);
  const cx = w / 2;

  if (id === 'fuzz') {
    const sky = ctx.createRadialGradient(cx, h * 0.42, 8, cx, h * 0.42, w * 0.54);
    sky.addColorStop(0, '#ffae38');
    sky.addColorStop(0.45, '#e8491d');
    sky.addColorStop(0.85, '#3b0c08');
    sky.addColorStop(1, '#080506');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, h * 0.36, w * 0.25, 0, Math.PI * 2);
    ctx.clip();
    const sun = ctx.createLinearGradient(0, h * 0.10, 0, h * 0.62);
    sun.addColorStop(0, '#ffd45e');
    sun.addColorStop(0.55, '#f26b21');
    sun.addColorStop(1, '#a11f0e');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(40, 8, 4, 0.35)';
    for (let y = h * 0.34; y < h * 0.62; y += 11) ctx.fillRect(0, y, w, 4);
    ctx.restore();

    ctx.fillStyle = '#1b0905';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.62);
    ctx.lineTo(w * 0.22, h * 0.46);
    ctx.lineTo(w * 0.46, h * 0.58);
    ctx.lineTo(w * 0.72, h * 0.43);
    ctx.lineTo(w, h * 0.58);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#ff9838';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, h * 0.69);
    ctx.quadraticCurveTo(w * 0.32, h * 0.58, w * 0.62, h * 0.67);
    ctx.quadraticCurveTo(w * 0.84, h * 0.73, w, h * 0.63);
    ctx.stroke();

    paintEffectCaption(ctx, label, '#ffbe55');
  } else if (id === 'space') {
    const bg = ctx.createRadialGradient(cx, h * 0.58, 6, cx, h * 0.58, w * 0.62);
    bg.addColorStop(0, '#09344a');
    bg.addColorStop(0.65, '#071428');
    bg.addColorStop(1, '#04070e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const colors = ['#7df9ff', '#3dd8ff', '#1c9dff', '#2661ff', '#3a34cc', '#1d1c73'];
    for (let i = colors.length - 1; i >= 0; i--) {
      const r = 24 + i * 16;
      ctx.save();
      ctx.strokeStyle = colors[i];
      ctx.lineWidth = 5;
      ctx.shadowBlur = 12;
      ctx.shadowColor = colors[i];
      ctx.beginPath();
      ctx.arc(cx, h * 0.62, r, Math.PI * 1.03, Math.PI * 1.97);
      ctx.stroke();
      ctx.restore();
    }
    paintEffectCaption(ctx, label, '#6ee7ff');
  } else if (id === 'warm') {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#2a1308');
    bg.addColorStop(0.55, '#190b07');
    bg.addColorStop(1, '#080506');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < 5; i++) {
      ctx.save();
      ctx.strokeStyle = i % 2 === 0 ? '#ffb75e' : '#ef7b38';
      ctx.lineWidth = 4;
      ctx.globalAlpha = 0.95 - i * 0.14;
      ctx.shadowBlur = 10;
      ctx.shadowColor = '#f5983d';
      ctx.beginPath();
      const baseY = h * (0.28 + i * 0.10);
      for (let x = 14; x <= w - 14; x += 6) {
        const y = baseY + Math.sin(x * 0.045 + i * 0.9) * (16 - i * 1.5);
        if (x === 14) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }
    paintEffectCaption(ctx, label, '#ffc371');
  } else if (id === 'clean') {
    const bg = ctx.createRadialGradient(cx, h * 0.42, 8, cx, h * 0.42, w * 0.6);
    bg.addColorStop(0, '#13373d');
    bg.addColorStop(1, '#060c10');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.strokeStyle = '#9ef3f5';
    ctx.lineWidth = 4;
    ctx.shadowBlur = 12;
    ctx.shadowColor = '#7be6eb';
    for (const s of [0.30, 0.20, 0.10]) {
      ctx.beginPath();
      ctx.moveTo(cx, h * (0.42 - s));
      ctx.lineTo(cx + w * s, h * 0.42);
      ctx.lineTo(cx, h * (0.42 + s));
      ctx.lineTo(cx - w * s, h * 0.42);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
    paintEffectCaption(ctx, label, '#aef5f5');
  } else if (id === 'octave-down') {
    ctx.fillStyle = '#090716';
    ctx.fillRect(0, 0, w, h);
    const barColors = ['#c28eff', '#9a62ff', '#7440f0', '#5128c4', '#331c8c'];
    for (let i = 0; i < 5; i++) {
      const bw = w * (0.72 - i * 0.11);
      ctx.fillStyle = barColors[i];
      ctx.fillRect((w - bw) / 2, 26 + i * 24, bw, 14);
    }
    paintEffectCaption(ctx, label, '#cca3ff');
  } else if (id === 'synth-lead') {
    ctx.fillStyle = '#140614';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.strokeStyle = '#ff6b9d';
    ctx.lineWidth = 6;
    ctx.shadowBlur = 14;
    ctx.shadowColor = '#ff548c';
    ctx.beginPath();
    ctx.moveTo(20, h * 0.58);
    ctx.lineTo(w * 0.42, h * 0.22);
    ctx.lineTo(w * 0.42, h * 0.60);
    ctx.lineTo(w * 0.78, h * 0.22);
    ctx.lineTo(w * 0.78, h * 0.60);
    ctx.lineTo(w - 20, h * 0.40);
    ctx.stroke();
    ctx.restore();
    paintEffectCaption(ctx, label, '#ff85ad');
  } else if (id === 'synth-bass') {
    ctx.fillStyle = '#05120f';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 4; i++) {
      ctx.strokeStyle = i === 0 ? '#78f5c8' : '#29b88c';
      ctx.globalAlpha = 1 - i * 0.2;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, h * 0.42, 18 + i * 19, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    paintEffectCaption(ctx, label, '#78f5c8');
  } else {
    const color = isB ? '#6ac8e0' : '#f8b56a';
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, isB ? '#091d2c' : '#26140a');
    bg.addColorStop(1, '#06090e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.lineWidth = 5;
    for (let i = 0; i < 4; i++) {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.95 - i * 0.18;
      ctx.beginPath();
      ctx.arc(cx, h * 0.62, 26 + i * 19, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    paintEffectCaption(ctx, label, color);
  }
}

function paintEffectCaption(ctx, label, color) {
  const { width: w, height: h } = ctx.canvas;
  const fade = ctx.createLinearGradient(0, h * 0.66, 0, h);
  fade.addColorStop(0, 'rgba(5,8,11,0)');
  fade.addColorStop(0.45, 'rgba(5,8,11,0.86)');
  fade.addColorStop(1, 'rgba(5,8,11,0.98)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, h * 0.66, w, h * 0.34);

  ctx.save();
  ctx.fillStyle = color;
  ctx.shadowBlur = 8;
  ctx.shadowColor = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 34px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(label, w / 2, h - 28);
  ctx.restore();
}

function initialState() {
  return {
    morph: 0.35,
    volume: 0.5,
    level: 0,
    beat: 0,
    playing: false,
    presetA: 'warm',
    presetB: 'space',
    queuedMorph: null,
    presetSlot: null,
    queuedPresetSlot: null,
    bypass: false,
  };
}

/** Exact kickstand open angle so rubber crossbar sleeves stay planted on y = 0 at any tilt. */
function solveStandAngle(tiltAngle) {
  const dyPivot = FOOT_H + STAND_PIVOT_Y;
  const dzPivot = STAND_PIVOT_Z - FOOT_Z;
  const pivotWorldY = dyPivot * Math.cos(tiltAngle) + dzPivot * Math.sin(tiltAngle);
  const dropNeeded = pivotWorldY - STAND_SLEEVE_R;
  const cosWorld = clamp(dropNeeded / STAND_REACH, -0.99, 0.99);
  return Math.acos(cosWorld) + tiltAngle;
}

/** Root's animation frame calls update(state); this module owns no animation loop. */
export async function createAmpScene(container, callbacks = {}) {
  let renderer;
  const canvas = document.createElement('canvas');
  try {
    const context = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'low-power' });
    if (!context) return createFlatScene(container, callbacks);
    renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true });
  } catch (_) {
    return createFlatScene(container, callbacks);
  }

  // Load the SolidCraft-authored parametric CAD GLB model.
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(new URL('./quad-cue.glb', import.meta.url).href);

  const state = initialState();
  let finish = 'cream';
  let disposed = false;
  let lastScreen = '';
  let lastEffects = '';
  let dragging = null;
  let currentView = 'perspective';
  let viewTouched = false;
  let standDeployed = true;
  let currentTilt = TILT_DEPLOYED;
  let targetTilt = TILT_DEPLOYED;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';
  canvas.setAttribute('aria-label', 'QUAD amplifier. Drag to orbit; drag the orange slider to blend tones; click the kickstand to toggle tilt.');
  canvas.setAttribute('role', 'img');
  container.appendChild(canvas);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#eceee6');
  scene.fog = new THREE.Fog('#eceee6', 15, 34);

  // Lightweight procedural studio lightbox environment so brushed aluminum,
  // machined knob, clevis brackets, chrome jack, and OLED glass reflect crisp studio light.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#dfe4dc');
  const addPanel = (color, w, h, x, y, z, rx = 0, ry = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, 0);
    envScene.add(m);
  };
  addPanel('#ffffff', 18, 18, 0, 10, 0, Math.PI / 2, 0);      // soft overhead studio bank
  addPanel('#fff8eb', 14, 10, -10, 5, 6, 0, Math.PI / 3);     // warm key softbox
  addPanel('#e6eff8', 14, 10, 10, 4, 4, 0, -Math.PI / 2.6);   // cool right fill card
  addPanel('#f4f2ea', 16, 10, 0, 5, -10, 0, 0);               // rear studio bounce card
  addPanel('#b8c0b4', 24, 24, 0, -6, 0, -Math.PI / 2, 0);     // warm workbench floor bounce
  const envTarget = pmrem.fromScene(envScene, 0.04);
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.85;
  pmrem.dispose();
  envScene.traverse(obj => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) obj.material.dispose();
  });

  const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 65);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.enablePan = false;
  controls.minDistance = 5.2;
  controls.maxDistance = 18.5;
  controls.minPolarAngle = 0.24;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.target.set(0, 1.90, -0.10);
  controls.addEventListener('start', () => { viewTouched = true; });

  // Studio three-point + hemisphere lighting so both front brushed aluminum and rear hardware read crisply.
  scene.add(new THREE.HemisphereLight('#fffaf0', '#8c998b', 2.25));

  const key = new THREE.DirectionalLight('#fff6e8', 2.95);
  key.position.set(-4.2, 8.5, 5.8);
  key.castShadow = true;
  key.shadow.mapSize.set(1536, 1536);
  Object.assign(key.shadow.camera, { left: -5, right: 5, top: 6, bottom: -5, near: 0.1, far: 22 });
  key.shadow.bias = -0.0002;
  key.shadow.normalBias = 0.025;
  key.shadow.radius = 3.5;
  key.target.position.set(0, 1.2, 0);
  scene.add(key, key.target);

  const fill = new THREE.DirectionalLight('#d8e6f5', 1.45);
  fill.position.set(5.5, 5.2, 2.2);
  scene.add(fill);

  const rearRim = new THREE.DirectionalLight('#f4f1e6', 1.85);
  rearRim.position.set(-3.2, 5.8, -6.5);
  scene.add(rearRim);

  const mat = (color, roughness = 0.6, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const brushedTex = makeBrushedMetalTexture();

  // Root tilt pivot sits on the desk at the front rubber rocker-foot contact line (y = 0, z = FOOT_Z).
  const ampPivot = new THREE.Group();
  ampPivot.position.set(0, 0, FOOT_Z);
  scene.add(ampPivot);

  // Cabinet group uses natural shell-base coordinates (1 scene unit = 100 mm; y = 0 is shell bottom).
  const amp = new THREE.Group();
  amp.position.set(0, FOOT_H, -FOOT_Z);
  ampPivot.add(amp);

  // Mount the SolidCraft GLB (exported in metres, Y-up, front +Z) scaled 10× -> 1 unit = 100 mm.
  const cadGroup = new THREE.Group();
  cadGroup.scale.setScalar(10);
  cadGroup.add(gltf.scene);
  amp.add(cadGroup);
  amp.updateWorldMatrix(true, true);

  // Index all named SolidCraft CAD bodies and enable shadows.
  const bodies = new Map();
  gltf.scene.traverse(node => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    // Clone materials per body so finish swaps and animations stay isolated.
    if (node.material) node.material = node.material.clone();
    const keyName = node.name || node.parent?.name || '';
    if (keyName) bodies.set(keyName, node);
  });

  const cabinetMesh = bodies.get('CabinetShell');
  const deckPlateMesh = bodies.get('DeckPlate');
  if (deckPlateMesh?.material) {
    deckPlateMesh.material.map = brushedTex;
    deckPlateMesh.material.roughness = 0.30;
    deckPlateMesh.material.metalness = 0.72;
    deckPlateMesh.material.needsUpdate = true;
  }

  // Sloped control-deck local frame matching SolidCraft DECK_PLANE exactly.
  const deckGroup = new THREE.Group();
  deckGroup.position.set(0, DECK_CENTER_Y, DECK_CENTER_Z);
  deckGroup.rotation.x = -DECK_ANGLE;
  amp.add(deckGroup);
  deckGroup.updateWorldMatrix(true, true);

  const addMesh = (geometry, material, x, y, z, parent = amp) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const flatLabel = (text, w, h, x, y, z, color = '#2e3638', font = '700 64px sans-serif', parent = amp, align = 'center') => {
    const label = makeCanvasTexture(640, Math.max(80, Math.round((640 * h) / w)));
    label.ctx.clearRect(0, 0, label.canvas.width, label.canvas.height);
    label.ctx.fillStyle = color;
    label.ctx.font = font;
    label.ctx.textAlign = align;
    label.ctx.textBaseline = 'middle';
    const tx = align === 'left' ? 12 : align === 'right' ? label.canvas.width - 12 : label.canvas.width / 2;
    label.ctx.fillText(text, tx, label.canvas.height / 2);
    const mesh = addMesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: label.texture, transparent: true, depthWrite: false, toneMapped: false }),
      x, y, z, parent,
    );
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return { mesh, label, font, align };
  };

  // --- Wire interactive CAD controls ---
  const hitTargets = [];
  const faderTravelHalf = 0.59;
  const faderY = -0.215;

  // 1. Motorized morph fader carriage (reparented into deckGroup for exact local X sliding)
  const faderMesh = bodies.get('FaderCarriage');
  if (faderMesh) {
    deckGroup.attach(faderMesh);
    faderMesh.userData.control = 'morph';
    faderMesh.userData.baseX = faderMesh.position.x;
    hitTargets.push(faderMesh);
  }
  const railHit = addMesh(
    new THREE.PlaneGeometry(1.72, 0.28),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
    0, faderY, 0.115, deckGroup,
  );
  railHit.userData.control = 'morph';
  railHit.castShadow = false;
  railHit.receiveShadow = false;
  hitTargets.push(railHit);

  // 2. Machined volume knob + milled pointer inlay (reparented around its exact deck axis)
  const knobPivot = new THREE.Group();
  knobPivot.position.set(0.96, 0.145, 0);
  deckGroup.add(knobPivot);
  knobPivot.updateWorldMatrix(true, true);
  for (const name of ['VolumeKnob', 'VolumeKnobPointer']) {
    const m = bodies.get(name);
    if (m) {
      knobPivot.attach(m);
      m.userData.control = 'volume';
      hitTargets.push(m);
    }
  }

  // 3. Four colored tactile square keys (reparented into deckGroup for tactile press travel)
  const presetKeys = [];
  for (let i = 0; i < 4; i++) {
    const keyMesh = bodies.get(`Key${i + 1}`);
    if (keyMesh) {
      deckGroup.attach(keyMesh);
      keyMesh.userData.control = 'preset';
      keyMesh.userData.preset = i;
      keyMesh.userData.baseZ = keyMesh.position.z;
      presetKeys.push(keyMesh);
      hitTargets.push(keyMesh);
    }
  }

  // 4. Four speaker driver cones (audio-reactive excursion)
  const cones = [];
  for (const name of ['SpeakerCone_BL', 'SpeakerCone_BR', 'SpeakerCone_TL', 'SpeakerCone_TR']) {
    const c = bodies.get(name);
    if (c) {
      amp.attach(c);
      c.userData.baseZ = c.position.z;
      cones.push(c);
    }
  }

  // 5. Kinematic orange U-bar kickstand + rubber desk sleeves (pivoting around exact clevis pin axis)
  const standPivot = new THREE.Group();
  standPivot.position.set(0, STAND_PIVOT_Y, STAND_PIVOT_Z);
  amp.add(standPivot);
  standPivot.updateWorldMatrix(true, true);
  for (const name of ['Kickstand', 'StandSleeveL', 'StandSleeveR']) {
    const m = bodies.get(name);
    if (m) {
      standPivot.attach(m);
      m.userData.control = 'stand';
      hitTargets.push(m);
    }
  }

  // --- Live Self-Luminous Dark-Glass OLED Overlays + Crisp Etched Panel Labels ---
  const oledGlassMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.05,
    metalness: 0.12,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
  });

  // Main NOW / NEXT OLED display flush on OledMainScreen (w = 0.032 -> overlay at 0.0335)
  const oled = makeCanvasTexture(512, 192);
  const oledMesh = addMesh(
    new THREE.PlaneGeometry(0.892, 0.312),
    new THREE.MeshBasicMaterial({ map: oled.texture, toneMapped: false }),
    -0.76, 0.125, 0.0335, deckGroup,
  );
  oledMesh.castShadow = false;
  oledMesh.receiveShadow = false;
  oledMesh.userData.control = 'oled';
  hitTargets.push(oledMesh);
  const oledGlass = addMesh(new THREE.PlaneGeometry(0.905, 0.325), oledGlassMat, -0.76, 0.125, 0.036, deckGroup);
  oledGlass.castShadow = false;
  oledGlass.receiveShadow = false;

  // Left & Right full-color SPI OLED effect artwork overlays
  const effectA = makeCanvasTexture(256, 240);
  const effectB = makeCanvasTexture(256, 240);
  for (const [ex, texture] of [[-1.06, effectA.texture], [1.06, effectB.texture]]) {
    const screen = addMesh(
      new THREE.PlaneGeometry(0.298, 0.278),
      new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }),
      ex, -0.215, 0.0335, deckGroup,
    );
    screen.castShadow = false;
    screen.receiveShadow = false;
    const glass = addMesh(new THREE.PlaneGeometry(0.308, 0.288), oledGlassMat, ex, -0.215, 0.036, deckGroup);
    glass.castShadow = false;
    glass.receiveShadow = false;
  }

  // Subtle status LED above Key 1
  const indicatorMaterial = new THREE.MeshStandardMaterial({
    color: '#6e7e78',
    emissive: '#f06a30',
    emissiveIntensity: 0.05,
    roughness: 0.35,
  });
  const indicator = addMesh(new THREE.CylinderGeometry(0.017, 0.017, 0.010, 20), indicatorMaterial, -0.11, 0.275, 0.012, deckGroup);
  indicator.rotation.x = Math.PI / 2;
  indicator.castShadow = false;

  // Etched brushed-deck "QUAD" mark + shell-surface "MIC", "DC IN", and rear "QUAD" marks
  flatLabel('QUAD', 0.40, 0.095, -1.01, 0.362, 0.0105, '#2b3336', '700 96px sans-serif', deckGroup, 'left');
  const micLabel = flatLabel('MIC', 0.25, 0.082, -1.09, 2.34, 1.003, FINISHES.cream.label, '700 96px sans-serif', amp);
  const dcLabel = flatLabel('DC IN', 0.34, 0.09, 1.04, 2.975, -1.003, FINISHES.cream.label, '700 84px sans-serif', amp);
  dcLabel.mesh.rotation.y = Math.PI;
  const rearWordmark = flatLabel('QUAD', 0.56, 0.13, 0, 2.05, -1.003, FINISHES.cream.label, '700 88px sans-serif', amp);
  rearWordmark.mesh.rotation.y = Math.PI;

  function applyTilt(angle) {
    currentTilt = angle;
    ampPivot.rotation.x = -currentTilt;
    standPivot.rotation.x = solveStandAngle(currentTilt) - STAND_BUILT_ANGLE;
  }
  applyTilt(currentTilt);

  // --- Ground plane, grid, and soft contact shadow ---
  const ground = addMesh(new THREE.PlaneGeometry(90, 90), mat('#e5e9df', 0.95), 0, 0, 0, scene);
  ground.rotation.x = -Math.PI / 2;
  ground.castShadow = false;

  const grid = new THREE.Group();
  scene.add(grid);
  const gridMaterial = new THREE.MeshBasicMaterial({ color: '#99a58e', transparent: true, opacity: 0.24, depthWrite: false });
  for (let i = -16; i <= 16; i++) {
    const width = i % 4 === 0 ? 0.018 : 0.010;
    const a = addMesh(new THREE.PlaneGeometry(width, 24), gridMaterial, i * 0.75, 0.006, 0, grid);
    a.rotation.x = -Math.PI / 2;
    a.castShadow = false;
    const b = addMesh(new THREE.PlaneGeometry(24, width), gridMaterial, 0, 0.006, i * 0.75, grid);
    b.rotation.x = -Math.PI / 2;
    b.castShadow = false;
  }

  const shadowTex = makeCanvasTexture(256, 256);
  const gradient = shadowTex.ctx.createRadialGradient(128, 128, 18, 128, 128, 124);
  gradient.addColorStop(0, '#25302166');
  gradient.addColorStop(0.5, '#2530212c');
  gradient.addColorStop(1, '#25302100');
  shadowTex.ctx.fillStyle = gradient;
  shadowTex.ctx.fillRect(0, 0, 256, 256);
  shadowTex.texture.needsUpdate = true;
  const shadow = addMesh(
    new THREE.PlaneGeometry(5.0, 4.6),
    new THREE.MeshBasicMaterial({ map: shadowTex.texture, transparent: true, depthWrite: false }),
    0.05, 0.010, -0.55, scene,
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.castShadow = false;

  // --- Camera framing ---
  function setView(view = 'perspective') {
    currentView = ['front', 'back', 'perspective'].includes(view) ? view : 'perspective';
    controls.enableDamping = false;
    controls.update();
    const ratio = Math.max(0.25, container.clientWidth / Math.max(1, container.clientHeight));
    const fit = Math.max(1, 0.96 / ratio);
    const offset = currentView === 'front' ? new THREE.Vector3(0, 0.55, 8.4)
      : currentView === 'back' ? new THREE.Vector3(-3.9, 2.05, -9.0)
        : new THREE.Vector3(4.1, 2.05, 7.6);
    controls.target.set(0, currentView === 'back' ? 1.76 : 1.90, currentView === 'back' ? -0.45 : -0.05);
    camera.position.copy(controls.target).add(offset.multiplyScalar(fit));
    controls.update();
    controls.enableDamping = true;
    viewTouched = false;
    render();
  }

  function resize() {
    if (disposed) return;
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!viewTouched) setView(currentView);
    else render();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);

  // --- Pointer interaction & raycasting ---
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const dragPlane = new THREE.Plane();
  const dragPoint = new THREE.Vector3();
  const planeNormal = new THREE.Vector3();
  const planeOrigin = new THREE.Vector3();
  const localPoint = new THREE.Vector3();

  function ray(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
  }

  function hitControl() {
    const hit = raycaster.intersectObjects(hitTargets, false)[0];
    if (!hit) return null;
    if (cabinetMesh) {
      const cover = raycaster.intersectObject(cabinetMesh, false)[0];
      if (cover && cover.distance < hit.distance - 0.008) return null;
    }
    return hit;
  }

  function dragMorph(event) {
    ray(event);
    deckGroup.updateWorldMatrix(true, false);
    planeNormal.set(0, 0, 1).transformDirection(deckGroup.matrixWorld);
    planeOrigin.set(0, faderY, 0.08).applyMatrix4(deckGroup.matrixWorld);
    dragPlane.setFromNormalAndCoplanarPoint(planeNormal, planeOrigin);
    if (raycaster.ray.intersectPlane(dragPlane, dragPoint)) {
      localPoint.copy(dragPoint);
      deckGroup.worldToLocal(localPoint);
      state.morph = clamp((localPoint.x + faderTravelHalf) / (faderTravelHalf * 2));
      callbacks.onMorph?.(state.morph);
      render();
    }
  }

  function onPointerDown(event) {
    if (event.button !== 0 || disposed) return;
    ray(event);
    const hit = hitControl();
    if (!hit) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    controls.enabled = false;
    const type = hit.object.userData.control;
    dragging = { type, id: event.pointerId, y: event.clientY, volume: state.volume };
    canvas.setPointerCapture(event.pointerId);
    if (type === 'preset') {
      callbacks.onSelectPreset?.(hit.object.userData.preset);
    } else if (type === 'oled') {
      const nextIndex = Number.isInteger(state.presetSlot) && state.presetSlot >= 1 && state.presetSlot <= 5
        ? state.presetSlot % 5
        : 0;
      callbacks.onSelectPreset?.(nextIndex);
    } else if (type === 'stand') {
      standDeployed = !standDeployed;
      targetTilt = standDeployed ? TILT_DEPLOYED : TILT_LEVEL;
      if (reducedMotion) applyTilt(targetTilt);
      render();
    } else if (type === 'morph') {
      dragMorph(event);
    }
  }

  function onPointerMove(event) {
    if (disposed) return;
    if (!dragging) {
      ray(event);
      const hit = hitControl();
      const ctrl = hit?.object?.userData?.control;
      canvas.style.cursor = ctrl === 'morph' ? 'ew-resize'
        : ctrl === 'volume' ? 'ns-resize'
          : ctrl ? 'pointer' : 'grab';
      return;
    }
    if (event.pointerId !== dragging.id) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (dragging.type === 'morph') dragMorph(event);
    if (dragging.type === 'volume') {
      state.volume = clamp(dragging.volume + (dragging.y - event.clientY) / 180);
      callbacks.onVolume?.(state.volume);
      render();
    }
  }

  function onPointerUp(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    event.stopImmediatePropagation();
    dragging = null;
    controls.enabled = true;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  }

  canvas.addEventListener('pointerdown', onPointerDown, true);
  canvas.addEventListener('pointermove', onPointerMove, true);
  canvas.addEventListener('pointerup', onPointerUp, true);
  canvas.addEventListener('pointercancel', onPointerUp, true);
  canvas.addEventListener('lostpointercapture', onPointerUp, true);

  function repaintShellLabels() {
    const labelColor = FINISHES[finish].label;
    for (const [entry, text] of [[micLabel, 'MIC'], [dcLabel, 'DC IN'], [rearWordmark, 'QUAD']]) {
      const { canvas: c, ctx, texture } = entry.label;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.fillStyle = labelColor;
      ctx.font = entry.font;
      ctx.textAlign = entry.align;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, c.width / 2, c.height / 2);
      texture.needsUpdate = true;
    }
  }

  function render() {
    if (disposed) return;
    if (Math.abs(targetTilt - currentTilt) > 0.0008) {
      applyTilt(currentTilt + (targetTilt - currentTilt) * 0.22);
    } else if (currentTilt !== targetTilt) {
      applyTilt(targetTilt);
    }

    if (faderMesh) {
      faderMesh.position.x = faderMesh.userData.baseX + (-faderTravelHalf + clamp(state.morph) * (faderTravelHalf * 2));
    }
    knobPivot.rotation.z = 2.25 - clamp(state.volume) * 4.5;

    const screenKey = [state.presetSlot, state.queuedPresetSlot, state.bypass, state.playing, Math.floor(state.beat || 0)].join(':');
    if (screenKey !== lastScreen) {
      paintOLED(oled.ctx, state);
      oled.texture.needsUpdate = true;
      lastScreen = screenKey;
    }

    for (let i = 0; i < presetKeys.length; i++) {
      const active = !state.bypass && state.presetSlot === i + 1;
      presetKeys[i].position.z = presetKeys[i].userData.baseZ - (active ? 0.018 : 0);
    }

    const effectKey = `${state.presetA}:${state.presetB}`;
    if (effectKey !== lastEffects) {
      paintEffect(effectA.ctx, state.presetA, false);
      paintEffect(effectB.ctx, state.presetB, true);
      effectA.texture.needsUpdate = effectB.texture.needsUpdate = true;
      lastEffects = effectKey;
    }

    const energy = state.playing ? clamp(state.level * 3) : 0;
    for (const cone of cones) {
      cone.position.z = cone.userData.baseZ + (reducedMotion ? 0 : energy * 0.020);
    }
    indicatorMaterial.emissiveIntensity = state.playing ? 0.9 + energy * 0.8 : 0.06;

    controls.update();
    renderer.render(scene, camera);
  }

  resize();
  setView('perspective');

  return {
    renderer: 'webgl',
    setMorph(value) { state.morph = clamp(value); render(); },
    setAppearance(value) {
      if (!FINISHES[value]) return;
      finish = value;
      if (cabinetMesh?.material) cabinetMesh.material.color.set(FINISHES[finish].shell);
      for (const name of ['Handle', 'Kickstand', 'FaderCarriage', 'Key4']) {
        const m = bodies.get(name);
        if (m?.material) m.material.color.set(FINISHES[finish].accent);
      }
      repaintShellLabels();
      render();
    },
    setView,
    setGrid(value) { grid.visible = Boolean(value); render(); },
    update(next = {}) {
      for (const key of ['level', 'playing', 'morph', 'volume', 'beat', 'presetA', 'presetB', 'queuedMorph', 'presetSlot', 'queuedPresetSlot', 'bypass']) {
        if (Object.hasOwn(next, key)) state[key] = next[key];
      }
      render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      resizeObserver.disconnect();
      controls.dispose();
      canvas.removeEventListener('pointerdown', onPointerDown, true);
      canvas.removeEventListener('pointermove', onPointerMove, true);
      canvas.removeEventListener('pointerup', onPointerUp, true);
      canvas.removeEventListener('pointercancel', onPointerUp, true);
      canvas.removeEventListener('lostpointercapture', onPointerUp, true);
      const geometries = new Set();
      const mats = new Set();
      const textures = new Set();
      scene.traverse(object => {
        if (object.geometry) geometries.add(object.geometry);
        for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
          if (!material) continue;
          mats.add(material);
          for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
        }
      });
      geometries.forEach(g => g.dispose());
      textures.forEach(t => t.dispose());
      mats.forEach(m => m.dispose());
      envTarget.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

// A deliberate, interactive Canvas2D fallback matching the OLED & rear kickstand hardware design.
function createFlatScene(container, callbacks) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  canvas.setAttribute('aria-label', 'QUAD amplifier illustration. Drag its orange slider to blend tones.');
  canvas.setAttribute('role', 'img');
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  let state = initialState();
  let finish = 'cream';
  let grid = true;
  let view = 'perspective';
  let disposed = false;
  let drag = null;
  let scale = 1, originX = 0, originY = 0, width = 1, height = 1;

  const oledCanvas = document.createElement('canvas');
  oledCanvas.width = 512;
  oledCanvas.height = 192;
  const oledCtx = oledCanvas.getContext('2d');

  const effACanvas = document.createElement('canvas');
  effACanvas.width = 256;
  effACanvas.height = 240;
  const effACtx = effACanvas.getContext('2d');

  const effBCanvas = document.createElement('canvas');
  effBCanvas.width = 256;
  effBCanvas.height = 240;
  const effBCtx = effBCanvas.getContext('2d');

  const roundRect = (x, y, w, h, radius, fill, stroke) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 0.015; ctx.stroke(); }
  };

  function draw() {
    if (disposed || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#eceee6';
    ctx.fillRect(0, 0, width, height);

    scale = Math.min(width / 4.4, height / 4.9);
    originX = width * 0.50;
    originY = height * 0.89;

    if (grid) {
      ctx.strokeStyle = '#ccd3c3';
      ctx.lineWidth = 1;
      for (let i = -14; i <= 14; i++) {
        ctx.beginPath();
        ctx.moveTo(originX + i * 30, height * 0.48);
        ctx.lineTo(originX + i * 90, height);
        ctx.stroke();
      }
      for (let i = 0; i < 10; i++) {
        const y = height * 0.48 + (i / 10) ** 1.7 * height * 0.52;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
    }

    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(scale, scale);
    const p = FINISHES[finish];

    const shade = ctx.createRadialGradient(0.05, 0.06, 0.1, 0.05, 0.06, 2.2);
    shade.addColorStop(0, '#35442b42');
    shade.addColorStop(1, '#35442b00');
    ctx.save();
    ctx.scale(1, 0.22);
    ctx.fillStyle = shade;
    ctx.fillRect(-2.3, -2.3, 4.6, 4.6);
    ctx.restore();

    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 0.082;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-1.54, -3.02);
    ctx.lineTo(-1.54, -3.74);
    ctx.quadraticCurveTo(-1.54, -4.04, -1.24, -4.04);
    ctx.lineTo(1.24, -4.04);
    ctx.quadraticCurveTo(1.54, -4.04, 1.54, -3.74);
    ctx.lineTo(1.54, -3.02);
    ctx.stroke();

    for (const fx of [-1.04, 1.04]) roundRect(fx - 0.17, -0.24, 0.34, 0.24, 0.08, '#282d2b');

    if (view === 'perspective') roundRect(-1.32, -3.48, 3.04, 3.30, 0.20, p.edge);
    roundRect(-1.50, -3.54, 3.00, 3.32, 0.18, p.shell, p.edge);

    if (view === 'back') {
      roundRect(-1.35, -3.40, 2.70, 3.02, 0.08, p.shell, p.edge);
      ctx.fillStyle = p.label;
      ctx.textAlign = 'center';
      ctx.font = 'bold 0.085px sans-serif';
      ctx.fillText('DC IN', -1.04, -3.18);
      roundRect(-1.16, -3.12, 0.24, 0.22, 0.03, '#1d2322');
      ctx.beginPath();
      ctx.arc(-1.04, -3.01, 0.055, 0, Math.PI * 2);
      ctx.fillStyle = '#0c1010';
      ctx.fill();
      for (const vx of [-0.46, 0.18, 0.82]) {
        for (let row = 0; row < 6; row++) roundRect(vx - 0.26, -3.24 + row * 0.095, 0.52, 0.042, 0.015, '#141918');
      }
      ctx.fillStyle = p.label;
      ctx.font = 'bold 0.15px sans-serif';
      ctx.fillText('QUAD', 0, -2.27);
      roundRect(-0.77, -1.54, 1.54, 1.08, 0.05, p.shell, p.edge);
      for (const bx of [-0.95, 0.95]) roundRect(bx - 0.075, -1.92, 0.15, 0.25, 0.025, '#bcc2be');
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 0.068;
      ctx.beginPath();
      ctx.moveTo(-0.95, -1.79);
      ctx.lineTo(-0.95, -0.18);
      ctx.quadraticCurveTo(-0.95, -0.05, -0.81, -0.05);
      ctx.lineTo(0.81, -0.05);
      ctx.quadraticCurveTo(0.95, -0.05, 0.95, -0.18);
      ctx.lineTo(0.95, -1.79);
      ctx.stroke();
      for (const rx of [-0.62, 0.62]) roundRect(rx - 0.14, -0.10, 0.28, 0.10, 0.04, '#242928');
    } else {
      roundRect(-1.58, -2.76, 0.09, 0.18, 0.03, '#222726');
      for (const gx of [-0.58, 0.58]) {
        for (const gy of [-0.86, -2.02]) {
          ctx.beginPath();
          ctx.arc(gx, gy, 0.50, 0, Math.PI * 2);
          ctx.fillStyle = p.edge;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(gx, gy, 0.47, 0, Math.PI * 2);
          ctx.fillStyle = '#141a18';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(gx, gy, 0.34, 0, Math.PI * 2);
          ctx.strokeStyle = '#313936';
          ctx.lineWidth = 0.035;
          ctx.stroke();
          for (let r = -5; r <= 5; r++) {
            const dy = r * 0.078;
            const half = Math.sqrt(Math.max(0, 0.46 ** 2 - dy ** 2));
            if (half > 0.05) roundRect(gx - half, gy + dy - 0.016, half * 2, 0.032, 0.012, p.shell);
          }
        }
      }
      ctx.beginPath();
      ctx.arc(0, -1.44, 0.095, 0, Math.PI * 2);
      ctx.fillStyle = p.edge;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -1.44, 0.068, 0, Math.PI * 2);
      ctx.fillStyle = '#152730';
      ctx.fill();

      ctx.fillStyle = p.label;
      ctx.textAlign = 'left';
      ctx.font = 'bold 0.072px sans-serif';
      ctx.fillText('MIC', -1.21, -2.53);
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        ctx.arc(-0.94 + i * 0.038, -2.555, 0.011, 0, Math.PI * 2);
        ctx.fillStyle = '#1a201e';
        ctx.fill();
      }

      const deckGrad = ctx.createLinearGradient(-1.37, -3.46, 1.37, -2.64);
      deckGrad.addColorStop(0, '#dde1df');
      deckGrad.addColorStop(0.5, '#cdd3d1');
      deckGrad.addColorStop(1, '#dce0de');
      roundRect(-1.37, -3.46, 2.74, 0.82, 0.045, deckGrad, '#9ca4a2');
      ctx.fillStyle = '#2d3538';
      ctx.textAlign = 'left';
      ctx.font = 'bold 0.105px sans-serif';
      ctx.fillText('QUAD', -1.20, -3.34);

      roundRect(-1.24, -3.31, 0.96, 0.36, 0.025, '#0c1012');
      paintOLED(oledCtx, state);
      ctx.drawImage(oledCanvas, -1.21, -3.29, 0.90, 0.32);

      for (let i = 0; i < 4; i++) {
        const kx = -0.11 + i * 0.195;
        roundRect(kx - 0.082, -3.27, 0.164, 0.164, 0.02, '#141918');
        roundRect(kx - 0.073, -3.26, 0.146, 0.146, 0.02, KEY_COLORS[i]);
      }

      ctx.save();
      ctx.translate(0.96, -3.18);
      ctx.rotate(-2.25 + state.volume * 4.5);
      const metalGrad = ctx.createLinearGradient(-0.18, -0.18, 0.18, 0.18);
      metalGrad.addColorStop(0, '#f2f4f2');
      metalGrad.addColorStop(0.5, '#aeb5b2');
      metalGrad.addColorStop(1, '#dfe3e1');
      ctx.beginPath();
      ctx.arc(0, 0, 0.195, 0, Math.PI * 2);
      ctx.fillStyle = metalGrad;
      ctx.fill();
      roundRect(-0.010, -0.155, 0.020, 0.095, 0.006, '#232828');
      ctx.restore();

      paintEffect(effACtx, state.presetA, false);
      paintEffect(effBCtx, state.presetB, true);
      roundRect(-1.23, -2.98, 0.34, 0.31, 0.024, '#0c1012');
      ctx.drawImage(effACanvas, -1.21, -2.965, 0.30, 0.28);
      roundRect(0.89, -2.98, 0.34, 0.31, 0.024, '#0c1012');
      ctx.drawImage(effBCanvas, 0.91, -2.965, 0.30, 0.28);

      roundRect(-0.78, -2.85, 1.56, 0.056, 0.02, '#101514');
      const cx = -0.59 + clamp(state.morph) * 1.18;
      roundRect(cx - 0.18, -2.89, 0.36, 0.132, 0.024, p.accent);
    }
    ctx.restore();
  }

  function resize() {
    width = Math.max(1, container.clientWidth);
    height = Math.max(1, container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    draw();
  }

  function position(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - originX) / scale,
      y: -(event.clientY - rect.top - originY) / scale,
    };
  }

  function pointerDown(event) {
    if (view === 'back' || event.button !== 0) return;
    const p = position(event);
    if (Math.abs(p.x) < 0.86 && Math.abs(p.y - 2.82) < 0.18) {
      drag = { type: 'morph', id: event.pointerId };
    } else if (Math.hypot(p.x - 0.96, p.y - 3.18) < 0.26) {
      drag = { type: 'volume', id: event.pointerId, y: event.clientY, volume: state.volume };
    } else if (p.y > 3.08 && p.y < 3.30 && p.x > -0.21 && p.x < 0.58) {
      callbacks.onSelectPreset?.(Math.min(3, Math.max(0, Math.round((p.x + 0.11) / 0.195))));
    } else if (p.y > 2.96 && p.y < 3.32 && p.x > -1.24 && p.x < -0.28) {
      const nextIdx = Number.isInteger(state.presetSlot) && state.presetSlot >= 1 && state.presetSlot <= 5 ? state.presetSlot % 5 : 0;
      callbacks.onSelectPreset?.(nextIdx);
    }
    if (drag) {
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      pointerMove(event);
    }
  }

  function pointerMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.type === 'morph') {
      state.morph = clamp((position(event).x + 0.59) / 1.18);
      callbacks.onMorph?.(state.morph);
    } else {
      state.volume = clamp(drag.volume + (drag.y - event.clientY) / 180);
      callbacks.onVolume?.(state.volume);
    }
    draw();
  }

  function pointerUp(event) {
    if (!drag || drag.id !== event.pointerId) return;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    drag = null;
  }

  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);
  canvas.addEventListener('lostpointercapture', pointerUp);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  return {
    renderer: '2d',
    setMorph(value) { state.morph = clamp(value); draw(); },
    setAppearance(value) { if (FINISHES[value]) finish = value; draw(); },
    setView(value) { view = value; draw(); },
    setGrid(value) { grid = Boolean(value); draw(); },
    update(next = {}) { state = { ...state, ...next }; draw(); },
    dispose() {
      disposed = true;
      observer.disconnect();
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', pointerUp);
      canvas.removeEventListener('lostpointercapture', pointerUp);
      canvas.remove();
    },
  };
}
