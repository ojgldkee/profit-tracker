/* Opens every page at phone and computer size with made-up sample data and saves pictures.
   Nothing touches the real database: every network call is answered from fixture.cjs.

   Use:  NODE_PATH=<folder with playwright, @supabase/supabase-js, @fortawesome/fontawesome-free> \
         node tests/visual/run.cjs <app folder> <output folder> [fixed time, ISO]            */
const http=require("node:http"), fs=require("node:fs"), path=require("node:path");
const {chromium}=require("playwright");
const makeFixture=require("./fixture.cjs");
const appDir=path.resolve(process.argv[2]||"."), outDir=path.resolve(process.argv[3]||"shots"), NOW=process.argv[4]||"2027-01-12T21:30:00Z";
const lib=name=>require.resolve(name);
const TYPES={".html":"text/html",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".png":"image/png",".woff2":"font/woff2",".ttf":"font/ttf"};

function filterRows(rows, url){
  let out=rows;
  for(const [key,raw] of url.searchParams){
    if(["select","order","limit","offset"].includes(key)) continue;
    const m=raw.match(/^(eq|gte|lte|gt|lt|in)\.(.*)$/); if(!m) continue;
    const [,op,val]=m, get=r=>key.split(".").reduce((o,k)=>o==null?o:o[k],r);
    const cmp=(a,b)=>{const da=Date.parse(a),db=Date.parse(b);if(/T/.test(String(a))&&!Number.isNaN(da)&&!Number.isNaN(db))return da-db;return String(a)<String(b)?-1:String(a)>String(b)?1:0};
    out=out.filter(r=>{const v=get(r); if(v==null) return false;
      if(op==="eq") return String(v)===val; if(op==="in") return val.replace(/[()]/g,"").split(",").includes(String(v));
      const c=cmp(v,val); return op==="gte"?c>=0:op==="lte"?c<=0:op==="gt"?c>0:c<0});
  }
  const sel=url.searchParams.get("select")||"";
  const alias=[...sel.matchAll(/([a-z_]+):raw->>?([a-z_]+)/g)];
  if(alias.length) out=out.map(r=>{const c=Object.assign({},r);for(const [,a,k] of alias)c[a]=r.raw?r.raw[k]:null;return c});
  return out;
}

