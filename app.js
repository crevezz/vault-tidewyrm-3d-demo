import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { FRONT, BACK } from "./assets/cards.js";
import { LABEL_FRONT, LABEL_BACK } from "./assets/labels.js";

const canvas = document.getElementById("view");
const loaderEl = document.getElementById("loader");
const failEl = document.getElementById("fail");

const mobile = matchMedia("(pointer: coarse), (max-width: 800px)").matches;

const CARD_W = 2.5;
const CARD_H = 2.5 * (1400 / 1015);
const CARD_D = 0.02;
const LIP = 0.1;
const SLAB_W = CARD_W + LIP * 2;
const LABEL_W = CARD_W + 0.02;
const LABEL_H = 1.18;
const LABEL_D = 0.012;
const GAP = 0.065;
const PAD_TOP = 0.085;
const PAD_BOT = 0.1;
const SLAB_H = PAD_TOP + LABEL_H + GAP + CARD_H + PAD_BOT;
const SLAB_D = 0.3;
const CORNER = 0.1;

const BASE_ROT_Y = 0.42;
const BASE_ROT_X = -0.12;
let BASE_ZOOM = 10;
let MIN_ZOOM = 6;
let MAX_ZOOM = 16;

const state = {
  rotY: BASE_ROT_Y,
  rotX: BASE_ROT_X,
  velY: 0,
  velX: 0,
  zoom: BASE_ZOOM,
  targetZoom: BASE_ZOOM,
  pointers: new Map(),
  lastPinch: 0,
  lastX: 0,
  lastY: 0,
  lastT: 0,
  lastTap: 0,
  lastTapX: 0,
  lastTapY: 0,
  lastInteract: performance.now(),
  dragging: false,
  ready: false,
};

let renderer, scene, camera, slab, frontMat, envMap;

function fail(message) {
  failEl.querySelector("p").innerHTML = message;
  failEl.classList.add("show");
  loaderEl.classList.add("hide");
}

function loadTexture(url) {
  return new Promise((resolve, reject) => {
    const loader = new THREE.TextureLoader();
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        resolve(tex);
      },
      undefined,
      (err) => reject(err)
    );
  });
}

function createHoloMaterial(map) {
  const mat = new THREE.MeshPhysicalMaterial({
    map,
    roughness: 0.34,
    metalness: 0.06,
    iridescence: 0.4,
    iridescenceIOR: 1.3,
    iridescenceThicknessRange: [140, 380],
    clearcoat: 0.55,
    clearcoatRoughness: 0.22,
    envMapIntensity: 0.7,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAngle = { value: 0 };
    mat.userData.shader = shader;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uAngle;
        vec3 foilRamp(float t) {
          return 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + t));
        }`
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        vec2 uv = vMapUv;
        float sweep = uv.x * 1.85 + uv.y * 0.55 + uAngle * 0.6;
        vec3 foil = foilRamp(sweep);
        float luma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        float border = smoothstep(0.42, 0.9, luma);
        float streak = pow(abs(sin((uv.x * 2.05 + uv.y * 0.3 + uAngle) * 3.14159)), 22.0);
        float wash = 0.08 * border + 0.028 + 0.22 * streak * (0.2 + 0.8 * border);
        diffuseColor.rgb += foil * wash;`
      );
  };
  return mat;
}

function makeGlass() {
  return new THREE.MeshPhysicalMaterial({
    color: 0xf7fbff,
    metalness: 0,
    roughness: 0.04,
    transmission: 1,
    transparent: true,
    opacity: 1,
    thickness: 0.35,
    ior: 1.5,
    envMapIntensity: 1.25,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    attenuationColor: new THREE.Color(0xeef6ff),
    attenuationDistance: 4.0,
    specularIntensity: 1,
    specularColor: 0xffffff,
  });
}

