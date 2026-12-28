import { useEffect, useRef, useState } from 'react';
import type { DerivedBodyRepresentation } from '@openzcad/shared';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  aimCameraKey,
  clearGroup,
  createCameraKeyLight,
  createObjectForBody,
  createStudioHemisphereLight,
  STUDIO_RIG
} from '@openzcad/viewport';
import { RotateCcw } from 'lucide-react';
import { createThumbnailCamera } from '../../lib/partThumbnail';

/** Draw the exact worker's output on demand, without an editor session. */
export default function PrintViewer({
  body,
  reverse
}: {
  body: DerivedBodyRepresentation;
  reverse: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const controls = useRef<OrbitControls | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: el,
        antialias: true,
        alpha: true
      });
    } catch {
      setUnavailable(true);
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.add(createObjectForBody(body, undefined, {}));
    const bounds = new THREE.Box3().setFromObject(group);
    const camera = createThumbnailCamera(bounds);
    const orbit = new OrbitControls(camera, el);
    controls.current = orbit;
    bounds.getCenter(orbit.target);
    orbit.enablePan = false;
    const distance = orbit.getDistance();
    orbit.minDistance = distance * 0.35;
    orbit.maxDistance = distance * 2;
    camera.near = distance / 1000;
    camera.far = distance * 4;
    orbit.update();
    // Face the open side of the holder without changing its print orientation.
    if (reverse) orbit.rotateLeft(Math.PI);
    orbit.saveState();
    const sky = createStudioHemisphereLight();
    sky.intensity = STUDIO_RIG.hemisphereWithoutEnvironment;
    const key = createCameraKeyLight();
    scene.add(group, sky, key);
    function draw() {
      aimCameraKey(key, camera.quaternion);
      renderer.render(scene, camera);
    }
    const resize = () => {
      const width = el.clientWidth,
        height = el.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.zoom = Math.min(1, camera.aspect);
      camera.updateProjectionMatrix();
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    orbit.addEventListener('change', draw);
    resize();
    return () => {
      observer.disconnect();
      orbit.removeEventListener('change', draw);
      orbit.dispose();
      controls.current = null;
      clearGroup(group);
      renderer.dispose();
    };
  }, [body, reverse]);

  if (unavailable)
    return (
      <p role="status">
        3D view unavailable. You can still download the model.
      </p>
    );
  return (
    <>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="3D model. Drag or use arrow keys to rotate. Scroll or pinch to zoom."
        onKeyDown={(e) => {
          const orbit = controls.current;
          if (!orbit) return;
          switch (e.key) {
            case 'ArrowLeft':
              orbit.rotateLeft(0.15);
              break;
            case 'ArrowRight':
              orbit.rotateLeft(-0.15);
              break;
            case 'ArrowUp':
              orbit.rotateUp(0.15);
              break;
            case 'ArrowDown':
              orbit.rotateUp(-0.15);
              break;
            case 'Home':
              orbit.reset();
              break;
            default:
              return;
          }
          e.preventDefault();
        }}
      />
      <button
        type="button"
        className="print-view-reset"
        aria-label="Reset view"
        title="Reset view"
        onClick={() => controls.current?.reset()}
      >
        <RotateCcw size={17} />
      </button>
    </>
  );
}