(async()=>{
  fs.mkdirSync(outDir,{recursive:true});
  const fx=makeFixture(NOW);
  const server=http.createServer((req,res)=>{
    const file=path.join(appDir,decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/,"")||"index.html");
    if(!file.startsWith(appDir)||!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.writeHead(404);res.end();return}
    res.writeHead(200,{"content-type":TYPES[path.extname(file)]||"application/octet-stream"});fs.createReadStream(file).pipe(res);
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const base="http://127.0.0.1:"+server.address().port+"/index.html";
  const browser=await chromium.launch({executablePath:process.env.CHROME||"/usr/bin/google-chrome",args:["--no-sandbox"]});
  const hasNew=fs.existsSync(path.join(appDir,"today.js"));
  const pages=(hasNew?["today","products2","vip","goal","trust"]:[]).concat(["overview","profit","ads","creatives","customers","subscriptions","payments","planning","orders","products","expenses","settings"]);
  const problems=[];
  for(const [size,opts] of [["phone",{viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true}],["computer",{viewport:{width:1440,height:900},deviceScaleFactor:1}]]){
    const ctx=await browser.newContext(opts);
    const page=await ctx.newPage();
    await page.clock.setFixedTime(new Date(NOW));
    page.on("console",m=>{if(m.type()==="error"&&!/Failed to load resource/.test(m.text())) problems.push(size+": "+m.text().slice(0,300))});
    page.on("pageerror",e=>problems.push(size+": PAGE ERROR "+String(e).slice(0,300)));
    await page.route("**/*",async route=>{
      const url=new URL(route.request().url());
      if(url.hostname==="127.0.0.1") return route.continue();
      if(url.hostname==="cdn.jsdelivr.net") return route.fulfill({path:lib("@supabase/supabase-js/dist/umd/supabase.js"),contentType:"text/javascript"});
      if(url.hostname==="cdnjs.cloudflare.com"){
        const root=path.dirname(path.dirname(lib("@fortawesome/fontawesome-free/css/all.min.css")));
        const rel=url.pathname.includes("/webfonts/")?"webfonts/"+path.basename(url.pathname):"css/all.min.css";
        return route.fulfill({path:path.join(root,rel),contentType:TYPES[path.extname(rel)]});
      }
      if(url.pathname.startsWith("/auth/v1")) return route.fulfill({json:{user:{id:"u1",email:"sample@example.com"}}});
      if(url.pathname.startsWith("/functions/v1/")){
        let body={}; try{body=JSON.parse(route.request().postData()||"{}")}catch(e){}
        if(body.action==="getStatus") return route.fulfill({json:{store:fx.store,stores:[fx.store],integrations:fx.integrations,runs:fx.runs}});
        if(body.action==="creativeMedia"&&body.full) return route.fulfill({json:{items:[{id:body.ad_ids[0],kind:"image",image:"https://sample.fbcdn.net/full/"+body.ad_ids[0]+".svg"}]}});
        if(body.action==="deleteExpense"){
          const hit=x=>body.series_id?String(x.notes||"").startsWith("series:"+body.series_id+"|")&&(!body.after||x.day>body.after):String(x.id)===String(body.id);
          const n=fx.tables.expenses.filter(hit).length; fx.tables.expenses=fx.tables.expenses.filter(x=>!hit(x));
          return route.fulfill(n?{json:{ok:true,removed:n}}:{status:404,json:{error:"That bill was not found, so nothing was removed."}});
        }
        if(body.action==="campaignStatus"){
          const seen=new Map(); for(const r of fx.tables.ad_daily) seen.set(r.campaign_id,{provider:"meta",account_id:r.account_id,campaign_id:r.campaign_id,campaign_name:r.campaign_name,status:"ACTIVE"});
          const list=[...seen.values()]; list[list.length-1].status="PAUSED";
          list.push({provider:"meta",account_id:list[0].account_id,campaign_id:"999",campaign_name:"Brand New Sample | CBO | Test #1",status:"ACTIVE"});
          return route.fulfill({json:{campaigns:list,failed:[],checked_at:NOW}});
        }
        return route.fulfill({json:{campaigns:[],items:[],ok:true}});
      }
      const pic=url.pathname.match(/(media|full)\/(\d+)\./);
      if(pic){ // saved ad pictures: square, tall, and the broken 1080x64 slice
        const kind=Number(pic[2].slice(-1)), [w,h]=pic[1]==="full"?[1254,1254]:kind===3?[1080,64]:kind===1?[720,1280]:[1254,1254];
        return route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><rect width="100%" height="100%" fill="'+(pic[1]==="full"?"#2f7d4f":"#9a4b2f")+'"/><rect x="12" y="12" width="'+(w-24)+'" height="'+(h-24)+'" fill="none" stroke="#fff" stroke-width="16"/></svg>'});
      }
      if(url.pathname.startsWith("/rest/v1/")){
        const table=url.pathname.split("/").pop();
        const method=route.request().method();
        if(method!=="GET"&&["supplier_purchases","products"].includes(table)){
          const list=fx.tables[table]=fx.tables[table]||[], sent=JSON.parse(route.request().postData()||"null"); let out=filterRows(list,url);
          if(method==="POST"){out=[{id:"sp"+list.length,...sent}];list.push(...out)}
          else if(method==="PATCH") out.forEach(r=>Object.assign(r,sent));
          else if(method==="DELETE") fx.tables[table]=list.filter(r=>!out.includes(r));
          if(table==="supplier_purchases") for(const r of [...out]){ // what the database does by itself
            fx.tables.cost_rules=fx.tables.cost_rules.filter(c=>!(c.label===r.product_title&&Number(c.priority)===Number(r.units)));
            if(method!=="DELETE") fx.tables.cost_rules.push({id:"cr"+r.units+r.product_title,store_id:fx.store.id,kind:"qty_cost",label:r.product_title,priority:r.units,value:r.amount,active:true});
          }
          return route.fulfill({json:out});
        }
        const rows=filterRows(fx.tables[table]||[],url);
        const single=(route.request().headers()["accept"]||"").includes("vnd.pgrst.object");
        if(single) return route.fulfill({status:rows.length?200:406,json:rows[0]||{code:"PGRST116",message:"no rows"}});
        const range=(route.request().headers()["range"]||"").match(/(\d+)-(\d+)/);
        const from=range?Number(range[1]):Number(url.searchParams.get("offset")||0), to=range?Number(range[2]):from+Number(url.searchParams.get("limit")||rows.length)-1;
        return route.fulfill({json:rows.slice(from,to+1)});
      }
      return route.abort();
    });
    await page.addInitScript(({store,now})=>{
      const exp=Math.floor(new Date(now).getTime()/1000)+86400;
      localStorage.setItem("sb-mujnjfllyklnuydoiotj-auth-token",JSON.stringify({access_token:"sample.sample.sample",refresh_token:"sample",token_type:"bearer",expires_in:86400,expires_at:exp,user:{id:"u1",email:"sample@example.com",aud:"authenticated",role:"authenticated"}}));
      localStorage.setItem("pt_store_id",store);
    },{store:fx.store.id,now:NOW});
    const t0=Date.now();
    await page.goto(base);
    if(hasNew){
      await page.waitForFunction(()=>document.querySelector("#pt-today .pt-tile"),null,{timeout:20000});
      console.log(size+": first numbers on screen after "+(Date.now()-t0)+" ms");
      await page.waitForFunction(()=>window.PT&&PT.win&&!PT.partial&&!document.body.classList.contains("is-loading"),null,{timeout:30000});
      console.log(size+": everything loaded after "+(Date.now()-t0)+" ms");
    }else{
      await page.waitForFunction(()=>!document.getElementById("app").classList.contains("hidden")&&!document.body.classList.contains("is-loading")&&document.querySelector("#overview-metrics .metric"),null,{timeout:30000});
      console.log(size+": old first screen after "+(Date.now()-t0)+" ms");
    }
    await page.waitForTimeout(700);
    for(const name of pages){
      await page.evaluate(p=>openPage(p),name);
      await page.waitForTimeout(500);
      if(name==="today"&&hasNew){
        await page.screenshot({path:path.join(outDir,size+"-today-top.png")});
        await page.evaluate(()=>{const b=document.querySelector("[data-campaign]");if(b)b.click()});
        await page.waitForTimeout(200);
      }
      if(name==="creatives"&&hasNew){
        await page.waitForTimeout(900);
        const bad=await page.evaluate(()=>[...document.querySelectorAll("#creative-grid .mc-card")].filter(c=>{const t=c.querySelector(".mc-thumb"),i=t.querySelector("img");return !i||i.naturalWidth/i.naturalHeight>3||Math.abs(t.clientWidth*5/4-t.clientHeight)>2||i.clientHeight>t.clientHeight}).length+"/"+document.querySelectorAll("#creative-grid .mc-card").length);
        console.log(size+": ad pictures wrong "+bad);
        if(!/^0\/[1-9]/.test(bad)) problems.push(size+": ad pictures wrong "+bad);
      }
      if(name==="products"&&hasNew){
        const keep=JSON.stringify([fx.tables.cost_rules,fx.tables.supplier_purchases||[],fx.tables.products||[]]);
        const title="Thick Toenail Clippers", before=await page.evaluate(()=>PT.compute().t.costMissingOrders);
        const picked=await page.evaluate(t=>{const el=[...document.querySelectorAll("#page-products [data-title],#page-products button,#page-products .list-row")].find(e=>(e.dataset.title||e.textContent).includes(t));el?.click();return !!el},title);
        await page.waitForTimeout(300);
        if(!picked||!await page.$(".product-card .unit-cost")) problems.push(size+": could not open a product to type a cost");
        else{
          await page.fill('.unit-cost[data-qty="1"]',"7.50"); await page.fill('.unit-cost[data-qty="2"]',"11.30"); await page.click(".unit-save"); await page.waitForTimeout(2500);
          const got=await page.evaluate(t=>({toast:document.getElementById("toast").textContent,table:PT.win.costTable[t],missing:PT.compute().t.costMissingOrders}),title);
          console.log(size+": typed cost "+JSON.stringify(got)+" missing before "+before);
          if(!got.table||got.table[1]!==7.5||got.table[2]!==11.3||!fx.tables.supplier_purchases.some(r=>r.product_title===title&&Number(r.units)===2&&Number(r.amount)===11.3)) problems.push(size+": a typed cost did not reach the database");
        }
        [fx.tables.cost_rules,fx.tables.supplier_purchases,fx.tables.products]=JSON.parse(keep);
        await page.evaluate(()=>{Object.keys(localStorage).filter(k=>k.startsWith("pt_qty_cost_")).forEach(k=>localStorage.removeItem(k));return loadData().then(()=>render())}); await page.waitForTimeout(1500);
      }
      if(name==="expenses"&&hasNew){
        await page.screenshot({path:path.join(outDir,size+"-expenses-closed.png"),fullPage:true});
        const [file]=await Promise.all([page.waitForEvent("download"),page.evaluate(()=>{document.getElementById("small-bills").open=true;document.getElementById("small-csv").click()})]);
        const text=fs.readFileSync(await file.path(),"utf8"), shown=await page.evaluate(()=>document.querySelectorAll("#small-bills .fee-row").length);
        if(text.trim().split("\r\n").length!==shown+1) problems.push(size+": small charges file does not match the list");
        await page.evaluate(()=>document.querySelector("#small-bills .fee-edit").click());
        if(!await page.evaluate(()=>document.getElementById("small-bills").open&&!!document.querySelector("#small-bills .fee-editor"))) problems.push(size+": editing a small charge closed the list");
        await page.evaluate(()=>document.querySelector(".fee-cancel").click());
        const before=fx.tables.expenses.slice(), target=await page.evaluate(()=>{document.body.classList.add("is-loading");const b=document.querySelector("#expense-list article .fee-remove");return {id:b.dataset.id,label:b.closest(".fee-row").querySelector("b").textContent}});
        const sel='.fee-remove[data-id="'+target.id+'"]';
        await page.click(sel); const asked=await page.textContent(sel);
        if(fx.tables.expenses.length!==before.length||!/again/.test(asked)) problems.push(size+": Remove did not ask first");
        await page.click(sel); await page.waitForTimeout(1500);
        await page.evaluate(()=>document.body.classList.remove("is-loading"));
        const today=NOW.slice(0,10), rows=before.filter(x=>String(x.notes||"").startsWith("series:"+target.id+"|")), left=fx.tables.expenses.filter(x=>rows.some(r=>r.id===x.id));
        const inList=await page.evaluate(id=>!!document.querySelector('#expense-list article .fee-remove[data-id="'+id+'"]'),target.id);
        console.log(size+": removed "+target.label+", bills "+rows.length+" -> "+left.length);
        if(inList||left.some(x=>x.day>today)||left.length!==rows.filter(x=>x.day<=today).length) problems.push(size+": Remove did not work");
        await page.screenshot({path:path.join(outDir,size+"-expenses-removed.png"),fullPage:true});
        fx.tables.expenses=before;
      }
      if(name==="ads"&&hasNew){
        await page.waitForTimeout(400);
        await page.screenshot({path:path.join(outDir,size+"-ads-table.png")});
        const same=await page.evaluate(()=>{
          state.adStatus="all";renderAds();
          const shown=[...document.querySelectorAll("#ad-campaign-list tbody tr")].map(r=>[r.querySelector(".ax-name strong").textContent,r.querySelector(".ax-call .pt-badge")?.textContent]);
          const bad=PT.compute().campaigns.filter(c=>{const r=shown.find(x=>x[0]===c.name);if(!r)return true;const off=state.adInventory.rows.find(x=>x.campaign_id===c.campaign_id)?.status!=="ACTIVE";return off?!/Lost money|Made money|Can't tell/.test(r[1]):r[1]!==c.label});
          return {rows:shown,bad:bad.length};
        });
        console.log(size+": what to do "+JSON.stringify(same));
        if(same.bad||!same.rows.length) problems.push(size+": All ads and Today disagree on what to do");
        await page.evaluate(()=>{document.querySelector('[data-sort="verdict"]').click();document.getElementById("whatif-box").open=true;const s=document.getElementById("wi-product");if(s&&s.options.length>1){s.selectedIndex=1;s.dispatchEvent(new Event("change"))}});
        const calc=await page.evaluate(()=>document.querySelectorAll("#wi-out .pt-tile").length);
        if(!calc) problems.push(size+": the what-if box shows nothing");
        const moved=await page.evaluate(()=>{openPage("tests");return document.getElementById("page-ads").classList.contains("active")});
        if(!moved) problems.push(size+": the old Tests link goes nowhere");
        await page.evaluate(()=>{state.adStatus="all";renderAds()});
      }
      await page.screenshot({path:path.join(outDir,size+"-"+name+".png"),fullPage:true});
      const wide=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
      if(wide>2){
        const who=await page.evaluate(()=>{const w=document.documentElement.clientWidth;return [...document.querySelectorAll(".page.active *")].filter(e=>e.getBoundingClientRect().right>w+2&&e.getBoundingClientRect().width>0).slice(0,4).map(e=>e.tagName.toLowerCase()+(e.id?"#"+e.id:"")+(e.className&&typeof e.className==="string"?"."+e.className.trim().split(/\s+/).join("."):"")).join(", ")});
        problems.push(size+": page '"+name+"' is "+wide+"px wider than the screen ("+who+")");
      }
    }
    if(hasNew){
      await page.evaluate(()=>{openPage("today");PT.explain("profit")});
      await page.waitForTimeout(300);
      await page.screenshot({path:path.join(outDir,size+"-explain-profit.png")});
      if(size==="phone"){
        await page.evaluate(()=>{document.getElementById("metric-drawer").classList.add("hidden");document.getElementById("menu-btn").click();document.getElementById("nav-more").open=true});
        await page.waitForTimeout(400);
        await page.screenshot({path:path.join(outDir,size+"-menu.png")});
      }
      // Yesterday is exactly one finished day on every page
      await page.evaluate(()=>{document.getElementById("metric-drawer").classList.add("hidden");document.body.classList.remove("nav-open");document.querySelector('#range-chips button[data-range="-1"]').click()});
      await page.waitForFunction(()=>state.range===-1&&PT.win&&!PT.partial&&!document.body.classList.contains("is-loading"),null,{timeout:20000});
      for(const p of pages){await page.evaluate(x=>openPage(x),p);await page.waitForTimeout(120)}
      const y=await page.evaluate(()=>{openPage("today");const d=shiftDate(storeToday(),-1),t=PTLedger.totals(PT.ledger,d,d),v=PT.compute().t;
        return {title:document.getElementById("page-title").textContent,sales:[t.sales,v.sales],net:[t.netSales,summary().net],profit:[t.profitEstimate,summary().profit],spend:[t.adSpend,state.ads.reduce((s,a)=>s+Number(a.spend),0)],otherDays:state.orders.filter(o=>PTLedger.dayOf(o.created_at,storeZone())!==d).length+state.ads.filter(a=>a.day!==d).length,orders:v.orders}});
      console.log(size+": yesterday "+JSON.stringify(y));
      if(y.title!=="Yesterday"||y.otherDays||!y.orders||[y.sales,y.net,y.profit,y.spend].some(([a,b])=>Math.abs(a-b)>0.02)) problems.push(size+": Yesterday does not match the day itself");
      await page.screenshot({path:path.join(outDir,size+"-yesterday.png")});
      // dates stay the same when changing pages
      await page.evaluate(()=>{document.body.classList.remove("nav-open");document.querySelector('#range-chips button[data-range="7"]').click()});
      await page.waitForFunction(()=>state.range===7&&!document.body.classList.contains("is-loading"),null,{timeout:20000});
      for(const p of ["profit","vip","today"]){await page.evaluate(x=>openPage(x),p);await page.waitForTimeout(200)}
      const range=await page.evaluate(()=>state.range);
      if(range!==7) problems.push(size+": the date range changed while switching pages (now "+range+")");
      await page.reload();
      await page.waitForFunction(()=>window.PT&&PT.win&&!PT.partial&&!document.body.classList.contains("is-loading")&&state.daily.length>0,null,{timeout:30000});
      await page.waitForTimeout(600);
      const after=await page.evaluate(()=>state.range);
      if(after!==7) problems.push(size+": the date range was not remembered after a reload (now "+after+")");
      const snap=await page.evaluate(()=>{const v=PT.compute();return {range:state.range,profit:v.t.profit,most:v.t.profitEstimate,sales:v.t.sales,orders:v.t.orders,spend:v.t.adSpend,legacyNet:summary().net,legacyProfit:summary().profit,netSales:v.t.netSales}});
      console.log(size+": week numbers "+JSON.stringify(snap));
      if(Math.abs(snap.legacyNet-snap.netSales)>0.02) problems.push(size+": older pages disagree with Today on sales ("+snap.legacyNet+" vs "+snap.netSales+")");
      if(Math.abs(snap.legacyProfit-snap.most)>0.02) problems.push(size+": older pages disagree with Today on profit ("+snap.legacyProfit+" vs "+snap.most+")");
    }
    await ctx.close();
  }
  await browser.close(); server.close();
  console.log(problems.length?"PROBLEMS:\n"+[...new Set(problems)].join("\n"):"No console errors, no sideways scrolling.");
  process.exit(problems.length?1:0);
})().catch(e=>{console.error(e);process.exit(2)});
