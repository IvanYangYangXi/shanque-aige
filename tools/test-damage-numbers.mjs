import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DamageNumbers } from '../packages/runtime/src/damage-numbers.ts';

test('combat text separates hits and clears on expiry or scene exit', () => {
  const nodes = new Set();
  const host = { clientWidth:390, clientHeight:655,
    ownerDocument:{ createElement:()=>({ style:{}, setAttribute(){}, remove(){ nodes.delete(this); } }) },
    appendChild(n){nodes.add(n);}
  };
  const numbers = new DamageNumbers(host);
  const hit = { pos:[0,0,0], amount:12, clearance:34 };
  numbers.push({...hit,amount:0});
  for(let i=0;i<6;i++) numbers.push(hit);
  numbers.draw(()=>[190,330]);
  assert.equal(new Set([...nodes].map(n=>n.style.transform)).size,6);
  numbers.draw(()=>null);
  assert.ok([...nodes].every(n=>n.style.display==='none'));
  numbers.advance(1);
  assert.equal(nodes.size,0);
  for(let i=0;i<90;i++) numbers.push(hit);
  assert.equal(nodes.size,48);
  numbers.clear();
  assert.equal(nodes.size,0);
});
