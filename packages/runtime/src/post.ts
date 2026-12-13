// 运行时渲染管线（docs/04 第 7 节）：场景通道 + GTAO + Bloom + 高亮描边 + 抗锯齿，按性能档位组装。
// ACES 色调映射在渲染器上设置（renderer.ts），由管线最后的 renderOutput 统一做色调映射和 sRGB 转换。
// 级联阴影（CSM）见 shadows.ts。WebGPU 和 WebGL2 走同一套节点。
import * as THREE from 'three/webgpu';
import { convertToTexture, float, mrt, normalView, output, packNormalToRGB, pass, renderOutput, sample, time, uniform, unpackRGBToNormal, vec4, velocity } from 'three/tsl';
import { ao as gtao } from 'three/addons/tsl/display/GTAONode.js';
import { ssao } from 'three/addons/tsl/display/SSAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { outline } from 'three/addons/tsl/display/OutlineNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { BLOOM_LEVELS, type TierSettings } from './perf';

export interface PostFeatures { ao: TierSettings['ao']; bloom: TierSettings['bloom']; aa: TierSettings['aa'] | 'off'; outline: boolean; contact: boolean }

/** 运行时后处理栈。档位、相机或是否有高亮变化时重建节点图（结构变化才重建，参数变化只改 uniform） */
export class RenderStack {
  pipeline: THREE.RenderPipeline | null = null;
  /** 需要描边的对象（Highlight 组件） */
  readonly highlighted: THREE.Object3D[] = [];
  readonly highlightColor = uniform(new THREE.Color('#ffd166'));
  readonly highlightThickness = uniform(1.5);
  readonly highlightPulse = uniform(0);
  private key = '';
  private camera: THREE.Camera | null = null;
  features: PostFeatures = { ao: 'off', bloom: 'off', aa: 'off', outline: false, contact: false };
  /** 关闭整个后处理（调试或最低配） */
  enabled = true;

  constructor(readonly renderer: THREE.WebGPURenderer, readonly scene: THREE.Scene) {}

  configure(camera: THREE.Camera, f: PostFeatures): void {
    const key = [camera.uuid, f.ao, f.bloom, f.aa, f.outline, f.contact].join('|');
    if (key === this.key && this.pipeline) return;
    this.key = key;
    this.camera = camera;
    this.features = { ...f };
    this.pipeline?.dispose();
    this.pipeline = null;
    if (f.ao === 'off' && f.bloom === 'off' && f.aa === 'off' && !f.outline && !f.contact) return;
    const p = new THREE.RenderPipeline(this.renderer);
    const scenePass = pass(this.scene, camera);
    const needVelocity = f.aa === 'taa';
    // velocity MRT 给时域 AA 做重投影；AO 另需 normal MRT。之前 taa 会静默落到 smaa，这里真正打通档位。
    const wantAo = f.ao !== 'off' || f.contact;
    if (wantAo && needVelocity) scenePass.setMRT(mrt({ output, normal: packNormalToRGB(normalView), velocity }));
    else if (wantAo) scenePass.setMRT(mrt({ output, normal: packNormalToRGB(normalView) }));
    else if (needVelocity) scenePass.setMRT(mrt({ output, velocity }));
    const sceneColor = scenePass.getTextureNode('output');
    let color = sceneColor as unknown as ReturnType<typeof vec4>;
    if (wantAo) {
      const normalTex = scenePass.getTextureNode('normal');
      const sceneNormal = sample((uv) => unpackRGBToNormal(normalTex.sample(uv)));
      const depthTex = scenePass.getTextureNode('depth');
      const aoValues: unknown[] = [];
      if (f.ao !== 'off') {
        const aoPass = gtao(depthTex, sceneNormal, camera);
        aoPass.resolutionScale = f.ao === 'half' ? 0.5 : 1;
        // 时域 AA 开着时用 GTAO 的时域抖动（three 要求配合 TRAANode），空间降噪同时兜底
        aoPass.useTemporalFiltering = f.aa === 'taa';
        // GTAONode 原始 horizon 采样没有空间降噪，斜面和地面会有密集噪点；DenoiseNode 是 three 给的专用降噪
        const den = denoise(aoPass.getTextureNode(), depthTex, sceneNormal, camera) as unknown as { r: unknown };
        aoValues.push(den.r);
      }
      // 接触阴影与 AO 相乘叠加，不是互斥档位：短半径 + 高强度 SSAO 只补物体根部暗化，全分辨率避免远处物体竖条纹
      if (f.contact) {
        const contactPass = ssao(depthTex, sceneNormal, camera);
        contactPass.resolutionScale = 1;
        contactPass.radius.value = 0.25;
        contactPass.intensity.value = 2.2;
        aoValues.push(contactPass.getTextureNode().r);
      }
      for (const ao of aoValues) color = vec4(color.rgb.mul(ao as never), color.a);
    }
    const b = BLOOM_LEVELS[f.bloom];
    if (b) color = color.add(bloom(color, b.strength, b.radius, b.threshold)) as typeof color;
    if (f.outline) {
      const ol = outline(this.scene, camera, { selectedObjects: this.highlighted, edgeThickness: this.highlightThickness, edgeGlow: uniform(0) });
      // 闪烁：pulse 次/秒，0 表示常亮
      const k = float(1).sub(this.highlightPulse.greaterThan(0).select(time.mul(this.highlightPulse).mul(Math.PI * 2).sin().mul(0.5).add(0.5).mul(0.7), float(0)));
      const edge = ol.visibleEdge.mul(this.highlightColor).add(ol.hiddenEdge.mul(this.highlightColor).mul(0.35)).mul(2.5).mul(k);
      color = vec4(color.rgb.add(edge), color.a);
    }
    if (f.aa === 'taa') {
      // T3 档位的时域 AA：three 要求关闭 MSAA，运行时档位由 play-runtime 按 tier 处理。
      p.outputNode = traa(convertToTexture(color), scenePass.getTextureNode('depth'), scenePass.getTextureNode('velocity'), camera);
    } else if (f.aa !== 'off') {
      // 抗锯齿要在色调映射和 sRGB 之后做
      p.outputColorTransform = false;
      const out = renderOutput(color);
      p.outputNode = f.aa === 'fxaa' ? fxaa(out) : smaa(out);
    } else p.outputNode = color;
    this.pipeline = p;
  }

  render(): void {
    if (this.enabled && this.pipeline) this.pipeline.render();
    else if (this.camera) this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.pipeline?.dispose();
    this.pipeline = null;
    this.key = '';
  }
}