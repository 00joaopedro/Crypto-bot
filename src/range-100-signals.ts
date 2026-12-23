import type {Candle} from './types.js';
import {features} from './momentum-100-replay.js';
import {turnoverMedian,type Regime} from './adaptive-100-policy.js';
export type Arm='range-control'|'range-complement'|'range-neutral';
export type RangeSignal={low:number;target:number;stop:number;vol:number};
export function rangeSignal(days:Candle[],t:number):RangeSignal|null{
 if(t<120||t>=days.length) return null;
 const box=days.slice(t-21,t-1),low=Math.min(...box.map(b=>b.low)),high=Math.max(...box.map(b=>b.high)),width=high-low,target=(high+low)/2;
 if(width/target<.08||width/target>.35)return null;
 const path=box.slice(1).reduce((sum,b,i)=>sum+Math.abs(b.close-box[i]!.close),0);
 if(path<=0||Math.abs(box.at(-1)!.close-box[0]!.close)/path>.30)return null;
 const f=features(days,t),p=days[t-1]!,b=days[t]!;
 if(f.return60<-.10||f.vol<=0||turnoverMedian(days,t)<1e6||p.low>low+.20*width||p.close<low||p.close>high||
    b.low<low||b.close<=b.open||b.close<=p.close||b.close<low+.25*width||b.close>=target)return null;
 return {low,target,stop:low-.25*f.atr,vol:f.vol};
}
export function marketAllows(arm:Arm,regime:Regime,btc20:number,breadth:number){
 if(arm==='range-control')return true;
 return btc20>=-.05&&breadth>=.25&&(arm==='range-neutral'?regime==='neutral':regime!=='risk-on');
}
export function intradayExit(bar:Candle,stop:number,target:number){
 if(bar.low<=stop)return {price:Math.min(bar.open,stop),reason:'STOP_LOSS'};
 if(bar.high>=target)return {price:target,reason:'TARGET'};
 return null;
}
