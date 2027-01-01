/* Recurring fees. Runs after app.js and replaces the one-time expense behavior. */
(function(){
  const originalLoad = loadData;
  loadData = async function(){
    await originalLoad();
    if(!state.store?.id) return;
    const res = await readAllRows(sb.from("expenses").select("*").eq("store_id", state.store.id).order("day",{ascending:false}).order("id"));
    requireRead(res,"expenses");
    if(res.data) state.expenses = res.data;
  };

  function addMonthsISO(day, count){
    const [y,m,d] = day.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + count, 1));
    const dim = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    const dd = Math.min(d, dim);
    return dt.getUTCFullYear()+"-"+String(dt.getUTCMonth()+1).padStart(2,"0")+"-"+String(dd).padStart(2,"0");
  }
  function repeatDates(start, cadence, everyDays){
    const out = [];
    let cursor = start;
    const limit = cadence==="yearly"?6:cadence==="quarterly"?8:cadence==="monthly"?14:cadence==="biweekly"?20:26;
    for(let i=0;i<limit;i++){
      out.push(cursor);
      if(cadence==="weekly") cursor = shiftDate(cursor, 7);
      else if(cadence==="biweekly") cursor = shiftDate(cursor, 14);
      else if(cadence==="monthly") cursor = addMonthsISO(cursor, 1);
      else if(cadence==="quarterly") cursor = addMonthsISO(cursor, 3);
      else if(cadence==="yearly") cursor = addMonthsISO(cursor, 12);
      else cursor = shiftDate(cursor, Math.max(1, Number(everyDays)||30));
    }
    return out;
  }
  function cadenceText(cadence, every){
    if(cadence==="weekly") return "Every week";
    if(cadence==="biweekly") return "Every 2 weeks";
    if(cadence==="monthly") return "Every month";
    if(cadence==="quarterly") return "Every quarter";
    if(cadence==="yearly") return "Every year";
    if(cadence==="custom") return "Every "+(Number(every)||30)+" days";
    return "One time";
  }
  function monthlyOf(amount, cadence, every){
    const a = Number(amount)||0;
    if(cadence==="weekly") return a*52/12;
    if(cadence==="biweekly") return a*26/12;
    if(cadence==="monthly") return a;
    if(cadence==="quarterly") return a/3;
    if(cadence==="yearly") return a/12;
    if(cadence==="custom") return a*(365/Math.max(1, Number(every)||30))/12;
    return 0;
  }
  function groups(){
    const series = new Map();
    const once = [];
    for(const x of state.expenses||[]){
      const notes = String(x.notes||"");
      const m = notes.match(/^series:([^|]+)\|([^|]+)\|([^|]*)/);
      if(!m){ once.push(x); continue; }
      if(!series.has(m[1])) series.set(m[1], {id:m[1], label:x.label, category:x.category, cadence:m[2], every:m[3], amount:Number(x.amount), days:[]});
      const row = series.get(m[1]);
      row.days.push(x.day);
      row.amount = Number(x.amount);
    }
    return {series:[...series.values()], once};
  }

  function niceCat(value){
    const key = String(value||"other").toLowerCase();
    const names = {software:"Software",shopify:"Shopify",shopify_app:"Shopify app",ai:"AI",app:"App",email:"Email",ads:"Ad tools",processing:"Processing",fulfillment:"Fulfillment",shipping:"Shipping",hosting:"Hosting",design:"Design",contractor:"Contractor",creative:"Creative",banking:"Banking",startup:"Startup costs",dispute_alert:"Confirmed dispute alert",other:"Other"};
    return names[key] || key.charAt(0).toUpperCase()+key.slice(1);
  }
  let openEdit = null;
  const categories = [["software","Software"],["shopify","Shopify"],["shopify_app","Shopify app"],["ai","AI"],["app","App"],["email","Email"],["ads","Ad tools"],["processing","Processing"],["fulfillment","Fulfillment"],["shipping","Shipping"],["hosting","Hosting"],["design","Design"],["contractor","Contractor"],["creative","Creative"],["banking","Banking"],["startup","Startup costs"],["dispute_alert","Confirmed dispute alert"],["other","Other"]];
  const cadences = [["monthly","Monthly"],["weekly","Weekly"],["biweekly","Every 2 weeks"],["quarterly","Quarterly"],["yearly","Yearly"],["custom","Custom"],["once","One time"]];
  function options(list, selected){
    return list.map(([value,label])=>'<option value="'+value+'"'+(value===selected?" selected":"")+'>'+label+'</option>').join("");
  }
  function editorHtml(item){
    return '<form class="fee-editor">'
      +'<label>Name<input name="label" value="'+esc(item.label||"")+'" required></label>'
      +'<label>Amount<input name="amount" type="number" min="0" step="0.01" value="'+esc(item.amount??"")+'" required></label>'
      +'<label>How often<select name="cadence">'+options(cadences, item.cadence||"monthly")+'</select></label>'
      +'<label>First bill date<input name="day" type="date" value="'+esc(item.day||"")+'"></label>'
      +'<label class="fee-editor-wide">Category<select name="category">'+options(categories, item.category||"software")+'</select></label>'
      +'<div class="fee-editor-actions"><button type="submit" class="primary">Save changes</button><button type="button" class="secondary fee-cancel">Cancel</button></div>'
      +'</form>';
  }
  function feeBlock(row, item){
    const open = openEdit && openEdit.kind===item.kind && openEdit.id===item.id;
    return '<div class="fee-block'+(open?" open":"")+'">'+row+(open?editorHtml(item):"")+'</div>';
  }
  function resetCreateForm(){
    const form = $("expense-form");
    const submit = $("expense-submit");
    const cancel = $("expense-cancel-edit");
    if(submit) submit.textContent = "Save fee";
    cancel?.classList.add("hidden");
    if(!form) return;
    form.reset();
    form.elements.category.dispatchEvent(new Event("change"));
    if($("expense-cadence")) $("expense-cadence").value="monthly";
    $("every-days-label")?.classList.add("hidden");
  }
  async function saveFee(current, fields){
    const {label, amount, day, how, category, everyDays} = fields;
    if(["startup","dispute_alert"].includes(category)&&how!=="once") throw new Error("Startup costs and confirmed dispute alerts must be one-time expenses.");
    if(category==="dispute_alert" && (!(amount>0)||label.trim().replace(/^Disputely\s*[-–:]?\s*/i,"").length===0)) throw new Error("Enter the confirmed alert reference and billed amount.");
    if(!current && category==="dispute_alert" && (state.expenses||[]).some(x=>x.category===category&&x.label===label&&x.day===day&&Number(x.amount)===amount)) throw new Error("An identical confirmed alert is already recorded.");
    const sameSchedule = current && current.kind==="series" && how===current.cadence && day===(current.day||day) && String(Number(current.every)||0)===String(Number(everyDays)||0);
    if(current && current.kind==="once" && how==="once"){
      const patch = {label, amount, category, day};
      await invoke("updateExpense", {id:current.id, ...patch});
      toast("Bill updated");
    }else if(sameSchedule){
      const patch = {label, amount, category};
      await invoke("updateExpense", {series_id:current.id, from:storeToday(), ...patch});
      toast("Subscription updated");
    }else{
      if(current) await wipe(current.kind, current.id);
      if(how==="once"){
        await invoke("addExpense", {label, amount, day, category, notes:null});
        toast(current ? "Bill updated" : "Expense added");
      }else{
        const id = "s"+Date.now().toString(36);
        const dates = repeatDates(day, how, everyDays);
        const notes = "series:"+id+"|"+how+"|"+(Number(everyDays)||0);
        toast("Saving "+dates.length+" bills…");
        for(const d of dates){
          await invoke("addExpense", {label, amount, day:d, category, notes});
        }
        toast(label+" saved · "+cadenceText(how, everyDays));
      }
    }
  }
  /* The server does the removing and says so if nothing matched. after: keep bills up to that day, they were really paid. */
  async function wipe(kind, id, after){
    await invoke("deleteExpense", kind==="series" ? {series_id:id, ...(after?{after}:{})} : {id});
  }
  let armed = null, armedTimer = 0;
  function paintBills(){renderExpenses(state.store?.currency||"USD")}

  renderExpenses = function(c){
    const box = $("expense-summary");
    const {series:every, once} = groups(), now = storeToday();
    /* A subscription with no bill left to come is stopped. Its old bills still count. */
    const series = every.filter(s=>s.days.some(d=>d>=now)), stopped = every.filter(s=>!s.days.some(d=>d>=now));
    const start = isoStart(state.range);
    const end = rangeEnd();
    const allInRange = (state.expenses||[]).filter(x=>x.day>=start&&x.day<=end).reduce((n,x)=>n+(Number(x.amount)||0),0);
    const burn = series.reduce((n,s)=>n+monthlyOf(s.amount, s.cadence, s.every), 0);
    const {big, small, bigTotal, smallTotal} = PTLedger.splitBills(once);
    const alerts = small.filter(x=>x.category==="dispute_alert");
    const alertTotal = alerts.reduce((n,x)=>n+Number(x.amount||0),0);
    if(box){
      const tile=(name,value,note)=>'<article><span>'+name+'</span><b>'+money(value,c)+'</b><small>'+note+'</small></article>';
      box.innerHTML = tile("Subscriptions a month",burn,series.length+" active · "+money(burn*12,c)+" a year")
        +tile("Big one-time costs",bigTotal,big.length+" so far, all time")
        +tile("Small charges",smallTotal,small.length+" so far, all time")
        +tile("All bills in these dates",allInRange,"Everything counted in profit");
    }
    const today = storeToday();
    const row = (item, sub)=>feeBlock('<div class="list-row fee-row"><div><b>'+esc(item.label)+'</b><small>'+esc(sub)+'</small></div><div class="fee-side"><b>'+money(item.amount,c)+'</b><button type="button" class="fee-edit" data-kind="'+item.kind+'" data-id="'+esc(item.id)+'">Edit</button><button type="button" class="fee-remove'+(armed===item.kind+item.id?" sure":"")+'" data-kind="'+item.kind+'" data-id="'+esc(item.id)+'">'+(armed===item.kind+item.id?"Tap again to remove":"Remove")+'</button></div></div>', item);
    const subRow = s=>{
      const days = s.days.slice().sort();
      const next = days.find(d=>d>=today);
      return row({kind:"series", id:s.id, label:s.label, amount:s.amount, category:s.category, cadence:s.cadence, every:s.every, day:days[0]||""},
        cadenceText(s.cadence, s.every)+" · "+niceCat(s.category)+" · "+(next?"next "+next:"last bill "+(days[days.length-1]||"")+", no next bill saved"));
    };
    const subs = series.slice().sort((a,b)=>monthlyOf(b.amount,b.cadence,b.every)-monthlyOf(a.amount,a.cadence,a.every)).map(subRow).join("");
    const single = x=>row({kind:"once", id:x.id, label:x.label, amount:x.amount, category:x.category, cadence:"once", day:x.day}, x.day+" · "+niceCat(x.category));
    const list = $("expense-list");
    if(!list) return;
    const editingSmall = openEdit && openEdit.kind==="once" && small.some(x=>String(x.id)===String(openEdit.id));
    const open = editingSmall || !!$("small-bills")?.open;
    const head = (title,note)=>'<div class="bill-head"><h2>'+title+'</h2><small>'+note+'</small></div>';
    list.innerHTML = '<article class="card">'+head("Subscriptions",money(burn,c)+" a month")+(subs||'<div class="empty">No subscriptions yet. Add one below.</div>')+'</article>'
      +(stopped.length?'<details class="card small-bills" id="stopped-bills"'+($("stopped-bills")?.open?" open":"")+'><summary><span><b>Stopped</b><small>'+stopped.length+' with no next bill. What you already paid still counts.</small></span></summary><div class="small-body">'+stopped.map(subRow).join("")+'</div></details>':"")
      +'<article class="card">'+head("Big one-time costs","$"+PTLedger.BIG_BILL+" or more · "+money(bigTotal,c))+(big.map(single).join("")||'<div class="empty">None yet. Add one below and pick "One time".</div>')+'</article>'
      +'<details class="card small-bills" id="small-bills"'+(open?" open":"")+'><summary><span><b>Small charges</b><small>'+small.length+' one-time charge'+(small.length===1?"":"s")+' under $'+PTLedger.BIG_BILL+' · '+money(smallTotal,c)+(alerts.length?' · includes '+alerts.length+' dispute alert'+(alerts.length===1?"":"s")+' ('+money(alertTotal,c)+')':"")+'</small></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></summary>'
      +'<div class="small-body"><button type="button" class="secondary" id="small-csv"'+(small.length?"":" disabled")+'><i class="fa-solid fa-download"></i> Download as a spreadsheet</button>'+(small.map(single).join("")||'<div class="empty">No small charges.</div>')+'</div></details>'
      +'<p class="muted">Every bill here is counted in profit on its own day, small ones too.</p>';
  };

  const list = $("expense-list");
  list?.addEventListener("click", (e)=>{
    if(!e.target.closest("#small-csv")) return;
    const csv = PTLedger.billsCsv(PTLedger.splitBills(groups().once).small, niceCat);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
    link.download = "small-charges-"+storeToday()+".csv";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href), 1000);
  });
  list?.addEventListener("click", async (e)=>{
    const editBtn = e.target.closest(".fee-edit");
    const removeBtn = e.target.closest(".fee-remove");
    const btn = editBtn || removeBtn;
    if(!btn) return;
    const kind = btn.dataset.kind;
    const id = btn.dataset.id;
    if(editBtn){
      openEdit = {kind, id};
      renderExpenses(state.store?.currency||"USD");
      return;
    }
    const name = kind==="series" ? (groups().series.find(x=>x.id===id)?.label||"this bill") : ((state.expenses||[]).find(x=>String(x.id)===String(id))?.label||"this bill");
    /* Two taps instead of a browser pop-up. Chrome can silently block pop-ups, and then the button looks dead. */
    clearTimeout(armedTimer);
    if(armed!==kind+id){
      armed = kind+id;
      armedTimer = setTimeout(()=>{armed=null; paintBills()}, 6000);
      paintBills();
      return;
    }
    armed = null;
    removeBtn.disabled = true; removeBtn.textContent = "Removing…";
    try{
      const today = storeToday(), days = kind==="series" ? (groups().series.find(x=>x.id===id)?.days||[]) : [];
      const keepPast = days.some(d=>d<=today) && days.some(d=>d>today);
      await wipe(kind, id, keepPast?today:"");
      if(openEdit && openEdit.id===id) openEdit = null;
      await loadData();
      render();
      toast(keepPast ? name+" stopped. Bills you already paid still count." : name+" removed");
    }catch(err){ paintBills(); toast("Not removed: "+(err.message||"try again"),"bad"); }
  });
  list?.addEventListener("click", (e)=>{
    if(!e.target.closest(".fee-cancel")) return;
    openEdit = null;
    renderExpenses(state.store?.currency||"USD");
  });
  list?.addEventListener("submit", async (e)=>{
    const editor = e.target.closest?.(".fee-editor");
    if(!editor) return;
    e.preventDefault();
    const f = Object.fromEntries(new FormData(editor));
    const amount = Number(f.amount);
    const label = String(f.label||"").trim();
    if(!label || !(amount>=0)) return toast("Name and amount are required","bad");
    const item = openEdit;
    if(!item) return;
    const current = item.kind==="series"
      ? {...groups().series.find(x=>x.id===item.id), kind:"series", day:(groups().series.find(x=>x.id===item.id)?.days||[]).slice().sort()[0]||""}
      : {...(state.expenses||[]).find(x=>String(x.id)===String(item.id)), kind:"once", cadence:"once"};
    if(!current || !current.id) return;
    try{
      await saveFee(current, {label, amount, day:f.day||storeToday(), how:f.cadence||"monthly", category:f.category||"software", everyDays:current.every||0});
      openEdit = null;
      await loadData();
      render();
    }catch(err){ toast(err.message||"Could not save that bill","bad"); }
  });

  const cadence = $("expense-cadence");
  cadence?.addEventListener("change", ()=>{
    $("every-days-label")?.classList.toggle("hidden", cadence.value!=="custom");
  });
  document.querySelectorAll("#expense-presets button").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      const form = $("expense-form");
      if(!form) return;
      form.label.value = btn.dataset.preset || "";
      if(form.category) form.category.value = btn.dataset.cat || "software";
      if(form.cadence){
        form.cadence.value = btn.dataset.cadence || "monthly";
        $("every-days-label")?.classList.toggle("hidden", form.cadence.value!=="custom");
      }
      form.amount.focus();
    });
  });
  const form = $("expense-form");
  if(form) form.elements.category.addEventListener("change",()=>{
    if(["startup","dispute_alert"].includes(form.elements.category.value)){form.elements.cadence.value="once";$("every-days-label")?.classList.add("hidden");}
    if(form.elements.category.value==="dispute_alert"){form.elements.label.placeholder="Disputely - alert ID";form.elements.day.required=true;}
    else{form.elements.label.placeholder="Shopify plan";form.elements.day.required=false;}
  });
  $("expense-cancel-edit")?.addEventListener("click", ()=>resetCreateForm());
  if(form){
    form.onsubmit = async (e)=>{
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const amount = Number(f.amount);
      const label = String(f.label||"").trim();
      if(!label || !(amount>=0)) return toast("Name and amount are required","bad");
      try{
        await saveFee(null, {label, amount, day:f.day||storeToday(), how:f.cadence||"monthly", category:f.category||"software", everyDays:f.everyDays});
        resetCreateForm();
        await loadData();
        render();
      }catch(err){
        toast(err.message,"bad");
      }
    };
  }
  if(state.store?.id){
    loadData().then(()=>render()).catch(()=>{});
  }
})();
