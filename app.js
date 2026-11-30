import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { FilesetResolver, HandLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./service-worker.js').catch(() => {});
}

let deferredPrompt = null;
const btnInstall = document.getElementById('btn-install');
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  btnInstall.classList.remove('hidden');
});
btnInstall.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  await deferredPrompt.prompt();
  deferredPrompt = null;
  btnInstall.classList.add('hidden');
});

const container = document.getElementById('webgl-container');
const video = document.getElementById('camera-feed');
const handCanvas = document.getElementById('hand-overlay');
const vrCamSplit = document.getElementById('vr-camera-split');
const vrCamLeft = document.getElementById('vr-cam-left');
const vrCamRight = document.getElementById('vr-cam-right');
const readout = document.getElementById('part-readout');

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0e14);

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.02, 40);
camera.position.set(0, 0.08, 0.58);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.localClippingEnabled = true;
container.appendChild(renderer.domElement);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();

const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.2);
keyLight.position.set(2, 3, 2);
scene.add(keyLight);
scene.add(new THREE.HemisphereLight(0xbae6fd, 0x0f172a, 0.8));

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

// Procedural Meta Quest 3 Parts
const cadGroup = new THREE.Group();
scene.add(cadGroup);
const parts = [];

function addPart(id, name, mesh, explodeVec, isShell = false) {
  const g = new THREE.Group();
  g.add(mesh);
  g.userData = { id, name, basePos: mesh.position.clone(), explodeVec: new THREE.Vector3(...explodeVec), manualOffset: new THREE.Vector3(), isShell };
  mesh.position.set(0, 0, 0);
  g.position.copy(g.userData.basePos);
  cadGroup.add(g);
  parts.push(g);
}

const matWhite = new THREE.MeshPhysicalMaterial({ color: 0xf1f5f9, roughness: 0.42, clearcoat: 0.2 });
const matDark = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.25, metalness: 0.5 });
const matPCB = new THREE.MeshStandardMaterial({ color: 0x0b3a2e, roughness: 0.45, metalness: 0.3 });
const matLens = new THREE.MeshPhysicalMaterial({ color: 0xdbeafe, roughness: 0.08, transparent: true, opacity: 0.65 });
const matFabric = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.9 });

const visor = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.14, 0.06), matWhite);
visor.position.set(0, 0, 0.06);
addPart('front_visor', 'Visor Frontal', visor, [0, 0, 0.24], true);

const pcb = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 0.01), matPCB);
pcb.position.set(0, 0, 0.02);
addPart('pcb_mainboard', 'Placa Lógica XR2 Gen 2', pcb, [0, 0.12, 0.08]);

const lensL = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.012, 32), matLens);
lensL.rotation.x = Math.PI / 2;
lensL.position.set(-0.065, 0, -0.01);
addPart('lens_left', 'Lente Pancake Esq.', lensL, [-0.14, 0, -0.08]);

const lensR = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.012, 32), matLens);
lensR.rotation.x = Math.PI / 2;
lensR.position.set(0.065, 0, -0.01);
addPart('lens_right', 'Lente Pancake Dir.', lensR, [0.14, 0, -0.08]);

const camCenter = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.055, 0.014), matDark);
camCenter.position.set(0, 0, 0.10);
addPart('cam_center', 'Sensor Profundidade ToF', camCenter, [0, 0.08, 0.34]);

const strap = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.012, 10, 32, Math.PI), matFabric);
strap.rotation.x = Math.PI / 2;
strap.rotation.z = Math.PI;
strap.position.set(0, 0.01, -0.04);
addPart('head_strap', 'Alça e Suporte', strap, [0, 0.05, -0.26], true);

// Floating 3D Virtual Button in the air
const vBtn = new THREE.Mesh(
  new THREE.BoxGeometry(0.14, 0.05, 0.015),
  new THREE.MeshStandardMaterial({ color: 0x06b6d4, emissive: 0x083344 })
);
vBtn.position.set(0.28, 0.13, 0.05);
vBtn.userData.isVirtualButton = true;
scene.add(vBtn);

let exploded = false;
let explodeAmt = 0;
let xray = false;
let vrMode = false;
let passthrough = false;
let handLandmarker = null;
let grabbedPart = null;
let wasPinching = false;

const raycaster = new THREE.Raycaster();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const hitPoint = new THREE.Vector3();

function toggleExplode() {
  exploded = !exploded;
  vBtn.material.color.setHex(exploded ? 0xf59e0b : 0x06b6d4);
  document.getElementById('btn-explode').classList.toggle('active', exploded);
}

document.getElementById('btn-explode').onclick = toggleExplode;
document.getElementById('btn-assemble').onclick = () => {
  exploded = false;
  parts.forEach((p) => p.userData.manualOffset.set(0, 0, 0));
  document.getElementById('btn-explode').classList.remove('active');
};
document.getElementById('btn-xray').onclick = (e) => {
  xray = !xray;
  e.target.classList.toggle('active', xray);
  parts.forEach((p) => {
    if (p.userData.isShell) {
      p.traverse((c) => {
        if (c.isMesh) {
          c.material.transparent = xray;
          c.material.opacity = xray ? 0.22 : 1.0;
          c.material.wireframe = xray;
        }
      });
    }
  });
};

// Gyroscope & VR Box Stereo
let alpha = 0, beta = 0, gamma = 0;
window.addEventListener('deviceorientation', (e) => {
  if (e.alpha !== null) {
    alpha = THREE.MathUtils.degToRad(e.alpha);
    beta = THREE.MathUtils.degToRad(e.beta);
    gamma = THREE.MathUtils.degToRad(e.gamma);
  }
});

