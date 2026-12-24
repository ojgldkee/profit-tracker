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
      const direct = await sb.from("expenses").update(patch).eq("store_id", state.store.id).eq("id", current.id);
      if(direct.error) await invoke("updateExpense", {id:current.id, ...patch});
      toast("Bill updated");
    }else if(sameSchedule){
      const patch = {label, amount, category};
      const direct = await sb.from("expenses").update(patch).eq("store_id", state.store.id).like("notes", "series:"+current.id+"|%");
      if(direct.error) await invoke("updateExpense", {series_id:current.id, ...patch});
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
  async function wipe(kind, id){
    if(kind==="series"){
      const direct = await sb.from("expenses").delete().eq("store_id", state.store.id).like("notes", "series:"+id+"|%");
      if(direct.error) await invoke("deleteExpense", {series_id:id});
      return;
    }
    const direct = await sb.from("expenses").delete().eq("store_id", state.store.id).eq("id", id);
    if(direct.error) await invoke("deleteExpense", {id});
  }

  renderExpenses = function(c){
    const box = $("expense-summary");
    const {series, once} = groups();
    const start = isoStart(state.range);
    const end = storeToday();
    let inRange = 0;
    for(const s of series) for(const d of s.days) if(d>=start && d<=end) inRange += Number(s.amount)||0;
    for(const x of once) if(x.day>=start && x.day<=end) inRange += Number(x.amount)||0;
    const burn = series.reduce((n,s)=>n+monthlyOf(s.amount, s.cadence, s.every), 0);
    const startup=once.filter(x=>x.category==="startup"&&x.day>=start&&x.day<=end).reduce((total,x)=>total+Number(x.amount||0),0);
    const actualAlerts=once.filter(x=>x.category==="dispute_alert"&&x.day>=start&&x.day<=end);
    const alertAmount=actualAlerts.reduce((total,x)=>total+Number(x.amount||0),0);
    if(box){
      box.innerHTML =
        '<article><span>Recurring monthly overhead</span><b>'+money(burn,c)+'</b><small>'+money(burn*12,c)+' a year</small></article>'
        +'<article><span>Bills in this range</span><b>'+money(inRange,c)+'</b><small>Repeating fees plus one-time bills</small></article>'
        +'<article><span>Startup costs in range</span><b>'+money(startup,c)+'</b><small>One-time payments</small></article>'
        +'<article><span>Confirmed alerts in range</span><b>'+money(alertAmount,c)+'</b><small>'+actualAlerts.length+' recorded alert fees</small></article>';
    }
    const today = storeToday();
    const cards = series.map(s=>{
      const days = s.days.slice().sort();
      const next = days.find(d=>d>=today) || days[days.length-1] || "";
      const hits = days.filter(d=>d>=start && d<=end).length;
      return feeBlock('<div class="list-row fee-row"><div><b>'+esc(s.label)+'</b><small>'+esc(cadenceText(s.cadence, s.every))+' · '+esc(niceCat(s.category))+' · next '+esc(next)+' · '+hits+' in this range</small></div><div class="fee-side"><b>'+money(s.amount,c)+'</b><button type="button" class="fee-edit" data-kind="series" data-id="'+esc(s.id)+'">Edit</button><button type="button" class="fee-remove" data-kind="series" data-id="'+esc(s.id)+'">Remove</button></div></div>', {kind:"series", id:s.id, label:s.label, amount:s.amount, category:s.category, cadence:s.cadence, every:s.every, day:days[0]||""});
    }).join("");
    const singles = once.map(x=>feeBlock('<div class="list-row fee-row"><div><b>'+esc(x.label)+'</b><small>'+esc(x.day)+' · One time · '+esc(niceCat(x.category))+'</small></div><div class="fee-side"><b>'+money(x.amount,c)+'</b><button type="button" class="fee-edit" data-kind="once" data-id="'+esc(x.id)+'">Edit</button><button type="button" class="fee-remove" data-kind="once" data-id="'+esc(x.id)+'">Remove</button></div></div>', {kind:"once", id:x.id, label:x.label, amount:x.amount, category:x.category, cadence:"once", day:x.day})).join("");
    const list = $("expense-list");
    if(list) list.innerHTML = (cards||singles) ? cards+singles : '<div class="empty">No fees yet. Add Shopify, an app, or any other bill above.</div>';
  };

  const list = $("expense-list");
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
    if(!confirm("Remove "+name+"? This takes it off the books.")) return;
    try{
      await wipe(kind, id);
      if(openEdit && openEdit.id===id) openEdit = null;
      toast("Bill removed");
      await loadData();
      render();
    }catch(err){ toast(err.message||"Could not remove that bill","bad"); }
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
