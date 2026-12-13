// 运行时的逻辑部分（不依赖 three / DOM）：物理、run_input 注入、脚本宿主、run_eval、寻路、区域检测。
// 无头模拟（packages/sim）从 @aige/runtime/logic 导入，避免把渲染代码带进 Node Worker（docs/04 第 1 节）。
export * from './physics';
export * from './inject';
export * from './scripts';
export * from './evaluate';
export * from './camera-state';
export { NavRuntime, initNavigation } from './world/nav';
export { createRegionSystem } from './world/regions';
export { heightfieldDesc } from './world/heightfield';export * from './two-d/logic';
