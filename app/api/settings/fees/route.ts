import {NextRequest,NextResponse} from "next/server";
import {adminDb} from "@/lib/server-db";

export async function POST(req:NextRequest){
  const db=adminDb(); if(!db)return NextResponse.json({error:"Database is not configured."},{status:503});
  const store=(await db.from("stores").select("id").order("created_at").limit(1).maybeSingle()).data;
  if(!store)return NextResponse.json({error:"No store."},{status:400});
  const body=await req.json();
  const percent=Number(body.percent||0);
  const flat=Number(body.flat||0);
  const useCustom=!!body.useCustom;
  const r=await db.from("stores").update({
    custom_processor_percent:percent,
    custom_processor_flat:flat,
    use_custom_processor_fees:useCustom,
    updated_at:new Date().toISOString()
  }).eq("id",store.id);
  if(r.error)return NextResponse.json({error:r.error.message},{status:400});
  return NextResponse.json({ok:true,message:"Processor fees updated. Re-sync Shopify to apply to orders."});
}
