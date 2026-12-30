import {NextResponse} from "next/server";
import {db,verifyOrder} from "@/lib/server";
export const runtime="nodejs";
export async function POST(req:Request){
 try{
  const event=await req.json();
  if(event.event==="charge.success"&&typeof event.data?.reference==="string"){
   const id=event.data.reference;
   const exists=await db().query("SELECT id FROM boutique.orders WHERE id=$1 AND payment='pending'",[id]);
   if(exists.rowCount)await verifyOrder(id);
  }
  return NextResponse.json({received:true});
 }catch{return NextResponse.json({received:false},{status:503});}
}
