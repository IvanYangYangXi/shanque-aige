import * as THREE from 'three/webgpu';
import { cameraFar, cameraNear, cameraPosition, cameraViewMatrix, linearDepth, mix, mx_noise_float, positionWorld, reflector, screenUV, time, uniform, vec2, vec3, vec4, viewportLinearDepth } from 'three/tsl';
import { defaultsOf, getComponentDef, type Vec2, type Vec3 } from '@aige/core';

interface Water { size: Vec2; shallow: string; deep: string; absorption: number; rippleStrength: number; speed: number; foam: number; reflection: number; glint: number; sun: Vec3; sunColor: string }

/** 透明队列中采样不透明物体深度，用穿过水体的视线长度驱动吸收和接触泡沫。 */
export function makeWaterSurface(raw: unknown, id: string) {
  const w = { ...defaultsOf(getComponentDef('WaterSurface')!), ...raw as object } as unknown as Water;
  const material = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, roughness: .4, metalness: .012 });
  const distance = viewportLinearDepth.sub(linearDepth()).mul(cameraFar.sub(cameraNear)).max(0);
  const absorb = distance.mul(-Math.max(0, w.absorption)).exp().oneMinus();
  const phase = time.mul(uniform(w.speed));
  const p = positionWorld.xz;
  const ripple = mx_noise_float(p.mul(vec2(1.5, 4.5)).sub(vec2(phase, phase.mul(.42))));
  const swell = mx_noise_float(p.mul(vec2(.55, 1.4)).add(vec2(phase.mul(.23), phase.mul(.39))));
  const fine = mx_noise_float(p.mul(vec2(5, 12)).sub(vec2(phase.mul(1.8), phase)));
  const disturbance = fine.mul(.38).add(ripple).add(swell.mul(.7));
  const n = vec3(ripple.add(fine.mul(.42)).mul(w.rippleStrength), 1, disturbance.mul(w.rippleStrength)).normalize();
  material.normalNode = cameraViewMatrix.mul(vec4(n, 0)).xyz.normalize();
  const white = distance.mul(-4).exp().mul(disturbance.mul(1.6).add(.6).clamp()).mul(w.foam);
  const color = mix(uniform(new THREE.Color(w.shallow)), uniform(new THREE.Color(w.deep)), absorb);
  material.colorNode = vec4(mix(color.mul(disturbance.mul(.18).add(1)), vec3(.91, .98, 1), white), 1);
  const glints = disturbance.abs().sub(.81).max(0).mul(2.6).pow(2).min(1);
  const toEye = cameraPosition.sub(positionWorld).normalize();
  const mirror = w.reflection > 0 ? reflector({ resolutionScale: .5, bounces: false }) : null;
  let scattering = color.mul(.26).add(vec3(.63, .77, .76).mul(glints));
  if (mirror) {
    mirror.target.rotation.x = -Math.PI / 2;
    mirror.uvNode = screenUV.flipX().add(n.xz.mul(vec2(.067, .13))).clamp();
    const fresnel = n.dot(toEye).clamp().oneMinus().pow(3).mul(.84).add(.16).mul(w.reflection);
    scattering = scattering.add(mirror.rgb.mul(fresnel));
    material.colorNode = material.colorNode.mul(vec4(vec3(fresnel.oneMinus()), 1));
  }
  if (w.glint > 0 && w.rippleStrength > 0) {
    const sun = new THREE.Vector3(...w.sun).normalize();
    const half = toEye.add(uniform(sun));
    const slope = half.xz.div(half.y.max(.001)).sub(n.xz);
    const lobes = slope.mul(vec2(14, 9));
    const sparkle = lobes.dot(lobes).negate().exp().mul(w.glint).mul(half.y.greaterThan(0).select(1, 0));
    material.emissiveNode = scattering.add(uniform(new THREE.Color(w.sunColor)).mul(sparkle));
  } else material.emissiveNode = scattering;
  material.opacityNode = absorb.mul(.7).add(.28).add(white).clamp();
  const geometry = new THREE.PlaneGeometry(Math.max(.01, w.size[0]), Math.max(.01, w.size[1])).rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  if (mirror) mesh.add(mirror.target);
  mesh.receiveShadow = true;
  mesh.userData.pick = id;
  mesh.userData.disposeSurface = () => { mirror?.dispose(); geometry.dispose(); material.dispose(); };
  return mesh;
}
