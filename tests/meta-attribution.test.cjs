const test=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
const app=fs.readFileSync("app.js","utf8");
const ctx=vm.createContext({n:v=>Number(v||0),state:{},metaAccountKey:v=>v.replace(/^act_/,"")});
vm.runInContext(app.slice(app.indexOf("function metaWebsiteRow"),app.indexOf("function renderCreatives")),ctx);
vm.runInContext(app.slice(app.indexOf("function assetFor"),app.indexOf("function creativeMeta")),ctx);
test("Meta purchase totals use only website actions and matching values",()=>{
 const actions=(v)=>[{action_type:"purchase",value:"45"},{action_type:"omni_purchase",value:"45"},{action_type:"offsite_conversion.fb_pixel_purchase",value:v}];
 const row={provider:"meta",purchases:45,raw:{date_start:"2026-12-29",actions:actions("13"),action_values:actions("293.10")}};
 const r=ctx.metaWebsiteRow(row);
 assert.equal(r.purchases,13);assert.equal(r.purchase_value,293.1);
 row.raw.actions.pop();row.raw.action_values=[];
 assert.equal(ctx.metaWebsiteRow(row).purchases,0);assert.equal(ctx.metaWebsiteRow(row).purchase_value,0);
});
test("identical ad names and mismatched accounts cannot supply the preview",()=>{
 const ad={provider:"meta",account_id:"act_1",ad_id:"12345",ad_name:"Static"};
 ctx.state.assets=[{...ad,ad_id:"12346"},{...ad,account_id:"act_2"}];
 assert.equal(ctx.assetFor(ad),null);
 ctx.state.assets.push({...ad,account_id:"1"});
 assert.equal(ctx.assetFor(ad).ad_id,"12345");
});
