import { registerCommand, registerPanel } from '@aige/editor-sdk';
import { exampleStory, parseStory, sampleStory, storyDuration } from '../src/index';
import { mountStudio } from './studio';

registerCommand({
  id:'storykit.inspect', label:'分镜检查', description:'只读，{story}，省略时返回内置样例；返回每镜起点、建议的阅读时间与总时长。',
  run(_ctx,args) {
    const story=parseStory(args?.story===undefined ? exampleStory() : args.story);
    let start=0;
    const track=story.shots.map((q,index)=>{
      const minSeconds=Math.round(Array.from(q.line).length/5*10)/10;
      const row={index,start,minSeconds,fast:q.duration<minSeconds};
      start+=q.duration;
      return row;
    });
    return {story,track,duration:storyDuration(story)};
  },
});
registerCommand({
  id:'storykit.sample', label:'剧情时间轴采样', description:'只读，{story,seconds}，返回镜头号、演出、镜头相对位置、灯色和台词。',
  run(_ctx,args) {
    if(typeof args?.seconds!=='number')throw Error('需要秒数 seconds');
    return sampleStory(parseStory(args.story),args.seconds);
  },
});
registerPanel({
  id:'storykit.sequencer', title:'剧情分镜',
  render(host) { return mountStudio(host); },
});
