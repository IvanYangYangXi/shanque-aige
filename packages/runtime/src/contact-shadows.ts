import * as THREE from 'three/webgpu';
import {
  Fn, Loop, cameraProjectionMatrix, cameraProjectionMatrixInverse, context, depthPass,
  float, getScreenPosition, getViewPosition, interleavedGradientNoise, lightTargetDirection,
  lightViewPosition, normalView, pass, positionView, screenCoordinate, texture
} from 'three/tsl';

const steps = 8;
const reach = 0.3;

// Three 的前向光照需要先取得本帧投影物深度。与主 pass 共用相机（包括 TRAA 抖动）。
export function contactScenePass(scene: THREE.Scene, camera: THREE.Camera, enabled: boolean) {
  const beauty = pass(scene, camera);
  if (!enabled) return beauty;

  const casters = depthPass(scene, camera, { samples: 0 });
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorWrite = false;
  casters.overrideMaterial = material;
  casters.transparent = false;
  const depth = texture(casters.getTexture('depth'));
  const render = beauty.updateBefore.bind(beauty);
  beauty.updateBefore = frame => {
    const renderer = frame.renderer!;
    const previous = renderer.getRenderObjectFunction();
    renderer.setRenderObjectFunction((object, ...args) => {
      if (object.castShadow) renderer.renderObject(object, ...args);
    });
    try {
      casters.updateBefore(frame);
    } finally {
      renderer.setRenderObjectFunction(previous);
    }
    return render(frame);
  };
  const dispose = beauty.dispose.bind(beauty);
  beauty.dispose = () => {
    material.dispose();
    casters.dispose();
    dispose();
  };

  // AnalyticLightNode 仅对 castShadow 光源和 receiveShadow 表面调用此钩子。
  // shadowColorNode 已包含常规阴影或 CSM。只衰减这一盏灯，保留环境光、自发光和其他灯。
  beauty.contextNode = context({
    getShadow: ({ light, shadowColorNode }: { light: THREE.Light; shadowColorNode: THREE.Node<'vec3'> }) => {
      const sun = light instanceof THREE.DirectionalLight;
      if (!sun && !(light instanceof THREE.PointLight || light instanceof THREE.SpotLight)) return shadowColorNode;
      const visibility = Fn(() => {
        const delta = sun ? lightTargetDirection(light) : lightViewPosition(light).sub(positionView);
        const distance = sun ? float(reach) : delta.length().min(reach);
        const direction = delta.normalize().toVar();
        const stride = distance.div(steps).toVar();
        const origin = positionView.add(normalView.mul(stride.mul(0.12))).toVar();
        const jitter = interleavedGradientNoise(screenCoordinate).sub(0.5).toVar();
        const occlusion = float(0).toVar();
        Loop(steps, ({ i }) => {
          const t = float(i).add(1).add(jitter).div(steps).min(1);
          const point = origin.add(direction.mul(distance.mul(t))).toVar();
          const uv = getScreenPosition(point, cameraProjectionMatrix).toVar();
          const z = depth.sample(uv).level(float(0)).r;
          // 在视空间比较，兼容 WebGL 和 WebGPU 的不同裁剪深度范围。
          const gap = getViewPosition(uv, z, cameraProjectionMatrixInverse).z.sub(point.z);
          const edge = uv.min(uv.oneMinus());
          const fade = edge.x.min(edge.y).smoothstep(0, 0.025);
          const hit = gap.greaterThan(stride.mul(0.08)).and(gap.lessThan(stride.mul(2)))
            .and(point.z.lessThan(0)).and(z.lessThan(1));
          occlusion.assign(occlusion.max(hit.select(fade, float(0))));
        });
        return occlusion.mul(0.8).oneMinus();
      })();
      return shadowColorNode.mul(visibility);
    }
  });
  return beauty;
}
