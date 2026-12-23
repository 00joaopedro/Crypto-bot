import {collectOkxDailyHistory} from './okx-history.js';
import {classifyOkxReadError,okxEnvelopeData} from './okx-response-error.js';
import {DAY,validateDailyData,type DailyData,type DailyWindow} from './momentum-100-data.js';
import type {Candle} from './types.js';
export function extendDailyData(prior:DailyData,window:DailyWindow,prefixes:Record<string,Candle[]>):DailyData{
 const data={window,instruments:prior.instruments.map(d=>({...d,days:[...(prefixes[d.symbol]??[]),...d.days]}))};
 validateDailyData(data,window,prior.instruments.map(d=>d.symbol));
 return data;
}
export async function collectRotationPrefix(prior:DailyData,window:DailyWindow,transport:typeof fetch=fetch,pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))){
 const prefixes:Record<string,Candle[]>={};
 const start=Date.parse(window.startUtc)-window.warmupDays*DAY;
 for(const d of prior.instruments){
  const end=d.days[0]!.timestamp;
  prefixes[d.symbol]=await collectOkxDailyHistory(async query=>{
   for(let attempt=0;;attempt++)try{
    await pause(300);
    const response=await transport('https://openapi.okx.com/api/v5/market/history-candles?'+new URLSearchParams(query),{method:'GET',redirect:'error',signal:AbortSignal.timeout(15000)}),json=await response.json();
    okxEnvelopeData(json,response.status);return json;
   }catch(e){const safe=classifyOkxReadError(e);if(!safe.retryableRead||attempt>=3)throw safe;await pause(1000*2**attempt);}
  },d.symbol.replace('/','-'),start,end,Date.now());
  console.log(JSON.stringify({symbol:d.symbol,prefixDays:prefixes[d.symbol]!.length}));
 }
 return extendDailyData(prior,window,prefixes);
}
