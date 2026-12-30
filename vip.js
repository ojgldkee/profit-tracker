/* Product trials, $39.99 VIP, pack costs, and paused-campaign ROAS. */
(function(root, factory){
  const api=factory();
  if(typeof module==="object" && module.exports) module.exports=api;
  root.PreselaVip=api;
})(typeof globalThis!=="undefined"?globalThis:this, function(){
  const VIP_CENTS=3999;
  const VIP_CASH=39.99;
  const EXCLUDED_ACCOUNTS=new Set(["act_2825997424449001"]);
  const RULES=[
    [/funny calendar|tired women/i, "F*ck It 2027 Calendar for Tired Women"],
    [/seed calendar|wildflower|plantable/i, "2027 Plantable Wildflower Desk Calendar"],
    [/holiday cup/i, "Holiday Collectible Cups"],
    [/tool mat/i, "Flexible Magnetic Tool Mat"],
    [/pickup/i, "4-in-1 Magnetic Pickup Tool with LED Light"],
    [/cat toy|hide and seek/i, "Hide and Seek Interactive Cat Toy"],
    [/drain/i, "3-in-1 Bathtub Drain Stopper & Hair Catcher"],
    [/period|comfort belt/i, "Rechargeable Period Comfort Belt"],
    [/squirrel/i, "Interactive Squirrel Dog Toy"],
    [/christian|color changing/i, "Christian Color Changing Mug"],
    [/neck/i, "Pendant Neck Relaxer"],
    [/motion/i, "Motion Pro 4.0 Under Cabinet Light"],
    [/scrub/i, "No-Kneel 3-in-1 Floor Scrubber"],
    [/finger/i, "Funny Middle Finger Projection Keychain"],
    [/wire strip/i, "8-in-1 Wire Stripper Pliers"],
    [/hidden camera|camera finder|camera detector/i, "Pocket Hidden Camera Detector"],
    [/toenail|nail clip/i, "Thick Toenail Clippers"],
    [/crewneck|arch logo/i, "Arch Logo Crewneck"],
    [/cobblehop|\bbunny\b/i, "Cobblehop Bunny"],
    [/reindeer|mitzy/i, "Mitzy Reindeer"],
    [/monster plush/i, "Monster Plushie"],
    [/banana/i, "Fabulous Banana"],
    [/smudge|monkey/i, "Smudge Monkey"],
    [/jesus|projector light/i, "Jesus Projector Light"],
    [/chonky|\brat\b/i, "The Chonky Rat"],
    [/power tower/i, "Squishy Power Tower – 6 Pack"]
  ];
  const NAME_ALIASES={
    "Squishy Power Tower – 6 Pack":["needoh power tower","power tower"]
  };

  function n(v){const x=Number(v);return Number.isFinite(x)?x:0}
  function round2(v){return Math.round(n(v)*100)/100}
  function matchCampaignProduct(name){
    const text=String(name||"");
    if(/account total/i.test(text)) return "";
    for(const rule of RULES) if(rule[0].test(text)) return rule[1];
    return "";
  }
  function stillInTrial(sub, now){
    const status=String(sub.status||"").toLowerCase();
    const next=sub.next_billing_at?new Date(sub.next_billing_at).getTime():0;
    return status==="active" && n(sub.billing_cycle)<1 && next>now;
  }
  function paidCustomerSet(tx){
    const set=new Set();
    for(const row of tx||[]){
      if(n(row.amount_cents)===VIP_CENTS && String(row.outcome)==="succeeded" && row.customer_id) set.add(String(row.customer_id));
    }
    return set;
  }
  function nameBlob(sub){
    const names=sub&&sub.product_names;
    if(Array.isArray(names)) return names.join(", ");
    return String(names||"");
  }
  function subsForProduct(subs, title){
    const names=[String(title||"")].concat(NAME_ALIASES[title]||[]).map(x=>x.toLowerCase()).filter(Boolean);
    if(!names.length) return [];
    return (subs||[]).filter(sub=>{
      const blob=nameBlob(sub).toLowerCase();
      return names.some(name=>blob.includes(name));
    });
  }
  function productVip(title, subs, tx, now){
    const rows=subsForProduct(subs, title);
    const paid=paidCustomerSet(tx);
    const finished=rows.filter(sub=>!stillInTrial(sub, now));
    const paidRows=rows.filter(sub=>paid.has(String(sub.customer_id||"")));
    return {trials:rows.length, finished:finished.length, paid:paidRows.length, vipCash:round2(paidRows.length*VIP_CASH)};
  }
  function buyerCount(items, title){
    const ids=new Set();
    for(const li of items||[]){
      if((li.product_title||"")!==title) continue;
      const id=li.customer_id || (li.orders&&li.orders.customer_id) || "";
      if(id) ids.add(String(id));
    }
    return ids.size;
  }
  function lineNet(li){
    if(li.revenue!=null) return n(li.revenue);
    return n(li.gross_sales)-n(li.discounts)-n(li.refunds);
  }
  function lineEconomics(items){
    const map=new Map();
    for(const li of items||[]){
      const title=li.product_title||"";
      const cur=map.get(title)||{revenue:0,cogs:0,fees:0};
      const revenue=lineNet(li);
      cur.revenue+=revenue;
      cur.cogs+=n(li.cogs);
      if(li.fee!=null) cur.fees+=n(li.fee);
      else if(n(li.order_net)>0) cur.fees+=n(li.payment_fees)*revenue/n(li.order_net);
      map.set(title, cur);
    }
    for(const cur of map.values()){
      cur.revenue=round2(cur.revenue);
      cur.cogs=round2(cur.cogs);
      cur.fees=round2(cur.fees);
    }
    return map;
  }
  function campaignRows(ads){
    const accountLast={};
    const groups=new Map();
    for(const row of ads||[]){
      const account=String(row.account_id||"");
      if(EXCLUDED_ACCOUNTS.has(account)) continue;
      const name=row.campaign_name||"";
      if(/account total/i.test(name)) continue;
      const day=String(row.day||"").slice(0,10);
      if(day && (!accountLast[account] || day>accountLast[account])) accountLast[account]=day;
      const key=(row.provider||"meta")+"|"+account+"|"+name;
      const cur=groups.get(key)||{provider:row.provider||"meta", account, name, spend:0, last:"", disabled:false};
      cur.spend+=n(row.spend);
      if(day && day>cur.last) cur.last=day;
      const status=row.status || (row.raw&&row.raw.status) || "";
      if(String(status).toLowerCase()==="disabled" || account.indexOf("shopify:")===0) cur.disabled=true;
      groups.set(key, cur);
    }
    return [...groups.values()].map(row=>{
      row.spend=round2(row.spend);
      row.accountLast=accountLast[row.account]||row.last;
      row.off=row.disabled || !!(row.last && row.accountLast && row.last<row.accountLast);
      row.product=matchCampaignProduct(row.name);
      return row;
    }).filter(row=>row.spend>0.004);
  }
  function offProfitable(ads, items, subs, tx, now){
    const campaigns=campaignRows(ads);
    const econ=lineEconomics(items);
    const byProduct=new Map();
    for(const row of campaigns){
      if(!row.product) continue;
      const list=byProduct.get(row.product)||[];
      list.push(row);
      byProduct.set(row.product, list);
    }
    const out=[];
    for(const [product, list] of byProduct){
      const totalSpend=list.reduce((sum,row)=>sum+row.spend,0);
      const money=econ.get(product)||{revenue:0,cogs:0,fees:0};
      const vip=productVip(product, subs, tx, now);
      for(const row of list){
        if(!row.off) continue;
        const share=totalSpend>0?row.spend/totalSpend:0;
        const sales=money.revenue*share;
        const cogs=money.cogs*share;
        const fees=money.fees*share;
        const vipCash=vip.vipCash*share;
        const profit=sales-cogs-fees+vipCash-row.spend;
        if(profit<=0.5) continue;
        out.push({
          name:row.name, product, provider:row.provider, spend:round2(row.spend), last:row.last,
          sales:round2(sales), cogs:round2(cogs), fees:round2(fees), vipCash:round2(vipCash),
          profit:round2(profit), roas:row.spend?(sales+vipCash)/row.spend:0,
          frontRoas:row.spend?sales/row.spend:0, paid:vip.paid, finished:vip.finished
        });
      }
    }
    out.sort((a,b)=>b.profit-a.profit);
    return out;
  }
  function productRoas(title, ads, items, subs, tx, now){
    const spend=campaignRows(ads).filter(row=>row.product===title).reduce((sum,row)=>sum+row.spend,0);
    const money=lineEconomics(items).get(title)||{revenue:0,cogs:0,fees:0};
    const vip=productVip(title, subs, tx, now);
    const roas=spend?(money.revenue+vip.vipCash)/spend:null;
    const profit=money.revenue-money.cogs-money.fees+vip.vipCash-spend;
    return {spend:round2(spend), revenue:money.revenue, cogs:money.cogs, fees:money.fees, vip, roas, profit:round2(profit)};
  }
  return {VIP_CENTS, VIP_CASH, matchCampaignProduct, stillInTrial, paidCustomerSet, subsForProduct, productVip, buyerCount, lineEconomics, campaignRows, offProfitable, productRoas};
});
