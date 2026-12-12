// 第三人称角色：相机朝向决定移动方向，Q / E 或按住鼠标右键拖动转视角，空格跳跃。
// 移速和跳跃高度来自配表 tables/player（运行中改表立即生效）。
import { defineComponent, defineSystem, input, t, Transform, CharacterController, physics, camera, tables, events, debug } from '@aige/sdk';

export const ThirdPersonPlayer = defineComponent('ThirdPersonPlayer', {
  params: t.string('default', { label: '参数行', description: '配表 player 里的行 id' }),
  spawn: t.vec3([0, 1, 4], { label: '复活点', description: '掉出关卡后回到这里' }),
}, { label: '第三人称角色', description: '读输入、按相机朝向移动、跳跃' });

export const PlayerState = defineComponent('PlayerState', {
  vx: t.number(0), vz: t.number(0),
  grounded: t.bool(false, { label: '着地' }),
  jumps: t.number(0, { label: '跳跃次数' }),
  falls: t.number(0, { label: '掉落次数' }),
  jumpBuffer: t.number(0, { description: '提前按跳跃的剩余缓冲时间（秒）' }),
  coyote: t.number(0, { description: '离开平台边缘后仍可起跳的剩余时间（秒）' }),
  takeoffY: t.number(0),
  jumpRise: t.number(0, { label: '最近一次跳跃高度', description: '起跳后离起跳点的最大高度（米）' }),
}, { label: '角色状态' });

interface PlayerRow { id: string; moveSpeed: number; jumpHeight: number; turnSpeed?: number; groundAccel?: number; airAccel?: number; jumpBuffer?: number; coyoteTime?: number }
const DEG = Math.PI / 180;

defineSystem({
  name: 'PlayerControl',
  phase: 'logic',
  query: [ThirdPersonPlayer, PlayerState, Transform, CharacterController],
  update({ entities, dt }) {
    for (const e of entities) {
      const cfg = e.get(ThirdPersonPlayer)!;
      const st = e.get(PlayerState)!;
      const tr = e.get(Transform)!;
      const cc = e.get(CharacterController)!;
      const row = tables.get<PlayerRow>('player', cfg.params);
      const speed = row?.moveSpeed ?? 5;
      const jumpHeight = row?.jumpHeight ?? 1.2;
      // 键盘转视角（鼠标右键拖动由 CameraFollow 的 mouseOrbit 处理）
      const turn = input.axis('turn');
      if (turn !== 0) camera.orbit(-turn * (row?.turnSpeed ?? 120) * dt, 0);
      // 相机方位角 → 水平前方和右方
      const yaw = camera.yaw() * DEG;
      const [ix, iy] = input.axis2('move');
      const tx = (Math.cos(yaw) * ix - Math.sin(yaw) * iy) * speed;
      const tz = (-Math.sin(yaw) * ix - Math.cos(yaw) * iy) * speed;
      // 地面上加速 / 减速到目标速度；空中没有输入时保持惯性
      const hasInput = ix !== 0 || iy !== 0;
      if (st.grounded || hasInput) {
        const acc = (st.grounded ? row?.groundAccel ?? 40 : row?.airAccel ?? 12) * dt;
        const dx = tx - st.vx, dz = tz - st.vz, d = Math.hypot(dx, dz);
        const k = d > acc ? acc / d : 1;
        st.vx += dx * k; st.vz += dz * k;
      }
      // 跳跃缓冲（落地前一点点按下也算）和土狼时间（刚走出边缘还能跳）
      if (input.pressed('jump')) st.jumpBuffer = row?.jumpBuffer ?? 0.15;
      st.coyote = st.grounded ? row?.coyoteTime ?? 0.1 : Math.max(0, st.coyote - dt);
      if (st.jumpBuffer > 0 && st.coyote > 0) {
        st.jumpBuffer = 0;
        st.coyote = 0;
        physics.jump(e.id, Math.sqrt(2 * cc.gravity * jumpHeight));
        st.jumps += 1;
        st.takeoffY = tr.pos[1];
        st.jumpRise = 0;
        events.emit('player.jump', { jumps: st.jumps });
      }
      st.jumpBuffer = Math.max(0, st.jumpBuffer - dt);
      const m = physics.move(e.id, [st.vx * dt, 0, st.vz * dt], dt);
      st.grounded = m.grounded;
      if (!st.grounded && st.jumps > 0) st.jumpRise = Math.max(st.jumpRise, tr.pos[1] - st.takeoffY);
      if (Math.hypot(st.vx, st.vz) > 0.1) tr.rot = [0, Math.atan2(st.vx, st.vz) / DEG, 0];
      // 掉出关卡：回到复活点
      if (tr.pos[1] < -10) {
        physics.setPosition(e.id, [cfg.spawn[0], cfg.spawn[1], cfg.spawn[2]]);
        st.vx = 0; st.vz = 0; st.falls += 1;
        events.emit('player.fell', { falls: st.falls });
      }
      debug.watch('camYaw', Math.round(camera.yaw() * 10) / 10);
      debug.watch('grounded', st.grounded);
    }
  },
});
