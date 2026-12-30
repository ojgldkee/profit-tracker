const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const code=fs.readFileSync('supabase/functions/profit-reign/index.ts','utf8');
const section=stripTypeScriptTypes(code.slice(code.indexOf('async function reignGet('),code.indexOf('async function syncReign(')));
function setup(fetch){const ctx={fetch,Response,AbortSignal,URLSearchParams,Math,Date,setTimeout:fn=>fn()};vm.createContext(ctx);vm.runInContext(section+'\nthis.listPages=listPages;this.reignGet=reignGet;',ctx);return ctx;}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
test('Reign retrieves more than 25 cursor pages',async()=>{let page=0;const c=setup(async()=>json({data:[++page],nextPageToken:page<31?String(page):null}));const rows=await c.listPages('reign_test_fake','/v1/transactions',{},'500');assert.equal(rows.length,31);assert.equal(rows[30],31);});
test('Reign retries a transient 503',async()=>{let n=0;const c=setup(async()=>++n===1?json({},503):json({data:[1]}));const rows=await c.listPages('reign_test_fake','/v1/transactions',{},'500');assert.equal(rows.length,1);assert.equal(n,2);});
test('Reign rejects repeated cursor without silent partial success',async()=>{const c=setup(async()=>json({data:[1],nextPageToken:'same'}));await assert.rejects(c.listPages('reign_test_fake','/v1/transactions',{},'500'),/repeated a cursor/);});
test('Reign does not retry missing authorization',async()=>{let n=0;const c=setup(async()=>{n++;return json({detail:'Unauthorized'},401)});await assert.rejects(c.reignGet('reign_test_fake','/v1/me'),/Unauthorized/);assert.equal(n,1);});
