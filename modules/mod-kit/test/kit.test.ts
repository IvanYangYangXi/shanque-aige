import { expect, it } from 'vitest';
import { attribute, choose, draw, exchange, options, place, play, shuffle, tally } from '../src/index';

it('多资源交易先扣后发，超量、透支、溢出无副作用', () => {
  const b = {coin:2, iron:1};
  expect(exchange(b,b,{iron:2},{iron:2})).toEqual({coin:0, iron:2});
  expect(() => exchange(b,{coin:2,iron:2},{iron:1})).toThrow();
  expect(() => exchange(b,{coin:2},{iron:2},{iron:2})).toThrow();
  expect(() => exchange(b,{}, {coin:Number.MAX_SAFE_INTEGER})).toThrow();
  expect(b).toEqual({coin:2,iron:1});
});

it('对话和任务共享条件、扣费、完成标记', () => {
  const story = {town:[{id:'help',text:'提交',to:'town',requires:['met'],cost:{ore:1},complete:'delivery',grant:{coin:1}}]};
  const p = {node:'town',bag:{ore:2},tags:['met'],completed:[]};
  expect(options(story,{...p,tags:[]})).toEqual([]);
  const next = choose(story,p,'help');
  expect(next.bag).toEqual({ore:1,coin:1});
  expect(() => choose(story,next,'help')).toThrow();
  expect(p.bag.ore).toBe(2);
});

it('同种子可复现，弃牌回收，扣费失败保留原手牌', () => {
  const deal = () => draw(shuffle(['a','b','c'], 9),3);
  const d = deal();
  expect(() => play(d,0,{},{coin:1})).toThrow();
  expect(d).toEqual(deal());
  const move = play(d,1,{});
  expect(draw(move.deck).hand[2]).toBe(d.hand[1]);
  expect(() => draw(d)).toThrow();
});

it('格子移动、重复放置和阻挡', () => {
  const b = place(place({width:3,height:1,cells:{}},'a',0,0),'b',1,0);
  expect(() => place(b,'a',1,0)).toThrow();
  expect(() => place(b,'b',3,0)).toThrow();
  expect(place(b,'a',2,0).cells).toEqual({'2,0':'a','1,0':'b'});
  expect(place(b,'a',0,0)).toEqual(b);
});

it('标签全部满足才加成，同名拒绝，末步达标优先', () => {
  const bonus = {id:'x',tags:['a','b'],factor:2};
  expect(attribute(1,['a'],[bonus])).toBe(1);
  expect(() => attribute(1,[],[bonus,bonus])).toThrow();
  const score = attribute(1,['b','a'],[bonus,{id:'y',add:1}]);
  expect(tally(0,score,4,0).outcome).toBe('win');
  expect(tally(0,score,5,0).outcome).toBe('loss');
  expect(tally(0,score,5,1).outcome).toBe('playing');
});
