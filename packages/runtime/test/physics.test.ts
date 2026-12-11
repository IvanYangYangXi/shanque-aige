import { describe, expect, it } from 'vitest';
import { applyEdit, createScene, World } from '@aige/core';
import { createPhysicsSystem, initPhysics } from '../src/physics';

describe('physics（无头）', () => {
  it('动态方块落到地面上停住', async () => {
    const R = await initPhysics();
    const doc = createScene();
    const r = applyEdit(doc, [
      { op: 'create', name: 'Ground', components: { Transform: { pos: [0, -0.05, 0] }, Primitive: { size: [20, 0.1, 20] }, RigidBody: { type: 'fixed' }, Collider: {} } },
      { op: 'create', ref: 'box', name: 'Box', components: { Transform: { pos: [0, 5, 0], rot: [10, 20, 30] }, Primitive: {}, RigidBody: {}, Collider: {} } },
    ]);
    const w = World.fromScene(doc);
    w.addSystem(createPhysicsSystem(R));
    w.stepFixed(240);
    const y = w.handle(r.refs.box!)!.get<{ pos: number[] }>('Transform').pos[1]!;
    expect(y).toBeGreaterThan(0.4);
    expect(y).toBeLessThan(0.75);
    w.dispose();
  });
});