document.getElementById('btn-vr').onclick = async (e) => {
  if (typeof DeviceOrientationEvent?.requestPermission === 'function') {
    try { await DeviceOrientationEvent.requestPermission(); } catch {}
  }
  vrMode = !vrMode;
  e.target.classList.toggle('active', vrMode);
  controls.enabled = !vrMode;
  vrCamSplit.classList.toggle('hidden', !(vrMode && passthrough));
};

document.getElementById('btn-passthrough').onclick = async (e) => {
  passthrough = !passthrough;
  e.target.classList.toggle('active', passthrough);
  if (passthrough) {
    scene.background = null;
    video.style.display = 'block';
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
    video.srcObject = stream;
    if (!handLandmarker) {
      const vision = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm');
      handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 2
      });
    }
  } else {
    scene.background = new THREE.Color(0x0b0e14);
    video.style.display = 'none';
    video.srcObject?.getTracks().forEach((t) => t.stop());
  }
  vrCamSplit.classList.toggle('hidden', !(vrMode && passthrough));
};

document.getElementById('file-cad').onchange = async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const ext = file.name.split('.').pop().toLowerCase();
  const obj = ext === 'obj'
    ? await new OBJLoader().loadAsync(url)
    : (await new GLTFLoader().loadAsync(url)).scene;
  URL.revokeObjectURL(url);
  parts.forEach((p) => cadGroup.remove(p));
  parts.length = 0;
  obj.traverse((c) => {
    if (c.isMesh) {
      c.scale.setScalar(0.15);
      addPart(c.name || 'part', c.name || 'Peça Importada', c.clone(), [Math.random() * 0.2 - 0.1, Math.random() * 0.2 - 0.1, 0.15]);
    }
  });
  readout.textContent = file.name;
};

renderer.domElement.addEventListener('click', (e) => {
  const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  if (raycaster.intersectObject(vBtn).length > 0) toggleExplode();
});

const camL = new THREE.PerspectiveCamera();
const camR = new THREE.PerspectiveCamera();
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const dt = clock.getDelta();
  explodeAmt = THREE.MathUtils.damp(explodeAmt, exploded ? 1 : 0, 8, dt);

  parts.forEach((p) => {
    const target = p.userData.basePos.clone().addScaledVector(p.userData.explodeVec, explodeAmt).add(p.userData.manualOffset);
    p.position.lerp(target, 1 - Math.exp(-10 * dt));
  });

  if (passthrough && handLandmarker && video.readyState >= 2) {
    const res = handLandmarker.detectForVideo(video, performance.now());
    const ctx = handCanvas.getContext('2d');
    handCanvas.width = window.innerWidth;
    handCanvas.height = window.innerHeight;
    ctx.clearRect(0, 0, handCanvas.width, handCanvas.height);

    if (res.landmarks?.length > 0) {
      const lm = res.landmarks[0];
      const thumb = lm[4], idx = lm[8];
      const pinch = Math.hypot(thumb.x - idx.x, thumb.y - idx.y) < 0.055;
      const mx = (thumb.x + idx.x) * 0.5, my = (thumb.y + idx.y) * 0.5;
      ctx.fillStyle = pinch ? '#F59E0B' : '#22D3EE';
      lm.forEach((pt) => { ctx.beginPath(); ctx.arc(pt.x * handCanvas.width, pt.y * handCanvas.height, 4, 0, Math.PI * 2); ctx.fill(); });

      const ndc = new THREE.Vector2(mx * 2 - 1, -(my * 2 - 1));
      raycaster.setFromCamera(ndc, camera);
      if (pinch && !wasPinching) {
        if (raycaster.intersectObject(vBtn).length > 0) toggleExplode();
        else {
          const hits = raycaster.intersectObjects(parts, true);
          if (hits.length > 0) {
            grabbedPart = hits[0].object.parent;
            readout.textContent = grabbedPart.userData.name;
          }
        }
      } else if (pinch && grabbedPart) {
        dragPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).negate(), grabbedPart.position);
        if (raycaster.ray.intersectPlane(dragPlane, hitPoint)) {
          grabbedPart.userData.manualOffset.copy(hitPoint).sub(grabbedPart.userData.basePos);
        }
      } else if (!pinch) {
        grabbedPart = null;
      }
      wasPinching = pinch;
    }
  }

  if (vrMode) {
    camera.rotation.set(beta - Math.PI / 2, alpha, -gamma, 'YXZ');
    const w = window.innerWidth, h = window.innerHeight, half = w / 2;
    camL.copy(camera); camL.aspect = half / h; camL.updateProjectionMatrix();
    camL.translateX(-0.032);
    camR.copy(camera); camR.aspect = half / h; camR.updateProjectionMatrix();
    camR.translateX(0.032);

    if (passthrough && video.readyState >= 2) {
      [vrCamLeft, vrCamRight].forEach((c) => {
        c.width = half; c.height = h;
        c.getContext('2d').drawImage(video, 0, 0, half, h);
      });
    }

    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, half, h); renderer.setScissor(0, 0, half, h); renderer.render(scene, camL);
    renderer.setViewport(half, 0, half, h); renderer.setScissor(half, 0, half, h); renderer.render(scene, camR);
    renderer.setScissorTest(false);
  } else {
    controls.update();
    renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
    renderer.render(scene, camera);
  }
}
animate();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});


window.addEventListener('DOMContentLoaded', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    // Para a câmera logo após pedir a permissão, se você só quiser liberar o acesso inicial:
    stream.getTracks().forEach(track => track.stop());
  } catch (erro) {
    console.log("Permissão de câmera negada ou indisponível:", erro);
  }
});