function buildSlab(textures) {
  const group = new THREE.Group();
  const glass = makeGlass();

  const shell = new THREE.Mesh(
    new RoundedBoxGeometry(SLAB_W, SLAB_H, SLAB_D, 6, CORNER),
    glass
  );
  shell.renderOrder = 1;
  group.add(shell);

  const labelY = SLAB_H / 2 - PAD_TOP - LABEL_H / 2;
  const cardY = -SLAB_H / 2 + PAD_BOT + CARD_H / 2;
  const barY = labelY - LABEL_H / 2 - GAP / 2;

  const sideCard = new THREE.MeshStandardMaterial({
    color: 0xcbbd9d,
    roughness: 0.7,
    metalness: 0,
  });
  frontMat = createHoloMaterial(textures.front);
  const backMat = new THREE.MeshPhysicalMaterial({
    map: textures.back,
    roughness: 0.38,
    metalness: 0.05,
    clearcoat: 0.25,
    clearcoatRoughness: 0.4,
    envMapIntensity: 0.5,
  });
  const cardGeom = new RoundedBoxGeometry(CARD_W, CARD_H, CARD_D, 2, 0.06);
  const card = new THREE.Mesh(cardGeom, [
    sideCard,
    sideCard,
    sideCard,
    sideCard,
    frontMat,
    backMat,
  ]);
  card.position.set(0, cardY, 0);
  group.add(card);

  const sideLabel = new THREE.MeshStandardMaterial({
    color: 0x050608,
    roughness: 0.5,
    metalness: 0,
  });
  const labelFront = new THREE.MeshPhysicalMaterial({
    map: textures.labelFront,
    roughness: 0.35,
    metalness: 0.05,
    clearcoat: 0.3,
    clearcoatRoughness: 0.3,
    envMapIntensity: 0.4,
  });
  const labelBack = new THREE.MeshPhysicalMaterial({
    map: textures.labelBack,
    roughness: 0.35,
    metalness: 0.05,
    clearcoat: 0.3,
    clearcoatRoughness: 0.3,
    envMapIntensity: 0.4,
  });
  const label = new THREE.Mesh(
    new RoundedBoxGeometry(LABEL_W, LABEL_H, LABEL_D, 2, 0.04),
    [sideLabel, sideLabel, sideLabel, sideLabel, labelFront, labelBack]
  );
  label.position.set(0, labelY, 0);
  group.add(label);

  const bar = new THREE.Mesh(
    new RoundedBoxGeometry(SLAB_W - 0.07, 0.05, SLAB_D - 0.12, 3, 0.02),
    new THREE.MeshPhysicalMaterial({
      color: 0xe8f2f8,
      metalness: 0,
      roughness: 0.08,
      transparent: true,
      opacity: 0.35,
      transmission: 0.45,
      thickness: 0.15,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.1,
    })
  );
  bar.position.set(0, barY, 0);
  group.add(bar);

  return group;
}

function setupRenderer() {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "high-performance",
    stencil: false,
  });
  const dpr = Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  renderer.setClearColor(0x07080b, 1);
}

function setupScene() {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.1, 50);
  camera.position.set(0, 0.08, state.zoom);
  camera.lookAt(0, -0.04, 0);
  scene.background = new THREE.Color(0x07080b);

  const pmrem = new THREE.PMREMGenerator(renderer);
  envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envMap;
  pmrem.dispose();

  const hemi = new THREE.HemisphereLight(0xb9d7ee, 0x161014, 0.55);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffffff, 0.95);
  key.position.set(3.2, 4.4, 6.2);
  scene.add(key);

  const rim = new THREE.DirectionalLight(0x7fe7ff, 0.35);
  rim.position.set(-4, 1.5, -3);
  scene.add(rim);

  const fill = new THREE.DirectionalLight(0xffe6c8, 0.2);
  fill.position.set(-2.5, -1.2, 4);
  scene.add(fill);

  const glowCanvas = document.createElement("canvas");
  glowCanvas.width = 512;
  glowCanvas.height = 512;
  const gctx = glowCanvas.getContext("2d");
  const grad = gctx.createRadialGradient(256, 256, 16, 256, 256, 250);
  grad.addColorStop(0, "rgba(28, 86, 118, 0.9)");
  grad.addColorStop(0.38, "rgba(14, 42, 60, 0.45)");
  grad.addColorStop(1, "rgba(7, 8, 11, 0)");
  gctx.fillStyle = grad;
  gctx.fillRect(0, 0, 512, 512);
  const glowMap = new THREE.CanvasTexture(glowCanvas);
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 12),
    new THREE.MeshBasicMaterial({
      map: glowMap,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    })
  );
  glow.position.set(0, 0, -2.6);
  scene.add(glow);
}

