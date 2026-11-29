import * as THREE from 'three';

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 2, 0.1, 100);
camera.position.z = 4;

const cube = new THREE.Mesh(
  new THREE.BoxGeometry(1.4, 1.4, 1.4),
  new THREE.MeshStandardMaterial({ color: '#4f46e5' }),
);
scene.add(cube);

const light = new THREE.DirectionalLight('#ffffff', 2.5);
light.position.set(2, 3, 4);
scene.add(light, new THREE.AmbientLight('#ffffff', 0.4));

function frame(time) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  cube.rotation.y = (time / 1000) * 0.6;
  cube.rotation.x = 0.4;
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
