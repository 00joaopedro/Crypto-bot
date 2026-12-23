import {collectOkxDailyHistory} from './okx-history.js';
import {classifyOkxReadError,okxEnvelopeData} from './okx-response-error.js';
import type {Candle} from './types.js';
export const DAY=86400000;
export type DailyWindow={startUtc:string;endExclusiveUtc:string;warmupDays:number};
export type DailyRules={minimumQuantity:number;quantityStep:number;priceTick:number};
export type DailyData={window:DailyWindow;instruments:{symbol:string;rules:DailyRules;days:Candle[]}[]};
export function validateDailyData(data:DailyData,window:DailyWindow,universe:string[]){
 const start=Date.parse(window.startUtc),end=Date.parse(window.endExclusiveUtc),first=start-window.warmupDays*DAY,count=(end-first)/DAY;
 if(!Number.isSafeInteger(count)||count<=window.warmupDays||first%DAY||end%DAY||window.warmupDays!==121||JSON.stringify(data.window)!==JSON.stringify(window)||JSON.stringify(data.instruments.map(d=>d.symbol))!==JSON.stringify(universe))throw Error('Frozen daily window/universe mismatch');
 for(const d of data.instruments){
  if(!Object.values(d.rules).every(x=>Number.isFinite(x)&&x>0)||d.days.length!==count)throw Error('Incomplete daily coverage/rules: '+d.symbol);
  for(let i=0;i<count;i++){const c=d.days[i]!;if(c.timestamp!==first+i*DAY||![c.open,c.close,c.low,c.high,c.volume].every(Number.isFinite)||c.low<=0||c.low>Math.min(c.open,c.close)||c.high<Math.max(c.open,c.close)||c.volume<0)throw Error('Invalid or missing daily candle: '+d.symbol);}
 }
}
export async function collectDailyData(window:DailyWindow,universe:string[],transport:typeof fetch=fetch,pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))){
 const get=async(path:string,query:Record<string,string>)=>{
  if(!['/api/v5/public/instruments','/api/v5/market/history-candles'].includes(path))throw Error('Public read only');
  for(let attempt=0;;attempt++)try{
   await pause(300);const r=await transport('https://openapi.okx.com'+path+'?'+new URLSearchParams(query),{method:'GET',redirect:'error',signal:AbortSignal.timeout(15000)}),j=await r.json();
   okxEnvelopeData(j,r.status);return j;
  }catch(e){const safe=classifyOkxReadError(e);if(!safe.retryableRead||attempt>=3)throw safe;await pause(1000*2**attempt);}
 };
 const rows=okxEnvelopeData(await get('/api/v5/public/instruments',{instType:'SPOT'})) as Record<string,unknown>[],instruments:DailyData['instruments']=[];
 for(const symbol of universe){
  const match=rows.filter(r=>r.instId===symbol.replace('/','-')&&r.instType==='SPOT'&&r.state==='live');
  if(match.length!==1)throw Error('Missing live public instrument: '+symbol);
  const r=match[0]!,rules={minimumQuantity:Number(r.minSz),quantityStep:Number(r.lotSz),priceTick:Number(r.tickSz)};
  if(!Object.values(rules).every(x=>Number.isFinite(x)&&x>0))throw Error('Unknown public rules: '+symbol);
  const days=await collectOkxDailyHistory(q=>get('/api/v5/market/history-candles',q),symbol.replace('/','-'),Date.parse(window.startUtc)-window.warmupDays*DAY,Date.parse(window.endExclusiveUtc),Date.now());
  instruments.push({symbol,rules,days});console.log(JSON.stringify({symbol,confirmedDays:days.length}));
 }
 const data={window,instruments};validateDailyData(data,window,universe);return data;
}
