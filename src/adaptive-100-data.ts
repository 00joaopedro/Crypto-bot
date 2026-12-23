import {isDeepStrictEqual} from 'node:util';
import {collectDailyData,validateDailyData,type DailyData} from './momentum-100-data.js';
import {MissingConfirmedCandleError} from './okx-history.js';
export type Expansion={data:DailyData;excluded:{symbol:string;reason:'missing-live-instrument'|'missing-confirmed-history'}[]};
export async function expandDaily(prior:DailyData,symbols:string[],minimum:number,collect=collectDailyData):Promise<Expansion>{
 const data:DailyData={window:prior.window,instruments:[...prior.instruments]},excluded:Expansion['excluded']=[];
 for(const symbol of symbols){
  try{
   const one=await collect(prior.window,[symbol]);
   validateDailyData(one,prior.window,[symbol]);
   data.instruments.push(one.instruments[0]!);
  }catch(e){
   if(e instanceof MissingConfirmedCandleError)excluded.push({symbol,reason:'missing-confirmed-history'});
   else if(e instanceof Error&&e.message==='Missing live public instrument: '+symbol)excluded.push({symbol,reason:'missing-live-instrument'});
   else throw e;
   console.warn(JSON.stringify(excluded.at(-1)));
  }
 }
 const result={data,excluded};validateExpansion(result,prior,symbols,minimum);return result;
}
export function validateExpansion(expanded:Expansion,prior:DailyData,symbols:string[],minimum:number){
 const original=prior.instruments.map(d=>d.symbol),excluded=expanded.excluded.map(e=>e.symbol);
 if(new Set([...original,...symbols]).size!==original.length+symbols.length||
    new Set(excluded).size!==excluded.length||expanded.excluded.some(e=>!symbols.includes(e.symbol)||!['missing-live-instrument','missing-confirmed-history'].includes(e.reason)))throw Error('Invalid expansion coverage/exclusions');
 const expected=[...original,...symbols.filter(s=>!excluded.includes(s))];
 if(expected.length<minimum)throw Error('Insufficient complete expanded universe: '+expected.length);
 validateDailyData(expanded.data,prior.window,expected);
 if(!isDeepStrictEqual(expanded.data.instruments.slice(0,original.length),prior.instruments))throw Error('Archived original instrument changed');
}
