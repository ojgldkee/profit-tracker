const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('app.js','utf8');
const section=source.slice(source.indexOf('async function readWithRetry('),source.indexOf('function dataWarning('));
const ctx={delay:async()=>{},isNetworkFailure:e=>/fetch/i.test(e?.message||''),Math};
vm.createContext(ctx);vm.runInContext(section+'\nthis.readAllRows=readAllRows;',ctx);
test('paginates beyond prior 10,000 transaction cap',async()=>{
 const all=Array.from({length:12503},(_,id)=>id);
 const result=await ctx.readAllRows({range:async(from,to)=>({data:all.slice(from,to+1),error:null})});
 assert.equal(result.data.length,12503);assert.equal(result.data[12502],12502);
});
test('retries transient page failure without duplicate rows',async()=>{
 let attempts=0;const result=await ctx.readAllRows({range:async(from)=>{if(++attempts===1)return {status:503,error:{message:'unavailable'}};return {data:from===0?[1,2,3]:[],error:null}}});
 assert.equal(attempts,2);assert.deepEqual(Array.from(result.data),[1,2,3]);
});
test('failed later page must never return partial ledger as success',async()=>{
 const result=await ctx.readAllRows({range:async(from)=>from===0?{data:Array(1000).fill(7),error:null}:{status:403,error:{message:'forbidden'}}});
 assert.equal(result.data,null);assert.equal(result.error.message,'forbidden');
});
test('exact multiple retrieves final empty page',async()=>{
 let pages=0;const result=await ctx.readAllRows({range:async(from)=>{pages++;return {data:from<2000?Array(1000).fill(1):[],error:null}}});
 assert.equal(pages,3);assert.equal(result.data.length,2000);
});
