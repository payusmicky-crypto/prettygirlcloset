import {NextResponse} from "next/server";
import {randomUUID} from "node:crypto";
import {admin,catalog,db,identity,notify,paystack,transaction,verifyOrder} from "@/lib/server";
import {ghPhone,regions,categories,type Product,type Settings} from "@/lib/catalog.mjs";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const emailOk=(s:unknown)=>typeof s==="string"&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)&&s.length<255;
const reply=(data:unknown)=>NextResponse.json(data);
export async function GET(){try{return reply(await catalog())}catch{return NextResponse.json({error:"Store unavailable."},{status:503})}}
export async function POST(req:Request){
 try{
  const b=await req.json();
  switch(b.action){
   case "subscribe":
    if(!emailOk(b.email))throw Error("Enter a valid email address.");
    await db().query("INSERT INTO boutique.subscribers(email) VALUES ($1) ON CONFLICT DO NOTHING",[b.email.toLowerCase()]);return reply({ok:true});
   case "review":{
    const u=await identity(req),rating=Number(b.rating),comment=String(b.comment??"").trim();
    if(!u||!Number.isInteger(rating)||rating<1||rating>5||comment.length<10||comment.length>1000)throw Error("Sign in and enter a rating and review of 10–1000 characters.");
    const exists=(await db().query("SELECT id FROM boutique.products WHERE id=$1",[String(b.id)])).rowCount;
    if(!exists)throw Error("Product not found.");
    await db().query("INSERT INTO boutique.reviews(id,product_id,user_id,name,rating,comment) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(product_id,user_id) DO UPDATE SET rating=excluded.rating,comment=excluded.comment,approved=false",[randomUUID(),String(b.id),u.id,String(u.user_metadata?.name||"Customer").slice(0,80),rating,comment]);return reply({ok:true});
   }
   case "quote":{
    const d=(await db().query("SELECT percent FROM boutique.discounts WHERE code=$1",[String(b.code).trim().toUpperCase()])).rows[0];
    if(!d)throw Error("Discount code not found.");return reply({percent:d.percent});
   }
   case "profile":{
    const u=await identity(req);if(!u)throw Error("Sign in first.");
    await db().query("INSERT INTO boutique.profiles(id,data) VALUES ($1,$2) ON CONFLICT(id) DO NOTHING",[u.id,{email:u.email,name:"",address:"",wishlist:[]}]);
    if(b.data){await db().query("INSERT INTO boutique.profiles(id,data) VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",[u.id,{email:u.email,name:String(b.data.name??"").slice(0,120),address:String(b.data.address??"").slice(0,400),wishlist:Array.isArray(b.data.wishlist)?b.data.wishlist.slice(0,200):[]}]);}
    const p=(await db().query("SELECT data FROM boutique.profiles WHERE id=$1",[u.id])).rows[0]?.data??{};
    const orders=(await db().query("SELECT id,payment,status,created,data FROM boutique.orders WHERE user_id=$1 ORDER BY created DESC",[u.id])).rows;
    return reply({profile:p,orders,isAdmin:!!process.env.ADMIN_EMAIL&&u.email?.toLowerCase()===process.env.ADMIN_EMAIL.toLowerCase()});
   }
   case "track":{
    if(typeof b.id!=="string"||!emailOk(b.email))throw Error("Enter your order reference and email.");
    const row=(await db().query("SELECT id,payment,status,created FROM boutique.orders WHERE id=$1 AND lower(email)=lower($2)",[b.id,b.email])).rows[0];
    if(!row)throw Error("Order not found.");return reply(row);
   }
   case "checkout":{
    if(!emailOk(b.email)||!ghPhone(b.phone)||!String(b.name??"").trim()||!String(b.address??"").trim()||!regions.includes(b.region))throw Error("Complete your Ghana delivery details.");
    if(!Array.isArray(b.items)||!b.items.length||b.items.length>50)throw Error("Your bag is empty or invalid.");
    const settings=(await catalog()).settings;
    if(!settings.paymentsEnabled||settings.gateway!=="paystack")throw Error("Online payments are currently unavailable.");
    const location=settings.locations.find(l=>l.name===b.location);
    if(!location||(location.region!=="Pickup"&&location.region!==b.region))throw Error("Choose a delivery location in your region.");
    const user=await identity(req),id="PGC-"+randomUUID();
    const order=await transaction(async c=>{
     let subtotal=0;const items:{id:string;name:string;price:number;qty:number;size:string;color:string}[]=[];
     for(const line of b.items){
      const qty=Number(line.qty);if(!Number.isInteger(qty)||qty<1||qty>20)throw Error("Invalid quantity.");
      const p=(await c.query("SELECT data FROM boutique.products WHERE id=$1 FOR UPDATE",[String(line.id)])).rows[0]?.data as Product|undefined;
      if(!p||!p.sizes.includes(line.size)||!(p.colors?.length?p.colors:[p.color]).includes(line.color)||p.stock<qty)throw Error("An item is unavailable. Please update your bag.");
      subtotal+=Math.round(p.price*100)*qty;items.push({id:p.id,name:p.name,price:p.price,qty,size:line.size,color:line.color});
      await c.query("UPDATE boutique.products SET data=jsonb_set(data,'{stock}',$2::jsonb) WHERE id=$1",[p.id,JSON.stringify(p.stock-qty)]);
     }
     let discount=0;
     if(b.code){const d=(await c.query("SELECT percent FROM boutique.discounts WHERE code=$1",[String(b.code).trim().toUpperCase()])).rows[0];if(!d)throw Error("Discount code not found.");discount=Math.round(subtotal*d.percent/100);}
     const delivery=Math.round(Number(location.fee)*100),totalPesewas=subtotal-discount+delivery;
     if(totalPesewas<=0)throw Error("Invalid order total.");
     const data={items,subtotal,discount,delivery,totalPesewas,location:location.name,name:String(b.name).slice(0,120),phone:ghPhone(b.phone),address:String(b.address).slice(0,400),region:b.region,country:"Ghana"};
     await c.query("INSERT INTO boutique.orders(id,user_id,email,data) VALUES ($1,$2,$3,$4)",[id,user?.id??null,b.email.toLowerCase(),data]);return data;
    });
    try{
     const base=process.env.NEXT_PUBLIC_SITE_URL;if(!base)throw Error("Store URL is not configured.");
     const payment=await paystack("transaction/initialize",{email:b.email,amount:order.totalPesewas,currency:"GHS",reference:id,channels:["card","mobile_money"],callback_url:base+"/?payment="+encodeURIComponent(id)});
     return reply({url:payment.authorization_url,id});
    }catch(e){
     await transaction(async c=>{for(const item of order.items)await c.query("UPDATE boutique.products SET data=jsonb_set(data,'{stock}',to_jsonb(((data->>'stock')::int+$2::int))) WHERE id=$1",[item.id,item.qty]);await c.query("UPDATE boutique.orders SET payment='cancelled',status='Cancelled' WHERE id=$1",[id]);});throw e;
    }
   }
   case "verify":return reply({payment:await verifyOrder(String(b.id))});
   case "admin":{
    await admin(req);
    if(b.op==="load"){
     const [orders,profiles,discounts]=await Promise.all([db().query("SELECT id,email,payment,status,created,data FROM boutique.orders ORDER BY created DESC"),db().query("SELECT id,data FROM boutique.profiles"),db().query("SELECT * FROM boutique.discounts ORDER BY code")]);
     const reviews=(await db().query("SELECT * FROM boutique.reviews")).rows;
     return reply({...await catalog(),orders:orders.rows,profiles:profiles.rows,discounts:discounts.rows,reviewQueue:reviews});
    }
    if(b.op==="product"){
     const p=b.product as Product;
     if(!p?.id||!p.name?.trim()||!categories.includes(p.category)||!Number.isFinite(p.price)||p.price<=0||!Number.isInteger(p.stock)||p.stock<0||!Array.isArray(p.sizes)||!p.sizes.length||!p.image||p.image.length>1500000||!p.color)throw Error("Complete the product fields.");
     await db().query("INSERT INTO boutique.products(id,data) VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",[p.id,p]);return reply({ok:true});
    }
    if(b.op==="delete"){await db().query("DELETE FROM boutique.products WHERE id=$1",[String(b.id)]);return reply({ok:true});}
    if(b.op==="settings"){
     const s=b.settings as Settings;
     if(!s||s.gateway!=="paystack"||!Array.isArray(s.locations)||s.locations.some(l=>!l.name||(!regions.includes(l.region)&&l.region!=="Pickup")||!Number.isFinite(l.fee)||l.fee<0))throw Error("Invalid store settings.");
     await db().query("UPDATE boutique.settings SET data=$1 WHERE id=1",[s]);return reply({ok:true});
    }
    if(b.op==="status"){
     if(!["Processing","Shipped","Delivered","Cancelled"].includes(b.status))throw Error("Invalid status.");
     const row=(await db().query("UPDATE boutique.orders SET status=$1 WHERE id=$2 AND payment='paid' RETURNING email",[b.status,b.id])).rows[0];
     if(!row)throw Error("Only paid orders can be updated.");await notify(row.email,"Pretty Girl Closet · Order update","Order "+b.id+" is now "+b.status+".");return reply({ok:true});
    }
    if(b.op==="discount"){
     const code=String(b.code).trim().toUpperCase(),percent=Number(b.percent);
     if(!/^[A-Z0-9_-]{2,30}$/.test(code)||!Number.isInteger(percent)||percent<1||percent>100)throw Error("Enter a valid code and percentage.");
     await db().query("INSERT INTO boutique.discounts VALUES ($1,$2) ON CONFLICT(code) DO UPDATE SET percent=excluded.percent",[code,percent]);return reply({ok:true});
    }
    if(b.op==="review"){
     await db().query("UPDATE boutique.reviews SET approved=$1 WHERE id=$2",[!!b.approved,String(b.id)]);return reply({ok:true});
    }
    if(b.op==="reconcile")return reply({payment:await verifyOrder(String(b.id))});
    throw Error("Unknown owner action.");
   }
   default:throw Error("Unknown action.");
  }
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Request failed."},{status:400});}
}
