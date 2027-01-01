// In-memory stand-in for the database client. Counts calls.
export const db:any=(globalThis as any).__db; 
const KEYS:any={products:["store_id","shopify_product_id"],variants:["store_id","shopify_variant_id"],orders:["store_id","shopify_order_id"],order_items:["order_id","shopify_line_item_id"]};
let n=0;
const get=(r:any,c:string)=>c.includes("->>")?r[c.split("->>")[0]]?.[c.split("->>")[1]]:r[c];
class Q{ t:string;op="select";rows:any[]=[];f:any[]=[];o:any;lim=1e9;ord:any;one=0;head=false;sel="*";back=false;
 constructor(t:string){this.t=t}
 select(s="*",o:any={}){this.sel=s;this.head=!!o.head;this.back=true;return this}
 insert(r:any){this.op="insert";this.rows=[r].flat();return this} update(r:any){this.op="update";this.rows=[r];return this}
 upsert(r:any,o:any){this.op="upsert";this.rows=[r].flat();this.o=o;return this} delete(){this.op="delete";return this}
 eq(c:string,v:any){this.f.push((r:any)=>get(r,c)===v);return this}
 in(c:string,v:any[]){this.f.push((r:any)=>v.includes(get(r,c)));return this}
 gte(c:string,v:any){this.f.push((r:any)=>Date.parse(get(r,c))>=Date.parse(v));return this} lte(c:string,v:any){this.f.push((r:any)=>Date.parse(get(r,c))<=Date.parse(v));return this}
 is(c:string,_:any){this.f.push((r:any)=>c==="order_items"?!db.order_items.some((i:any)=>i.order_id===r.id):get(r,c)==null);return this}
 not(c:string){this.f.push((r:any)=>get(r,c)!=null);return this}
 order(c:string,o:any={}){this.ord=[c,o.ascending!==false];return this} limit(x:number){this.lim=x;return this} single(){this.one=1;return this} maybeSingle(){this.one=1;return this}
 then(ok:any,no:any){return Promise.resolve().then(()=>this.run()).then(ok,no)}
 run(){ db.calls.push(this.op+" "+this.t); const T=db[this.t]??=[]; const hit=(r:any)=>this.f.every(f=>f(r)); let out:any[]=[];
  if(db.failOn&&db.failOn===this.op+" "+this.t){db.failOn=null;return {data:null,error:{message:"cut off"}}}
  if(this.op==="insert"){out=this.rows.map(r=>({id:"i"+(++n),started_at:new Date().toISOString(),status:"running",...r}));T.push(...out)}
  else if(this.op==="upsert"){const k=KEYS[this.t];if(k.join()!==this.o.onConflict)throw new Error("bad conflict "+this.t);const seen=new Set();
   for(const r of this.rows){const id=k.map((c:string)=>r[c]).join("|");if(seen.has(id))return{data:null,error:{message:"ON CONFLICT DO UPDATE cannot affect row a second time"}};seen.add(id);let e=T.find((x:any)=>k.every((c:string)=>x[c]===r[c]));if(e)Object.assign(e,r);else{e={id:"u"+(++n),...r};T.push(e)}out.push(e)}}
  else if(this.op==="update"){for(const r of T.filter(hit)){Object.assign(r,structuredClone(this.rows[0]));out.push(r)}}
  else if(this.op==="delete"){db[this.t]=T.filter((r:any)=>!hit(r))}
  else{out=T.filter(hit);if(this.ord)out=[...out].sort((a,b)=>(a[this.ord[0]]>b[this.ord[0]]?1:-1)*(this.ord[1]?1:-1));const count=out.length;if(this.head)return{count,error:null};
   out=out.slice(0,this.lim).map(r=>({...r,...(this.sel.includes("seen:")?{seen:r.raw?.updatedAt}:{}),...(this.sel.includes("order_items(")?{order_items:db.order_items.filter((i:any)=>i.order_id===r.id)}:{}),...(this.sel.includes("order_attributions(")?{order_attributions:db.order_attributions.filter((i:any)=>i.order_id===r.id)}:{})}))}
  return{data:this.one?(out[0]??null):out,error:null}}
}
export const createClient=()=>({from:(t:string)=>new Q(t)});