function bindControls() {
  const el = canvas;

  const noteInteract = () => {
    state.lastInteract = performance.now();
  };

  const pointerPos = (e) => ({ x: e.clientX, y: e.clientY, t: performance.now() });

  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    state.pointers.set(e.pointerId, pointerPos(e));
    if (state.pointers.size === 1) {
      state.dragging = true;
      state.velY = 0;
      state.velX = 0;
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      state.lastT = performance.now();
    } else if (state.pointers.size === 2) {
      const pts = [...state.pointers.values()];
      state.lastPinch = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      state.dragging = false;
    }
    noteInteract();
  });

  el.addEventListener("pointermove", (e) => {
    if (!state.pointers.has(e.pointerId)) return;
    state.pointers.set(e.pointerId, pointerPos(e));

    if (state.pointers.size === 2) {
      const pts = [...state.pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (state.lastPinch > 0) {
        const scale = state.lastPinch / dist;
        state.targetZoom = THREE.MathUtils.clamp(
          state.targetZoom * scale,
          MIN_ZOOM,
          MAX_ZOOM
        );
      }
      state.lastPinch = dist;
      noteInteract();
      return;
    }

    if (!state.dragging) return;
    const now = performance.now();
    const dx = e.clientX - state.lastX;
    const dy = e.clientY - state.lastY;
    const dt = Math.max(8, now - state.lastT);
    const sx = 0.0075;
    const sy = 0.0055;
    state.rotY += dx * sx;
    state.rotX += dy * sy;
    state.velY = (dx * sx) / (dt / 16.67);
    state.velX = (dy * sy) / (dt / 16.67);
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    state.lastT = now;
    noteInteract();
  });

  const endPointer = (e) => {
    const was = state.pointers.get(e.pointerId);
    state.pointers.delete(e.pointerId);
    if (state.pointers.size < 2) state.lastPinch = 0;
    if (state.pointers.size === 0) {
      state.dragging = false;
      if (was) {
        const now = performance.now();
        const dt = now - state.lastTap;
        const dist = Math.hypot(e.clientX - state.lastTapX, e.clientY - state.lastTapY);
        if (dt < 280 && dist < 28) {
          resetView();
        }
        state.lastTap = now;
        state.lastTapX = e.clientX;
        state.lastTapY = e.clientY;
      }
    } else if (state.pointers.size === 1) {
      const leftover = [...state.pointers.values()][0];
      state.dragging = true;
      state.lastX = leftover.x;
      state.lastY = leftover.y;
      state.lastT = leftover.t;
    }
  };

  el.addEventListener("pointerup", endPointer);
  el.addEventListener("pointercancel", endPointer);

  el.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = Math.exp(e.deltaY * 0.0012);
      state.targetZoom = THREE.MathUtils.clamp(state.targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
      noteInteract();
    },
    { passive: false }
  );

  el.addEventListener("contextmenu", (e) => e.preventDefault());

  window.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    state.lastInteract = performance.now();
  });
}

function resetView() {
  state.rotY = BASE_ROT_Y;
  state.rotX = BASE_ROT_X;
  state.velY = 0;
  state.velX = 0;
  state.targetZoom = BASE_ZOOM;
  state.lastInteract = performance.now();
}

