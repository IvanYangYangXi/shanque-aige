import { create } from 'zustand';

export const useCurveSelection=create(()=>({id:'',index:0}));
export function selectCurvePoint(id:string,index:number) {
  useCurveSelection.setState({id,index});
}
