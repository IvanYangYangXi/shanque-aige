import { installMaterialPasses } from './material-passes';
import { ACESFilmicToneMapping, PCFShadowMap, SRGBColorSpace, WebGPURenderer } from 'three/webgpu';

export type Backend = 'WebGPU' | 'WebGL2';

export interface RendererInfo {
  renderer: WebGPURenderer;
  backend: Backend;
  gpu: string;
}

/** 创建渲染器：优先 WebGPU，不支持时 three 自动回退 WebGL2（docs/04 第 7 节）。 */
export async function createRenderer(canvas: HTMLCanvasElement, opts: { forceWebGL?: boolean } = {}): Promise<RendererInfo> {
  // antialias: true → MSAA 4×（three r187 的 samples = 4）。抗锯齿属于画质，不按后端或画质档位关闭。
  const renderer = new WebGPURenderer({ canvas, antialias: true, forceWebGL: opts.forceWebGL ?? false, alpha: false });
  await renderer.init();
  installMaterialPasses(renderer);
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap; // three r187 的 WebGPURenderer 已移除 PCFSoftShadowMap
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const be = renderer.backend as any;
  const backend: Backend = be.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  let gpu = '';
  try {
    if (backend === 'WebGPU') {
      const info = be.device?.adapterInfo ?? be.adapter?.info;
      if (info) gpu = [info.vendor, info.architecture, info.description].filter(Boolean).join(' / ');
    } else {
      const gl = be.gl as WebGL2RenderingContext | undefined;
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      if (gl && ext) gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    }
  } catch { /* GPU 信息不可读不影响运行 */ }
  return { renderer, backend, gpu };
}
