// 组件和系统定义（docs/04 第 13.2.1、13.2.2 节）。在文件顶层调用就完成注册，不需要 export。
import { makeComponentDef, t, type ComponentDef, type ComponentMeta, type Field, type SystemDef } from '@aige/core';
import { currentCollector } from './host';

export { t };

export function defineComponent<F extends Record<string, Field<unknown>>>(name: string, fields: F, meta: ComponentMeta = {}): ComponentDef<F> {
  const def = makeComponentDef(name, fields, meta, false);
  currentCollector()?.component(def as unknown as ComponentDef, new Error().stack ?? '');
  return def;
}

export function defineSystem<S extends SystemDef>(def: S): S {
  if (!def || typeof def !== 'object') throw new Error('defineSystem 需要一个对象：{ name, phase, query, update }');
  if (typeof def.name !== 'string' || !def.name) throw new Error('defineSystem 缺少 name');
  if (typeof def.update !== 'function') throw new Error('系统 ' + def.name + ' 缺少 update 函数');
  currentCollector()?.system(def, new Error().stack ?? '');
  return def;
}
