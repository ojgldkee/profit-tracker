/* Recurring fees. Runs after app.js and replaces the one-time expense behavior. */
(function(){
  const originalLoad = loadData;
  loadData = async function(){
    await originalLoad();
    if(!state.store?.id) return;
    const res = await sb.from("expenses").select("*").eq("store_id", state.store.id).order("day",{ascending:false}).limit(1000);
    if(!res.error && res.data) state.expenses = res.data;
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

  renderExpenses = function(c){
    const box = $("expense-summary");
    const {series, once} = groups();
    const start = isoStart(state.range);
    const end = storeToday();
    let inRange = 0;
    for(const s of series) for(const d of s.days) if(d>=start && d<=end) inRange += Number(s.amount)||0;
    for(const x of once) if(x.day>=start && x.day<=end) inRange += Number(x.amount)||0;
    const burn = series.reduce((n,s)=>n+monthlyOf(s.amount, s.cadence, s.every), 0);
    if(box){
      box.innerHTML =
        '<article><span>Monthly software burn</span><b>'+money(burn,c)+'</b><small>'+money(burn*12,c)+' a year</small></article>'
        +'<article><span>Bills in this range</span><b>'+money(inRange,c)+'</b><small>Repeating fees plus one-time bills</small></article>'
        +'<article><span>Plans on the books</span><b>'+series.length+'</b><small>'+once.length+' one-time '+(once.length===1?'bill':'bills')+'</small></article>';
    }
    const today = storeToday();
    const cards = series.map(s=>{
      const days = s.days.slice().sort();
      const next = days.find(d=>d>=today) || days[days.length-1] || "";
      const hits = days.filter(d=>d>=start && d<=end).length;
      return '<div class="list-row"><div><b>'+esc(s.label)+'</b><small>'+esc(cadenceText(s.cadence, s.every))+' · '+esc(s.category||"software")+' · next '+esc(next)+' · '+hits+' in this range</small></div><b>'+money(s.amount,c)+'</b></div>';
    }).join("");
    const singles = once.map(x=>'<div class="list-row"><div><b>'+esc(x.label)+'</b><small>'+esc(x.day)+' · one time · '+esc(x.category)+'</small></div><b>'+money(x.amount,c)+'</b></div>').join("");
    const list = $("expense-list");
    if(list) list.innerHTML = (cards||singles) ? cards+singles : '<div class="empty">No fees yet. Add Shopify, an app, or any other bill above.</div>';
  };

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
  if(form){
    form.onsubmit = async (e)=>{
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const amount = Number(f.amount);
      if(!String(f.label||"").trim() || !(amount>=0)) return toast("Name and amount are required","bad");
      const day = f.day || storeToday();
      const how = f.cadence || "monthly";
      try{
        if(how==="once"){
          await invoke("addExpense", {label:String(f.label).trim(), amount, day, category:f.category||"other", notes:null});
          toast("Expense added");
        }else{
          const id = "s"+Date.now().toString(36);
          const dates = repeatDates(day, how, f.everyDays);
          const notes = "series:"+id+"|"+how+"|"+(Number(f.everyDays)||0);
          toast("Saving "+dates.length+" bills…");
          for(const d of dates){
            await invoke("addExpense", {label:String(f.label).trim(), amount, day:d, category:f.category||"software", notes});
          }
          toast(String(f.label).trim()+" saved · "+cadenceText(how, f.everyDays));
        }
        form.reset();
        if(cadence) cadence.value = "monthly";
        $("every-days-label")?.classList.add("hidden");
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
