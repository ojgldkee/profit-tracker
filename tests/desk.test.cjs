const test=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
const app=fs.readFileSync("app.js","utf8");
const ctx=vm.createContext({state:{store:{id:"a"},provider:"all"},desk:{},metaAccountKey:v=>v.replace(/^act_/,""),n:Number,
 $:()=>({classList:{add(){}},setAttribute(){},scrollTo(){}})});
for(const [start,end] of [["function resetAdDesk","function setDeskLevel"],["function deskKey","function exportDesk"],["function campaignKey","function campaignScope"],["function adRates","function renderAdDetail"]]){
 vm.runInContext(app.slice(app.indexOf(start),app.indexOf(end)),ctx);
}
test("entering Ads always returns to Active campaigns and clears drilldown",()=>{
 Object.assign(ctx.state,{adStatus:"all",adQuery:"summer",openAd:"5"});
 Object.assign(ctx.desk,{level:2,campaign:{key:"old"},set:{key:"old"}});
 ctx.resetAdDesk();
 assert.equal(ctx.state.adStatus,"active");assert.equal(ctx.state.adQuery,"");assert.equal(ctx.state.openAd,null);
 assert.equal(ctx.desk.level,0);assert.equal(ctx.desk.campaign,null);assert.equal(ctx.desk.set,null);
});
test("same-named ad sets and ads under different parents stay separate",()=>{
 const r={provider:"meta",account_id:"act_5",campaign_id:"1",adset_id:"8",adset_name:"Broad",ad_id:"9"};
 assert.notEqual(ctx.deskKey(r,1),ctx.deskKey({...r,campaign_id:"2"},1));
 assert.notEqual(ctx.deskKey(r,2),ctx.deskKey({...r,adset_id:"7"},2));
 assert.equal(ctx.deskKey(r,1),ctx.deskKey({...r,adset_name:"Renamed"},1));
});
test("zero purchases and zero spend have undefined ratios",()=>{
 assert.equal(ctx.deskRate({purchases:0,spend:10},"cpa"),null);
 assert.equal(ctx.deskRate({revenue:0,spend:0},"roas"),null);
 assert.equal(ctx.deskRate({revenue:20,spend:10},"roas"),2);
});
