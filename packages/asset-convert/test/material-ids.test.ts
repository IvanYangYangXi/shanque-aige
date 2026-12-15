import { test, expect } from 'vitest';
import { Document, NodeIO } from '@gltf-transform/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { optimizeModel } from '../src/model';

test('identical PBR values preserve independent material IDs and shared assignments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aige-slots-'));
  try {
    const path = join(dir, 'slots.glb');
    const doc = new Document();
    const mesh = doc.createMesh();
    doc.createScene().addChild(doc.createNode().setMesh(mesh));
    const buffer = doc.createBuffer();
    const mats = ['A', 'B', 'C'].map(name => doc.createMaterial(name));
    for (const i of [0, 1, 2, 0, 1]) {
      const x = mesh.listPrimitives().length * 2;
      const pos = doc.createAccessor().setBuffer(buffer).setType('VEC3')
        .setArray(new Float32Array([x,0,0,x+1,0,0,x,1,0]));
      mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos).setMaterial(mats[i]!));
    }
    await new NodeIO().write(path, doc);
    const { levels } = await optimizeModel(path, []);
    const bytes = Buffer.from(levels[0]!.bytes);
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    expect(gltf.meshes[0].primitives.map((p: {extras: {aigeMaterialId: number}}) => p.extras.aigeMaterialId))
      .toEqual([0, 1, 2, 0, 1]);
    expect(gltf.meshes[0].primitives.map((p: {material: number}) => gltf.materials[p.material].name))
      .toEqual(['A', 'B', 'C', 'A', 'B']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
