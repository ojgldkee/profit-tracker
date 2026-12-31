/* Products, VIP by product, Test board, What-if, January goal and Trust check.
   Built only from rows the app already has. Nothing here saves or changes anything. */
(function(){
  const L=PTLedger, F=PT.fmt, {usd, usd0, x2, pc, when, niceDay}=F;
  const active=id=>$("page-"+id)?.classList.contains("active");
  const wait=text=>'<div class="pt-wait"><i class="fa-solid fa-spinner fa-spin"></i> '+text+'</div>';
  const median=list=>{const s=list.slice().sort((a,b)=>a-b); if(!s.length) return null; const m=Math.floor(s.length/2); return s.length%2?s[m]:(s[m-1]+s[m])/2};
  const miss='<em class="pt-miss">cost missing</em>';

  /* ---------- Products ---------- */
  function productCards(v){
    const since=shiftDate(v.today,-29), map=new Map();
    for(const r of PT.ledger.rows){
      if(r.kind!=="product" || r.day<since) continue;
      const mine=r.costParts.filter(p=>p.title===r.titles[0]);
      if(!mine.length || new Set(r.titles).size!==1 || r.upsell) continue;
      const units=mine.reduce((s,p)=>s+p.units,0);
      const g=map.get(r.titles[0])||{title:r.titles[0], orders:0, byUnits:new Map()};
      g.orders++;
      const u=g.byUnits.get(units)||{charged:[], supplier:[]};
      u.charged.push(r.charged);
      if(mine.every(p=>p.source==="supplier")) u.supplier.push(mine.reduce((s,p)=>s+p.cost,0));
      g.byUnits.set(units,u);
      map.set(r.titles[0],g);
    }
    for(const title of Object.keys(PT.win.costTable)) if(!map.has(title) && !L.isZeroCostTitle(title)) map.set(title,{title, orders:0, byUnits:new Map()});
    const vipOf=new Map(v.vipRows.map(r=>[r.product,r]));
    return [...map.values()].sort((a,b)=>b.orders-a.orders||a.title.localeCompare(b.title)).map(g=>{
      const vip=vipOf.get(g.title), rate=vip&&vip.payRate!=null?vip.payRate:v.vipAll.payRate;
      const vipEach=rate==null?null:L.round2(rate*(L.VIP.price-(L.VIP.price*L.FEE_GUESS.rate+L.FEE_GUESS.flat)));
      const rows=[1,2,3].map(units=>{
        const seen=g.byUnits.get(units);
        const total=seen?median(seen.charged):null;
        let cost=L.tierCost(PT.win.costTable,g.title,units), source="saved";
        if(cost==null && seen && seen.supplier.length){cost=median(seen.supplier); source="supplier"}
        const e=total==null?null:L.orderEconomics({price:total},cost);
        return {units, total, cost, source, e, count:seen?seen.charged.length:0};
      });
      return {title:g.title, orders:g.orders, rows, vipEach, vip};
    });
  }
  function paintProducts(){
    const root=$("pt-products"); if(!root || !active("products2")) return;
    const v=PT.compute(); if(!v || PT.partial){root.innerHTML=wait("Loading products…");return}
    const q=($("pt-product-search")?.value||"").toLowerCase();
    const cards=productCards(v).filter(c=>!q||c.title.toLowerCase().includes(q));
    if(!cards.length){root.innerHTML='<p class="pt-note">No product matches.</p>';return}
    root.innerHTML=cards.map(c=>{
      const body=c.rows.map(r=>{
        const u=r.units+" unit"+(r.units===1?"":"s");
        if(!r.e) return '<div class="pt-prow"><span data-l="Order"><b>'+u+'</b></span><span class="pt-soft pt-span">No order of '+u+' in the last 30 days'+(r.cost!=null?" · saved cost "+usd(r.cost):" · "+miss)+'</span></div>';
        const e=r.e, m=e.costMissing;
        const at=cpa=>m?miss:'<b class="'+(e.at[cpa]>=0?"good":"bad")+'">'+usd(e.at[cpa])+'</b>';
        return '<div class="pt-prow"><span data-l="Order"><b>'+u+'</b><small>'+r.count+' order'+(r.count===1?"":"s")+'</small></span>'
          +'<span data-l="Order total">'+usd(r.total)+'</span>'
          +'<span data-l="Cost">'+(m?miss:usd(r.cost)+(r.source==="supplier"?'<small>supplier receipts</small>':""))+'</span>'
          +'<span data-l="Fee (guess)">'+usd(e.fee)+'</span>'
          +'<span data-l="Profit per order">'+(m?miss:'<b class="'+(e.profit>=0?"good":"bad")+'">'+usd(e.profit)+'</b>')+'</span>'
          +'<span data-l="Breakeven CPA">'+(m?miss:usd(e.breakevenCpa))+'</span>'
          +'<span data-l="Breakeven ROAS">'+(m?miss:x2(e.breakevenRoas))+'</span>'
          +'<span data-l="At $10 CPA">'+at(10)+'</span><span data-l="At $15 CPA">'+at(15)+'</span><span data-l="At $20 CPA">'+at(20)+'</span><span data-l="At $25 CPA">'+at(25)+'</span></div>';
      }).join("");
      const vipLine=c.vipEach==null?"No VIP trial has finished yet, so there is no VIP guess.":"Expected VIP per order: about "+usd(c.vipEach)+" (a guess: "+pc(c.vip&&c.vip.payRate!=null?c.vip.payRate:v.vipAll.payRate)+" of finished trials paid). Add it to the breakeven CPA only as a guess.";
      return '<article class="card pt-product"><div class="pt-cardhead"><h3>'+esc(c.title)+'</h3><small>'+c.orders+' order'+(c.orders===1?"":"s")+' in 30 days</small></div>'
        +'<div class="pt-ptable"><div class="pt-prow pt-phead"><span>Order</span><span>Order total</span><span>Cost</span><span>Fee (guess)</span><span>Profit per order</span><span>Breakeven CPA</span><span>Breakeven ROAS</span><span>At $10 CPA</span><span>At $15</span><span>At $20</span><span>At $25</span></div>'+body+'</div>'
        +'<p class="pt-note">'+vipLine+'</p></article>';
    }).join("")+'<p class="pt-note">Order total is the usual amount a customer paid for that many units in the last 30 days, with shipping and shipping protection. Cost is your saved cost. Profit per order is before ads and before VIP. To add or fix a cost, open More, then Product costs.</p>';
  }

  /* ---------- VIP by product ---------- */
  function paintVip(){
    const root=$("pt-vip"); if(!root || !active("vip")) return;
    const v=PT.compute(); if(!v || PT.partial){root.innerHTML=wait("Loading VIP…");return}
    if(!PT.win.reignSubs || !PT.win.reignSubs.length){root.innerHTML='<p class="pt-note">No VIP trials found. Connect Reign in More, then Settings.</p>';return}
    const rows=v.vipRows, sum=k=>rows.reduce((s,r)=>s+r[k],0);
    const all=L.vipMoney(PT.win.reignTx, storeZone());
    const tiles=[["Trials running",String(sum("running")),"Still inside the 10 days"],["Trials ended",String(sum("ended")),""],["Paid",String(sum("paid")),v.vipAll.payRate==null?"":pc(v.vipAll.payRate)+" of ended trials"],
      ["Real VIP money",usd(all.net),all.charges+" charges, "+usd(all.back)+" sent back"],["Expected (a guess)",v.vipAll.expected.known?usd(v.vipAll.expected.amount):"—","Running trials × pay rate × $39.99, after fees"]]
      .map(([a,b,c])=>'<div class="pt-tile pt-static"><span>'+a+'</span><b>'+b+'</b><small>'+c+'</small></div>').join("");
    const prices=all.prices.map(p=>p.count+" at "+usd(p.price)).join(", ");
    root.innerHTML='<div class="pt-tiles pt-small">'+tiles+'</div><article class="card"><div class="pt-vtable"><div class="pt-vrow pt-vhead"><span>Product</span><span>Trials running</span><span>Trials ended</span><span>Paid</span><span>Failed charges</span><span>Cancels</span><span>Refunds</span><span>VIP money</span><span>Per buyer</span></div>'
      +rows.map(r=>'<div class="pt-vrow"><span class="pt-vname"><b>'+esc(r.product)+'</b><small>'+r.trials+' buyer'+(r.trials===1?"":"s")+' with a trial'+(r.payRate!=null?" · "+pc(r.payRate)+" paid":"")+'</small></span><span data-l="Trials running">'+r.running+'</span><span data-l="Trials ended">'+r.ended+'</span><span data-l="Paid">'+r.paid+'</span><span data-l="Failed charges">'+r.failed+'</span><span data-l="Cancels">'+r.cancels+'</span><span data-l="Refunds">'+r.refunds+'</span><span data-l="VIP money"><b>'+usd(r.money)+'</b></span><span data-l="Per buyer">'+usd(r.moneyPerBuyer)+'</span></div>').join("")
      +'</div><p class="pt-note">All time, from Reign. VIP money is only what really went through'+(prices?" ("+prices+")":"")+', less voids and refunds. A product is the one the customer bought when the trial started. "Failed charges" counts buyers whose trial ended and whose card did not go through. Expected VIP is a guess and is never added to real money.</p></article>';
  }

  /* ---------- Test board ---------- */
  function paintTests(){
    const root=$("pt-tests"); if(!root || !active("tests")) return;
    const v=PT.compute(); if(!v || PT.partial){root.innerHTML=wait("Loading tests…");return}
    const rows=v.campaigns.slice().sort((a,b)=>(b.on-a.on)||(a.on?a.first.localeCompare(b.first)*-1:b.last.localeCompare(a.last)));
    if(!rows.length){root.innerHTML='<p class="pt-note">No tests yet.</p>';return}
    const line=c=>{
      const decide=L.addDays(c.first,L.RULES.decisionDays-1);
      const running=c.on?c.ageDays:Math.max(1,L.daysBetween(c.first,c.last)+1);
      const due=!c.on?'<span class="pt-soft">Stopped '+niceDay(c.last)+'</span>':(c.label==="Turn off"&&c.life.purchases<=0?'<b class="bad">Now</b>':(v.today>=decide?'<b class="warn">Now</b><small>day 7 was '+niceDay(decide)+'</small>':'<b>'+niceDay(decide)+'</b><small>in '+L.daysBetween(v.today,decide)+' day'+(L.daysBetween(v.today,decide)===1?"":"s")+'</small>'));
      const result=c.life.purchases+' sale'+(c.life.purchases===1?"":"s")+(c.life.cpa!=null?' · CPA '+usd(c.life.cpa):"")+(c.breakevenCpa!=null?' vs '+usd(c.breakevenCpa)+' breakeven':"")
        +(c.costMissing?' · '+miss:(c.life.profitWithVip!=null?' · '+usd(c.life.profitWithVip)+' with VIP'+(c.life.expectedVip>0?" (part guess)":""):""));
      return '<div class="pt-trow"><span class="pt-vname"><b>'+esc(PT.shortName(c.name))+'</b><small>'+esc(c.product||"no product matched")+'</small></span><span data-l="Days running">'+running+'</span><span data-l="Spent so far">'+usd(c.life.spend)+'</span><span data-l="Result" class="pt-wide"><span class="pt-badge '+c.tone+'">'+esc(c.label)+'</span><small>'+result+'</small></span><span data-l="Decide">'+due+'</span></div>';
    };
    const on=rows.filter(c=>c.on), off=rows.filter(c=>!c.on);
    const table=list=>'<div class="pt-ttable"><div class="pt-trow pt-thead"><span>Test</span><span>Days running</span><span>Spent so far</span><span>Result</span><span>Decide</span></div>'+list.map(line).join("")+'</div>';
    root.innerHTML='<article class="card"><div class="pt-cardhead"><h3>Running now</h3><small>'+on.length+' test'+(on.length===1?"":"s")+'</small></div>'+(on.length?table(on):'<p class="pt-note">Nothing is spending right now.</p>')+'</article>'
      +(off.length?'<article class="card"><div class="pt-cardhead"><h3>Finished</h3><small>'+off.length+'</small></div>'+table(off)+'</article>':"")
      +'<p class="pt-note">Each Facebook campaign is one test. Decide on day 7, or right away at $'+L.RULES.stopLossSpend+' spent with no sale. Spend and sales are whole-life numbers from Facebook. "With VIP" adds real VIP money, plus expected VIP where trials are still running (a guess).</p>';
  }

  /* ---------- What-if ---------- */
  function fillWhatIfProducts(v){
    const sel=$("wi-product"); if(!sel || sel.dataset.filled===String(PT.win.loadedAt)) return;
    const keep=sel.value;
    const cards=productCards(v).filter(c=>c.rows[0].total!=null||c.rows[0].cost!=null);
    sel.innerHTML='<option value="">Type my own numbers</option>'+cards.map(c=>'<option value="'+esc(c.title)+'">'+esc(c.title)+'</option>').join("");
    sel.value=keep; sel.dataset.filled=String(PT.win.loadedAt);
    sel.onchange=()=>{
      const c=cards.find(x=>x.title===sel.value); if(!c) return;
      const r=c.rows[0];
      $("wi-price").value=r.total!=null?r.total.toFixed(2):""; $("wi-cost").value=r.cost!=null?r.cost.toFixed(2):"";
      calcWhatIf();
    };
    if($("wi-vip").value==="" && v.vipAll.payRate!=null) $("wi-vip").value=(v.vipAll.payRate*100).toFixed(0);
  }
  function calcWhatIf(){
    const out=$("wi-out"); if(!out) return;
    const num=id=>$(id).value===""?null:Number($(id).value);
    const price=num("wi-price"), cost=num("wi-cost"), cpa=num("wi-cpa")||0, vip=(num("wi-vip")||0)/100;
    if(price==null){out.innerHTML='<p class="pt-note">Type a price to start.</p>';return}
    const w=L.whatIf({price, cost, cpa, vipRate:vip});
    const t=(a,b,c,tone)=>'<div class="pt-tile pt-static '+(tone||"")+'"><span>'+a+'</span><b>'+b+'</b><small>'+(c||"")+'</small></div>';
    if(w.costMissing){out.innerHTML='<div class="pt-tiles pt-small">'+t("Profit per order","Cost missing","Type a product cost. Nothing is guessed.","warn")+t("Fee (guess)",usd(w.fee),"8.7% + $0.30")+'</div>';return}
    out.innerHTML='<div class="pt-tiles pt-small">'
      +t("Profit after ads",usd(w.profitAfterAds),"Per order, before VIP",w.profitAfterAds>=0?"good":"bad")
      +t("With VIP (a guess)",usd(w.profitWithVip),usd(w.vip)+" VIP per order at "+(vip*100).toFixed(0)+"% paying",w.profitWithVip>=0?"good":"bad")
      +t("Profit before ads",usd(w.profit),"Order total − cost − fee")
      +t("Breakeven CPA",usd(w.breakevenCpa),w.vip>0?"With VIP guess: "+usd(w.breakevenCpa+w.vip):"")
      +t("Breakeven ROAS",x2(w.breakevenRoas),w.roasAtCpa!=null?"At this CPA you get "+x2(w.roasAtCpa):"")
      +t("Fee (guess)",usd(w.fee),"8.7% + $0.30")+'</div>';
  }
  function paintWhatIf(){
    if(!active("whatif")) return;
    const v=PT.compute(); if(v && !PT.partial) fillWhatIfProducts(v);
    if(!$("wi-out").innerHTML) calcWhatIf();
  }
  ["wi-price","wi-cost","wi-cpa","wi-vip"].forEach(id=>$(id)?.addEventListener("input",calcWhatIf));

  /* ---------- January goal ---------- */
  function paintGoal(){
    const root=$("pt-goal"); if(!root || !active("goal")) return;
    const v=PT.compute(); if(!v || PT.partial){root.innerHTML=wait("Loading goal…");return}
    const G=PT.GOAL, today=v.today, end=today>G.end?G.end:today;
    const started=today>=G.start, covered=PT.win.since<=G.start;
    const t=started&&covered?L.totals(PT.ledger,G.start,end):null;
    const so=t?t.profitBeforeMissing:0;
    const g=L.goalPace(so,G.target,today>G.end?G.end:today,G.start,G.end);
    const share=Math.max(0,Math.min(1,so/G.target));
    const tile=(a,b,c,tone)=>'<div class="pt-tile pt-static '+(tone||"")+'"><span>'+a+'</span><b>'+b+'</b><small>'+(c||"")+'</small></div>';
    let top;
    if(!started) top=tile("Real profit so far",usd(0),G.label+" starts "+niceDay(G.start))+tile("Goal",usd0(G.target),"")+tile("Needed each day",usd0(g.needPerDay),g.totalDays+" days in "+G.label);
    else if(!covered) top=tile("Real profit so far","—","Pick a longer date range so January is loaded");
    else top=tile("Real profit so far",t.costMissing?"Cost missing":usd(so),t.costMissing?"Most it could be: "+usd(so)+". "+t.costMissingOrders+" order(s) have no cost.":"After product cost, fees, ads and bills",t.costMissing?"warn":so>=0?"good":"bad")
      +tile("Left to reach "+usd0(G.target),usd0(Math.max(0,g.remaining)),g.daysLeft+" day"+(g.daysLeft===1?"":"s")+" left after today")
      +tile("Needed each day",usd0(g.needPerDay),"From today through "+niceDay(G.end),g.onPace?"good":"")
      +tile("Pace",g.onPace?"On pace":"Behind","Even pace is "+usd0(g.evenPace)+" a day",g.onPace?"good":"bad");
    let days="";
    if(started && covered){
      days='<article class="card"><div class="pt-cardhead"><h3>Each day</h3></div><div class="pt-gtable"><div class="pt-grow pt-ghead"><span>Day</span><span>Sales</span><span>Ad spend</span><span>Profit</span></div>'
        +L.eachDay(G.start,end).reverse().map(day=>{const d=L.totals(PT.ledger,day,day);return '<div class="pt-grow"><span>'+niceDay(day)+'</span><span data-l="Sales">'+usd(d.netSales)+'</span><span data-l="Ad spend">'+usd(d.adSpend)+'</span><span data-l="Profit">'+(d.costMissing?miss:'<b class="'+(d.profit>=0?"good":"bad")+'">'+usd(d.profit)+'</b>')+'</span></div>'}).join("")+'</div></article>';
    }
    root.innerHTML='<div class="pt-tiles pt-small">'+top+'</div><div class="pt-bar"><i style="width:'+(share*100).toFixed(1)+'%"></i></div><p class="pt-note">'+(started?(share*100).toFixed(1)+"% of "+usd0(G.target)+". ":"")+'Real profit only: sales minus refunds, product cost, fees (a guess until real fees are in), ad spend and bills. Expected VIP is not counted.</p>'+days;
  }

  /* ---------- Trust check ---------- */
  /* Off until the profit-trust function in proposed/ is deployed by the owner. */
  const LIVE_TRUST=false;
  async function liveTotals(start,end){
    if(!LIVE_TRUST || PT.live===false) return null;
    if(PT.live && PT.live.key===start+"|"+end && Date.now()-PT.live.at<5*60000) return PT.live.data;
    try{
      const token=state.session?.access_token; if(!token) return null;
      const r=await fetch(SUPABASE_URL+"/functions/v1/profit-trust",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+token,"apikey":SUPABASE_KEY},body:JSON.stringify({store_id:state.store.id,start,end})});
      if(!r.ok){PT.live=false; return null}
      const data=await r.json();
      PT.live={key:start+"|"+end, at:Date.now(), data};
      return data;
    }catch(e){PT.live=false; return null}
  }
  function trustRows(v, live){
    const u=PT.updated(), start=PT.win.since>shiftDate(v.today,-14)?PT.win.since:shiftDate(v.today,-14);
    return L.eachDay(start,v.today).reverse().map(day=>{
      const d=PT.ledger.days.get(day)||{day, sales:0, refunds:0, adSpend:0, shopifyOrders:0, itemless:0, costMissingOrders:0, refundDateUnknown:0};
      const src=live&&live.days&&live.days[day]?{shopifySales:live.days[day].shopify_sales, facebookSpend:live.days[day].facebook_spend}:null;
      const check=L.trustCheck(d, PT.ledger, {day, today:v.today, now:Date.now(), shopifyLastOk:u.shopifyOk, adsLastUpdate:u.adsUpdate, haveReign:PT.win.haveReign, allNumbers:PT.win.allNumbers, source:src});
      return {day, d, check, src};
    });
  }
  function drawTrust(v, live){
    const root=$("pt-trust"), u=PT.updated(), rows=trustRows(v, live);
    const stamp=(name,iso,extra)=>'<div class="pt-tile pt-static"><span>'+name+' last updated</span><b>'+esc(when(iso))+'</b><small>'+(extra||"")+'</small></div>';
    root.innerHTML='<div class="pt-tiles pt-small">'+stamp("Shopify",u.shopifyOk,u.lastOrder?"Newest order in the app: "+esc(when(u.lastOrder)):"")+stamp("Facebook",u.adsUpdate,"")+stamp("Reign",u.reign,"")+'</div>'
      +'<article class="card"><div class="pt-ctable"><div class="pt-crow pt-chead"><span></span><span>Day</span><span>Sales after refunds</span><span>Orders (Shopify count)</span><span>Ad spend</span><span>What is off</span></div>'
      +rows.map(r=>{
        const gap=r.check.exact?'<small>'+(Math.abs(r.check.shopifyDiff||0)<=0.5?"Matches Shopify":"Shopify gap "+usd(r.check.shopifyDiff))+" · "+(Math.abs(r.check.facebookDiff||0)<=0.5?"matches Facebook":"Facebook gap "+usd(r.check.facebookDiff))+'</small>':"";
        return '<div class="pt-crow"><span class="pt-mark '+(r.check.ok?"good":"bad")+'" title="'+(r.check.ok?"Looks right":"Something is off")+'"><i class="fa-solid '+(r.check.ok?"fa-circle-check":"fa-circle-xmark")+'"></i></span><span><b>'+niceDay(r.day)+'</b>'+(r.day===v.today?'<small>today, still moving</small>':"")+'</span><span data-l="Sales after refunds">'+usd(L.round2(r.d.sales-r.d.refunds))+'</span><span data-l="Orders">'+r.d.shopifyOrders+'</span><span data-l="Ad spend">'+usd(r.d.adSpend)+'</span><span class="pt-wide">'+(r.check.ok?'<span class="pt-soft">Nothing</span>':r.check.issues.map(esc).join("<br>"))+gap+'</span></div>';
      }).join("")+'</div>'
      +'<p class="pt-note">Green means: every order has its products and a cost, every order has a Reign payment, no order number is skipped, every refund has a day, and Shopify and Facebook both updated after the day ended. '
      +(live?"The gap is the app's number minus the live Shopify and Facebook number.":"The exact dollar gap to Shopify and Facebook needs one small server piece that is written but not turned on (see the pull request). Until then this page checks everything it can from the data already here.")
      +' Left out on purpose: '+PT.ledger.skippedTest+' test order'+(PT.ledger.skippedTest===1?"":"s")+" and "+PT.ledger.duplicates+" repeated row"+(PT.ledger.duplicates===1?"":"s")+'. Voided orders are never loaded.</p></article>';
  }
  function paintTrust(){
    const root=$("pt-trust"); if(!root || !active("trust")) return;
    const v=PT.compute(); if(!v || PT.partial){root.innerHTML=wait("Checking each day…");return}
    drawTrust(v, PT.live&&PT.live.data||null);
    if(LIVE_TRUST && PT.live===null){
      PT.live=undefined;
      liveTotals(shiftDate(v.today,-14),v.today).then(data=>{if(data && active("trust")) drawTrust(PT.compute(),data)});
    }
  }

  $("pt-product-search")?.addEventListener("input",paintProducts);
  window.PTPages={paint(){paintProducts(); paintVip(); paintTests(); paintWhatIf(); paintGoal(); paintTrust()}, productCards};
})();
