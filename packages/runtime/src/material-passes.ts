import type { Material, WebGPURenderer, Object3D, BufferGeometry } from 'three/webgpu';

/** Extra draws share the original object, skinning, instance buffers and exact index range. */
export interface MaterialPass {
  id: string;
  material: Material;
  phase?: 'before' | 'after';
  order?: number;
  /** Geometry material indices. Ungrouped draws use slot 0. */
  slots?: readonly number[];
  accepts?: (object: Object3D, geometry: BufferGeometry, source: Material) => boolean;
}
const lists = new WeakMap<Material, readonly MaterialPass[]>();

/** Owner disposes the passes. Derived materials can share the same ordered list. */
export function bindMaterialPasses(owner: Material, passes: MaterialPass[], derived: Material[] = []) {
  if (!passes.length) return;
  const sorted = passes.slice().sort((a,b)=>(a.order ?? 0)-(b.order ?? 0));
  const targets = [owner, ...derived];
  for (const target of targets) lists.set(target,sorted);
  function release() {
    owner.removeEventListener('dispose',release);
    for (const target of targets) lists.delete(target);
    for (const material of new Set(sorted.map(p=>p.material))) material.dispose();
  }
  owner.addEventListener('dispose',release);
}

export function installMaterialPasses(renderer: WebGPURenderer) {
  const previous=renderer.getRenderObjectFunction();
  renderer.setRenderObjectFunction((object,scene,camera,geometry,material,group,lights,clip,passId)=>{
    const passes = passId == null && !scene.overrideMaterial ? lists.get(material) : undefined;
    if (!passes) {
      (previous ?? renderer.renderObject).call(renderer,object,scene,camera,geometry,material,group,lights,clip,passId);
      return;
    }
    function draw(phase:'before'|'after') {
      for (const pass of passes!) {
        if ((pass.phase ?? 'after')!==phase || !pass.material.visible) continue;
        if (pass.slots && !pass.slots.includes(group?.materialIndex ?? 0)) continue;
        if (pass.accepts && !pass.accepts(object,geometry,material)) continue;
        renderer.renderObject(object,scene,camera,geometry,pass.material,group,lights,clip,'aige:'+pass.id);
      }
    }
    draw('before');
    (previous ?? renderer.renderObject).call(renderer,object,scene,camera,geometry,material,group,lights,clip,passId);
    draw('after');
  });
}