function fitDistance() {
  const fov = camera.fov * Math.PI / 180;
  const fitH = SLAB_H * 1.32;
  const fitW = SLAB_W * 1.45;
  const distH = (fitH / 2) / Math.tan(fov / 2);
  const distW = (fitW / 2) / (Math.tan(fov / 2) * camera.aspect);
  return Math.max(distH, distW);
}

function applyFit(forceBase) {
  const fitted = fitDistance();
  const prevBase = BASE_ZOOM;
  BASE_ZOOM = fitted;
  MIN_ZOOM = fitted * 0.62;
  MAX_ZOOM = fitted * 1.55;
  if (forceBase) {
    state.targetZoom = BASE_ZOOM;
    state.zoom = BASE_ZOOM;
  } else {
    // keep the user's relative zoom when the window size changes
    const rel = prevBase ? state.targetZoom / prevBase : 1;
    state.targetZoom = THREE.MathUtils.clamp(BASE_ZOOM * rel, MIN_ZOOM, MAX_ZOOM);
  }
}

function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  applyFit(false);
}

function clampX() {
  const limit = Math.PI / 2 - 0.2;
  state.rotX = THREE.MathUtils.clamp(state.rotX, -limit, limit);
}

function tick(now) {
  requestAnimationFrame(tick);
  const idleFor = now - state.lastInteract;
  const dragging = state.dragging || state.pointers.size > 0;

  if (!dragging) {
    state.rotY += state.velY;
    state.rotX += state.velX;
    state.velY *= 0.94;
    state.velX *= 0.94;
    if (Math.abs(state.velY) < 0.00008) state.velY = 0;
    if (Math.abs(state.velX) < 0.00008) state.velX = 0;

    if (idleFor > 2200 && Math.abs(state.velY) < 0.002) {
      const ease = Math.min(1, (idleFor - 2200) / 900);
      state.rotY += 0.22 * ease * 0.016;
    }
  }

  clampX();
  state.zoom += (state.targetZoom - state.zoom) * 0.16;

  if (slab) {
    slab.rotation.y = state.rotY;
    slab.rotation.x = state.rotX;
  }
  camera.position.z = state.zoom;
  camera.position.y = 0.08;
  camera.lookAt(0, -0.04, 0);

  if (frontMat && frontMat.userData.shader) {
    frontMat.userData.shader.uniforms.uAngle.value = state.rotY * 1.4 + state.rotX * 0.5;
  }

  renderer.render(scene, camera);

  if (state.ready && !window.__VAULT_READY) {
    window.__VAULT_READY = true;
  }
}

window.__VAULT_SET_ANGLE = (y, x) => {
  state.rotY = y;
  state.rotX = x ?? state.rotX;
  state.velY = 0;
  state.velX = 0;
  state.lastInteract = performance.now();
};

window.__VAULT_RESET = resetView;

async function main() {
  try {
    if (!window.WebGLRenderingContext) {
      fail("This demo needs a browser with WebGL.<br />Try opening the link in Chrome or Safari.");
      return;
    }
    setupRenderer();
    setupScene();

    const [front, back, labelFront, labelBack] = await Promise.all([
      loadTexture(FRONT),
      loadTexture(BACK),
      loadTexture(LABEL_FRONT),
      loadTexture(LABEL_BACK),
    ]);

    slab = buildSlab({ front, back, labelFront, labelBack });
    slab.rotation.y = state.rotY;
    slab.rotation.x = state.rotX;
    scene.add(slab);

    bindControls();
    onResize();
    applyFit(true);
    state.ready = true;
    requestAnimationFrame(tick);
    requestAnimationFrame(() => loaderEl.classList.add("hide"));
  } catch (err) {
    console.error(err);
    fail("The 3D slab could not load. Check your connection and try again.");
  }
}

main();
