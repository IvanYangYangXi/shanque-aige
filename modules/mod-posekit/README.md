# PoseKit · @aige/mod-posekit 0.1.0

API 1 的可选表现插件，提供 `animation.pose-transition`。维护范围：山雀引擎表现插件。无依赖、无 DOM、无渲染器绑定。运行时由调用者传入秒和弧度；模型、时长表、判定和事件都归宿主。

在工程的 modules 中声明精确版本，再从包入口引用：

```ts
import { sampleTransition, yawOffset } from '@aige/mod-posekit';

const rest = sampleTransition(null, 'rest', 0, .12);
const change = sampleTransition(rest, 'move', .01, .12); // capture: true
const half = sampleTransition(change, 'move', .07, .12);
console.log(half.weight, yawOffset(Math.PI, 0) * (1 - half.weight)); // 0.5, π/2
```

每个角色、每层分别保存上一份返回值。切换时 `capture` 只出现一次：先复制上一帧最终显示的姿态，再采样新片段，按 `weight` 对平移做线性插值、对旋转做四元数球面插值。中途重入须换 key；时长只在切换时锁定。`phase` 是线性相位，`weight` 是平滑相位。可用 `lead` 指定最初相位（0–1）；不改变片段时钟。朝向突变时，先保存显示朝向与新父级朝向的最短角差，再把衰减后的差值施加于显示子节点。

首帧、时间回退、两次采样间隔超过 `maxGap`（默认 0.15 秒）、显式 `cut` 或零时长直接采样。时间与角度必须有限；负时长或非法相位会抛出 RangeError。调用方可丢弃坏帧，修正输入后传 null 重新开始。没有世界单例、事件、存档命名空间或旧档迁移；关闭或热更新时丢弃临时帧与姿态副本即可。移除插件前改回直接采样并去除导入和清单项，无需清理玩家数据。

从引擎根目录运行 `pnpm exec vitest run modules/mod-posekit/test`。每层每次采样为常数时间，仅返回一份数值帧；骨骼复制和渲染开销由具体接入决定。
