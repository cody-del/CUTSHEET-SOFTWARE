import {removedFromProduction} from './production-removal.mjs';
import {isOrderCompleted,activeOrders} from './public/order-lifecycle.js';
import {emptyCompanyProfile,validateCompanyProfile} from './company-profile.mjs';
import {orderFinancials,salesFinancials} from './public/order-finance.js';
import {orderReadiness,orderManufacturingOpenings} from './order-manufacturing.mjs';
import {quotePricing} from './public/quote-pricing.js';
import {PRODUCTS,productId,productFor,productName,lineProduct,isManufacturingLine,manufacturingOpenings,hasManufacturingLines,quoteProductNames,supportsCutSheets,CUT_SHEETS_ONLY} from './public/products.js';
import {EWF_ID,validateEwfOpening} from './public/elegant.js';
import {EWF_PRICING} from './public/ewf-catalog.js';
import {BROADLEAF_ID,validateBroadleafOpening} from './public/broadleaf.js';
import {randomUUID,createHash} from 'node:crypto';
import {calculate,validateOpening,completeOpening} from './calculations.mjs';
import {production} from './public/shop-state.js';
import {formatContactAddress} from './public/contact-address.js';

export const salesOperations=['company-get','company-save','sales','pricing-save','sales-get','sales-delete','sales-restore','contact-import-preview','contact-import','contact-save','quote-create','quote-product','quote-save','quote-convert','order-release','order-confirm','order-payment','order-payment-void','order-specifications-save','order-complete','order-reopen'];
export class SalesError extends Error {constructor(status,message){super(message);this.status=status;}}
const fail=(status,message)=>{throw new SalesError(status,message);};
const identifier=value=>{if(typeof value!=='string'||!/^[-a-zA-Z0-9_]{1,64}$/.test(value)||['__proto__','constructor','prototype'].includes(value))fail(400,'Invalid record identifier.');return value;};
const text=(value,label,max,required=false)=>{if(typeof value!=='string'||value.length>max||required&&!value.trim())fail(400,`Enter a valid ${label}.`);return value.trim();};
const amount=(value,label,max=100000000)=>{if(!Number.isSafeInteger(value)||value<0||value>max)fail(400,`Enter a valid ${label}.`);return value;};
const date=value=>{if(value==='')return '';if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value+'T12:00:00Z'))||new Date(value+'T12:00:00Z').toISOString().slice(0,10)!==value)fail(400,'Enter a valid date.');return value;};
const get=(collection,id,includeDeleted=false)=>{const record=collection[identifier(id)];if(!record)fail(404,'This record was not found.');if(record.deletedAt&&!includeDeleted)fail(410,'This record is in Deleted. Restore it before using it.');return record;};
const current=(record,version)=>{if(record.version!==version)fail(409,'This record changed on another device. Reload it before saving again.');};
const contactName=c=>[c.firstName,c.lastName].filter(Boolean).join(' ');
const contactOrder=new Intl.Collator('en-US',{sensitivity:'base',numeric:true});
const byContactName=(a,b)=>contactOrder.compare(contactName(a),contactName(b))||a.id.localeCompare(b.id);
function nextOrderNumber(state){
  // Reserve every issued number, including deleted orders and legacy O- numbers.
  const issued=Object.values(state.orders).map(o=>/^(?:O-)?(\d+)$/.exec(o.number||'')?.[1]).map(Number).filter(Number.isSafeInteger);
  const last=Math.max(4999,Number.isSafeInteger(state.salesCounters.order)?state.salesCounters.order:0,...issued);
  if(!Number.isSafeInteger(last+1))fail(400,'Order number capacity reached.');
  state.salesCounters.order=last+1;return 'O-'+String(last+1);
}
function contactAddress(fields,previous){
  if(['streetAddress','city','zipCode'].some(key=>key in fields)){
    if(fields.state!==undefined&&!['FL','Florida'].includes(fields.state))fail(400,'Contact addresses use Florida.');
    const address={streetAddress:text(fields.streetAddress??'','street address',500),city:text(fields.city??'','city',100),state:'FL',zipCode:text(fields.zipCode??'','ZIP code',10)};
    if(address.zipCode&&!/^\d{5}(?:-\d{4})?$/.test(address.zipCode))fail(400,'Enter a 5-digit ZIP code or ZIP+4, such as 34102 or 34102-1234.');
    return {...address,address:formatContactAddress(address)};
  }
  const address=text(fields.address,'address',650);
  // Older open tabs may still save a combined address; never leave stale components.
  return previous?.streetAddress!==undefined&&address===previous.address?
    {address,streetAddress:previous.streetAddress,city:previous.city,state:previous.state,zipCode:previous.zipCode}:{address};
}
export function quoteTotals(quote){
  for(const price of Object.values(quote.unitPrices))if(price!=null)amount(price,'unit price');
  amount(quote.discountCents,'discount');amount(quote.installationCents,'installation');amount(quote.taxBasisPoints,'tax rate',10000);
  const totals=quotePricing(quote);
  if(!Number.isSafeInteger(totals.subtotal)||totals.subtotal>10000000000)fail(400,'The quote total is too large.');
  if(totals.discount>totals.subtotal)fail(400,'Discount cannot exceed the product subtotal.');
  return totals;
}
const requireProduct=record=>{const product=productFor(record);if(!product)fail(400,'Choose a supported product.');return product;};
const requireCutSheets=record=>{if(!hasManufacturingLines(record))fail(422,CUT_SHEETS_ONLY);};
function openings(value,record,pricingFor,allowIncomplete=false){
  if(!Array.isArray(value)||value.length>100)fail(400,'A quote can hold up to 100 openings.');
  const seen=new Set();return value.map(raw=>{
    identifier(raw?.id);if(seen.has(raw.id))fail(400,'Opening identifiers must be unique.');seen.add(raw.id);
    const previous=record.openings.find(o=>o.id===raw.id),identity=raw.productId===undefined?lineProduct(previous,record):lineProduct(raw,record);
    requireProduct(identity);
    const productChanged=previous&&(productId(identity)!==productId(lineProduct(previous,record))||identity.productLabel!==lineProduct(previous,record).productLabel);
    if(productChanged&&Number.isFinite(previous.width)&&Number.isFinite(previous.height))fail(400,'Add a new line item to choose a different product.');
    const keys=supportsCutSheets(identity)?['id','name','width','height','quantity','left','right','louver','frame','frameStyle','frameSides','sides','mount','sizeMethod','color','tilt','stile','divider','divisionMode','notes','tposts','sliding']:['id','name','width','height','quantity','notes'];
    const o=Object.fromEntries(keys.filter(k=>raw[k]!==undefined).map(k=>[k,structuredClone(raw[k])]));
    if(raw.productId!==undefined||previous?.productId!==undefined){
      o.productId=productId(identity);
      if(o.productId==='other')o.productLabel=text(identity.productLabel,'brand name',80,true);
      // The server owns price snapshots; a client cannot supply a fabricated rate.
      o.pricing=structuredClone(productChanged?pricingFor(identity):previous?.pricing??(previous&&productId(identity)===productId(record)?record.pricing:pricingFor(identity)));
    }
    o.name=text(o.name,'opening name',80,true);o.notes=text(o.notes||'','opening notes',1200);
    if(supportsCutSheets(identity)){Object.assign(o,validateOpening(o,{allowIncomplete,shutterSizeOnly:true}));if(completeOpening(o))calculate(o);}
    else{
      for(const key of ['width','height'])if(!(allowIncomplete&&o[key]==null)&&(typeof o[key]!=='number'||!Number.isFinite(o[key])||o[key]<=0||o[key]>10000))fail(400,'Enter dimensions greater than zero and no larger than 10,000 inches.');
      if(!Number.isInteger(o.quantity)||o.quantity<1||o.quantity>100)fail(400,'Quantity must be a whole number between 1 and 100.');
      if(productId(identity)===EWF_ID){try{o.ewf=validateEwfOpening({...o,ewf:raw.ewf});}catch(e){fail(400,o.name+': '+e.message);}}
      if(productId(identity)===BROADLEAF_ID&&(raw.broadleaf!==undefined||previous?.broadleaf)){try{o.broadleaf=validateBroadleafOpening({...o,broadleaf:raw.broadleaf??previous.broadleaf});}catch(e){fail(400,o.name+': '+e.message);}}
    }
    return o;
  });
}
const summary=q=>({id:q.id,productId:productId(q),productLabel:q.productLabel,productNames:quoteProductNames(q),manufacturingOpeningCount:manufacturingOpenings(q).length,contactId:q.contactId,number:q.number,name:q.name,status:q.status,completedAt:q.completedAt,completedBy:q.completedBy,orderId:q.orderId,quoteId:q.quoteId,createdAt:q.createdAt,updatedAt:q.updatedAt,version:q.version,openingCount:q.openings.length,total:quoteTotals(q).total,unpriced:quoteTotals(q).unpriced});
export async function runSales(state,operation,data,time,publish,actorName='Owner'){
  state.contacts??={};state.quotes??={};state.orders??={};state.salesCounters??={quote:0,order:0};state.pricing??={rateCents:null,minimumAreaHundredths:0,version:0};
  state.productPricing??={};
  const pricingFor=record=>productId(record)===EWF_ID?EWF_PRICING:productId(record)==='other'?{rateCents:null,minimumAreaHundredths:0,version:0}:supportsCutSheets(record)?state.pricing:state.productPricing[requireProduct(record).id]||{rateCents:null,minimumAreaHundredths:0,version:0};
  const snapshotEwf=quote=>{for(const o of quote.openings)if(productId(lineProduct(o,quote))===EWF_ID&&!o.pricing?.catalogVersion)o.pricing=structuredClone(EWF_PRICING);};
  const touch=r=>{r.version++;r.updatedAt=time;return r;};
  const active=collection=>Object.values(collection).filter(r=>!r.deletedAt);
  const recordSummary=q=>({...summary(q),customerName:contactName(q.customer||state.contacts[q.contactId]||{}),orderDeleted:!!state.orders[q.orderId]?.deletedAt});
  const orderSummary=q=>({...summary(q),released:!!state.jobs[q.id],productionStage:hasManufacturingLines(q)?removedFromProduction(state,q.id)?'removed':production(state.jobs[q.id]).key:null,financials:orderFinancials(q,quoteTotals(q).total),readiness:orderReadiness(q,!!state.jobs[q.id])});
  if(operation==='sales-delete'||operation==='sales-restore'){
    if(!['contact','quote','order'].includes(data.kind))fail(400,'Choose a contact, quote, or order.');
    const collection=state[data.kind+'s'],record=get(collection,data.id,true);current(record,data.version);
    const restoring=operation==='sales-restore';
    if(restoring?!record.deletedAt:!!record.deletedAt)fail(409,restoring?'This record is already active.':'This record is already in Deleted.');
    if(restoring&&!(data.kind==='order'&&isOrderCompleted(record))&&(data.kind==='order'?activeOrders(active(collection)):active(collection)).length>=(data.kind==='contact'?2000:1000))fail(400,'Record capacity reached. Delete an active record before restoring this one.');
    const job=data.kind==='order'?state.jobs[record.id]:null;
    if(restoring&&job&&!isOrderCompleted(record)&&active(state.jobs).filter(j=>!isOrderCompleted(state.orders[j.id])).length>=500)fail(400,'Shop capacity reached. Delete an active order before restoring this one.');
    if(restoring){delete record.deletedAt;delete record.deletedBy;}
    else{record.deletedAt=time;record.deletedBy=actorName;}
    touch(record);
    if(job){
      if(job.startedAt){job.elapsedMs=(job.elapsedMs||0)+Math.max(0,time-job.startedAt);job.startedAt=null;}
      if(restoring)delete job.deletedAt;else job.deletedAt=time;
      job.activity??=[];job.activity.unshift({at:time,by:actorName,message:restoring?'Order restored; cutting timer remains paused.':'Order moved to Deleted; production paused.'});job.activity=job.activity.slice(0,200);touch(job);
    }
    return {ok:true,id:record.id,version:record.version};
  }
  if(operation==='company-get')return {company:state.companyProfile||emptyCompanyProfile()};
  if(operation==='company-save'){
    const previous=state.companyProfile||emptyCompanyProfile();current(previous,data.version);
    let fields;try{fields=await validateCompanyProfile(data.fields);}catch(e){fail(400,e.message);}
    state.companyProfile={...fields,version:previous.version+1,updatedAt:time};return {company:state.companyProfile};
  }
  if(operation==='pricing-save'){
    const product=requireProduct(data),previous=pricingFor(data);if(product.id===EWF_ID)fail(400,'EWF uses binder pricing. Enter a confirmed base price on an EWF line to override it.');if(product.id==='other')fail(400,'Set a unit price on each line for other brands.');current(previous,data.version);
    const rateCents=amount(data.rateCents,'price per square foot',1000000);if(!rateCents)fail(400,'Enter a price greater than zero.');
    const pricing={rateCents,minimumAreaHundredths:amount(data.minimumAreaHundredths,'minimum square footage',100000),version:previous.version+1,updatedAt:time};
    if(supportsCutSheets(data))state.pricing=pricing;else state.productPricing[product.id]=pricing;
    return {productId:product.id,pricing};
  }
  if(operation==='sales'){
    const orders=active(state.orders).map(q=>({...orderSummary(q),customerName:contactName(q.customer||state.contacts[q.contactId]||{})}));
    const deleted=Object.fromEntries(['contacts','quotes','orders'].map(kind=>[kind,Object.values(state[kind]).filter(r=>r.deletedAt).map(r=>({id:r.id,name:kind==='contacts'?contactName(r):r.name,number:r.number,version:r.version,deletedAt:r.deletedAt}))]));
    return {financials:salesFinancials(orders),pricing:state.pricing,productPricing:Object.fromEntries(PRODUCTS.map(product=>[product.id,pricingFor({productId:product.id})])),contacts:active(state.contacts).sort(byContactName),quotes:active(state.quotes).map(recordSummary),orders,deleted};
  }
  if(operation==='sales-get'){
    if(data.kind==='contact'){const contact=get(state.contacts,data.id);return {contact,quotes:active(state.quotes).filter(q=>q.contactId===contact.id).map(recordSummary),orders:active(state.orders).filter(q=>q.contactId===contact.id).map(orderSummary),cutSheets:Object.values(state.drafts||{}).filter(d=>d.contactId===contact.id).map(d=>({id:d.id,name:d.name,number:d.number,openingCount:d.openings.length,archived:d.archived,released:!!state.jobs[d.id],stage:state.jobs[d.id]?production(state.jobs[d.id]).label:'Draft'}))};}
    if(!['quote','order'].includes(data.kind))fail(400,'Choose a contact, quote, or order.');
    const record=get(data.kind==='quote'?state.quotes:state.orders,data.id);
    requireProduct(record);
    return {company:state.companyProfile||emptyCompanyProfile(),record:{...record,productId:productId(record)},contact:record.customer||get(state.contacts,record.contactId,true),orderDeleted:!!state.orders[record.orderId]?.deletedAt,totals:quoteTotals(record),previews:hasManufacturingLines(record)?record.openings.map(o=>isManufacturingLine(o,record)&&completeOpening(o)?calculate(o).louverLayout||null:null):[],productPricing:Object.fromEntries(PRODUCTS.map(p=>[p.id,pricingFor({productId:p.id})])),released:!!state.jobs[record.id],...(data.kind==='order'?{productionStage:hasManufacturingLines(record)?removedFromProduction(state,record.id)?'removed':production(state.jobs[record.id]).key:null,financials:orderFinancials(record,quoteTotals(record).total),readiness:orderReadiness(record,!!state.jobs[record.id])}:{})};
  }
  if(operation==='contact-import-preview'||operation==='contact-import'){
    const rows=data.rows;
    if(!Array.isArray(rows)||!rows.length||rows.length>850)fail(400,'Review 1–850 contact rows at a time.');
    const existing=Object.values(state.contacts);
    const versions=existing.map(c=>[c.id,c.version,c.deletedAt||0]).sort(([a],[b])=>a.localeCompare(b));
    const review=createHash('sha256').update(JSON.stringify([versions,rows])).digest('hex');
    const write=operation==='contact-import';
    if(write&&data.review!==review)fail(409,'Contacts changed. Review the rows again before adding them.');
    const norm=x=>(x||'').trim().replace(/\s+/g,' ').toLowerCase();
    const key=c=>[norm(contactName(c)),(c.phone||'').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,''),norm(c.email),norm(c.address).replace(/[,.]/g,'')];
    const prior=existing.map(c=>({parts:key(c),deleted:Boolean(c.deletedAt)}));
    const seen=new Set(),add=[],duplicates=[],present=[],check=[];
    const allowed=['firstName','lastName','phone','email','address'];
    const scratch={contacts:{}};
    for(const [i,fields] of rows.entries()){
      if(!fields||typeof fields!=='object'||Array.isArray(fields)||Object.keys(fields).some(k=>!allowed.includes(k))||
          allowed.some(k=>typeof fields[k]!=='string'||fields[k].includes('\0')))fail(400,'Check the fields in row '+(i+1)+'.');
      const id=randomUUID();
      // Reuse contact validation in isolation. No existing contact can be modified.
      const {contact}=await runSales(scratch,'contact-save',{id,version:0,fields},time);
      delete scratch.contacts[id];
      const parts=key(contact),serialized=JSON.stringify(parts);
      if(seen.has(serialized)){duplicates.push(i+1);continue;}
      seen.add(serialized);
      if(prior.some(p=>!p.deleted&&JSON.stringify(p.parts)===serialized)){present.push(i+1);continue;}
      if(prior.some(({parts:p})=>p[0]===parts[0]&&p.some((x,k)=>k>0&&x&&x===parts[k]))){check.push(i+1);continue;}
      add.push(contact);
    }
    const before=active(state.contacts).length;
    if(before+add.length>2000)fail(400,'Contact capacity reached.');
    if(write)for(const c of add)state.contacts[c.id]=c;
    return {review,before,add:add.length,duplicates,present,check,created:write?add.map(c=>c.id):[]};
  }
  if(operation==='contact-save'){
    const id=identifier(data.id),previous=state.contacts[id];if(previous){get(state.contacts,id);current(previous,data.version);}else if(data.version!==0)fail(409,'This contact no longer exists.');
    if(!previous&&active(state.contacts).length>=2000)fail(400,'Contact capacity reached.');
    const fields=data.fields||{};
    if(typeof fields!=='object'||Array.isArray(fields))fail(400,'Enter valid contact details.');
    const contact={id,firstName:text(fields.firstName,'first name',80),lastName:text(fields.lastName,'last name',80),...contactAddress(fields,previous),phone:text(fields.phone,'phone number',60),email:text(fields.email,'email',254),notes:text(fields.notes??previous?.notes??'','contact notes',10000),createdAt:previous?.createdAt||time,updatedAt:time,version:(previous?.version||0)+1};
    if(!contactName(contact))fail(400,'Enter a first or last name.');
    if(contact.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email))fail(400,'Enter a valid email address.');
    state.contacts[id]=contact;return {contact};
  }
  if(operation==='quote-create'){
    const id=identifier(data.id),contact=get(state.contacts,data.contactId),product=requireProduct(data);
    if(state.quotes[id]){const previous=get(state.quotes,id);if(productId(previous)!==product.id)fail(409,'This quote already uses a different product.');return {quote:previous};}
    if(active(state.quotes).length>=1000)fail(400,'Quote capacity reached.');
    const quote={id,contactId:contact.id,productId:product.id,...(product.id==='other'?{productLabel:text(data.productLabel,'brand name',80,true)}:{}),number:'Q-'+String(++state.salesCounters.quote).padStart(4,'0'),name:text(data.name||contactName(contact).slice(0,100),'quote name',100,true),status:'draft',pricing:structuredClone(pricingFor(data)),openings:[],unitPrices:{},installationCents:0,discountCents:0,taxBasisPoints:0,notes:'',validUntil:'',createdAt:time,updatedAt:time,version:1};
    state.quotes[id]=quote;return {quote};
  }
  if(operation==='quote-product'){
    const previous=get(state.quotes,data.id);current(previous,data.version);
    if(previous.status==='ordered')fail(409,'This quote has been converted to an order and cannot be changed.');
    if(previous.openings.length)fail(409,'Start a separate quote for this product to keep the existing line items.');
    const product=requireProduct(data),label=product.id==='other'?text(data.productLabel,'brand name',80,true):undefined;
    const quote={...structuredClone(previous),productId:product.id,pricing:structuredClone(pricingFor(data)),unitPrices:{},status:'draft'};
    delete quote.productLabel;if(label)quote.productLabel=label;
    if([productName(previous),'Shutter Smart shutters'].includes(previous.name))quote.name=productName(quote);
    quoteTotals(quote);state.quotes[quote.id]=touch(quote);return {quote};
  }
  if(operation==='quote-save'){
    const previous=get(state.quotes,data.id);current(previous,data.version);if(previous.status==='ordered')fail(409,'This quote has been converted to an order and cannot be changed.');
    const fields=data.fields;if(!fields||typeof fields!=='object'||Array.isArray(fields))fail(400,'Enter quote details.');
    const quote=structuredClone(previous);requireProduct(quote);quote.productId=productId(quote);
    if(('productId'in fields&&fields.productId!==quote.productId)||('productLabel'in fields&&fields.productLabel!==quote.productLabel))fail(400,'Start a new quote to select a different product.');
    if('openings'in fields){
      // An older tab must not replace a newer multi-product quote with untagged data.
      quote.openings=openings(fields.openings,quote,pricingFor,true);
    }
    if(fields.useCurrentPricing===true){quote.pricing=structuredClone(pricingFor(quote));for(const o of quote.openings)if(o.productId!==undefined)o.pricing=structuredClone(pricingFor(lineProduct(o,quote)));}
    snapshotEwf(quote);
    if('name'in fields)quote.name=text(fields.name,'quote name',100,true);
    if('notes'in fields)quote.notes=text(fields.notes,'quote notes',5000);
    if('validUntil'in fields)quote.validUntil=date(fields.validUntil);
    for(const key of ['installationCents','discountCents','taxBasisPoints'])if(key in fields)quote[key]=amount(fields[key],key==='taxBasisPoints'?'tax rate':'amount',key==='taxBasisPoints'?10000:100000000);
    if(fields.unitPrices!==undefined&&(!fields.unitPrices||typeof fields.unitPrices!=='object'||Array.isArray(fields.unitPrices)))fail(400,'Enter valid prices.');
    const prices=fields.unitPrices||quote.unitPrices;
    quote.unitPrices=Object.fromEntries(quote.openings.map(o=>[o.id,prices[o.id]===null||prices[o.id]===undefined?null:amount(prices[o.id],'unit price')]));
    if('status'in fields){if(!['draft','ready'].includes(fields.status))fail(400,'Choose draft or ready.');quote.status=fields.status;}
    const totals=quoteTotals(quote);
    if(quote.status==='ready'&&(!quote.openings.length||totals.unpriced))fail(400,'Add openings and price every opening before marking the quote ready.');
    state.quotes[quote.id]=touch(quote);return {quote,totals};
  }
  if(operation==='quote-convert'){
    const quote=get(state.quotes,data.id);
    requireProduct(quote);
    if(quote.orderId)return {order:get(state.orders,quote.orderId)};
    current(quote,data.version);
    snapshotEwf(quote);
    if(!quote.openings.length||quoteTotals(quote).unpriced)fail(400,'Add openings and price every opening before converting to an order.');
    for(const opening of quote.openings)if(productId(lineProduct(opening,quote))===EWF_ID){try{validateEwfOpening(opening,{complete:true});}catch(e){fail(400,opening.name+': '+e.message);}}
    for(const opening of quote.openings)if(productId(lineProduct(opening,quote))===BROADLEAF_ID&&opening.broadleaf){try{validateBroadleafOpening(opening,{complete:true});}catch(e){fail(400,opening.name+': '+e.message);}}
    for(const opening of manufacturingOpenings(quote))if(!completeOpening(opening))fail(400,opening.name+': complete the measurements and post positions before creating an order.');
    const id=randomUUID();if(activeOrders(active(state.orders)).length>=1000)fail(400,'Order capacity reached.');
    const order={...structuredClone(quote),productId:productId(quote),id,quoteId:quote.id,quoteNumber:quote.number,number:nextOrderNumber(state),status:'ordered',customer:structuredClone(get(state.contacts,quote.contactId,true)),createdAt:time,updatedAt:time,version:1};
    state.orders[id]=order;quote.status='ordered';quote.orderId=id;touch(quote);return {order};
  }
  const orderResult=order=>({order,financials:orderFinancials(order,quoteTotals(order).total),released:!!state.jobs[order.id],readiness:orderReadiness(order,!!state.jobs[order.id]),releaseIssue:order.releaseIssue||''});
  if(operation==='order-complete'||operation==='order-reopen'){
    const order=get(state.orders,data.id);current(order,data.version);
    const reopening=operation==='order-reopen',job=state.jobs[order.id];
    if(reopening?!isOrderCompleted(order):isOrderCompleted(order))fail(409,reopening?'This order is already active.':'This order is already completed.');
    if(!reopening){
      if(!order.finance?.confirmedAt)fail(400,'Confirm this order’s sale total first.');
      const contact=state.contacts[order.contactId];
      if(!contact||contact.deletedAt)fail(409,'Restore this customer in Contacts → Deleted before completing the order.');
      order.status='completed';order.completedAt=time;order.completedBy=actorName;
    }else{
      if(activeOrders(active(state.orders)).length>=1000)fail(400,'Active order capacity reached. Complete another order before reopening this one.');
      if(job&&active(state.jobs).filter(j=>!isOrderCompleted(state.orders[j.id])).length>=500)fail(400,'Shop capacity reached. Complete another order before reopening this one.');
      order.status=job?'in-production':'ordered';delete order.completedAt;delete order.completedBy;
    }
    const message=reopening?'Order reopened; saved progress kept and timer remains paused.':'Order completed; saved under the customer and removed from active Orders and Production.';
    order.completionHistory=[...(order.completionHistory||[]),{at:time,by:actorName,action:reopening?'reopened':'completed'}].slice(-1000);
    if(job){
      if(job.startedAt){job.elapsedMs=(job.elapsedMs||0)+Math.max(0,time-job.startedAt);job.startedAt=null;}
      // Previously queued iPad work must be reviewed after an order is closed.
      if(!reopening)job.progressEpoch=(job.progressEpoch||0)+1;
      job.activity??=[];job.activity.unshift({at:time,by:actorName,message});job.activity=job.activity.slice(0,1000);touch(job);
    }
    touch(order);return orderResult(order);
  }
  async function sendConfirmedOrder(order){
    if(isOrderCompleted(order))fail(409,'Reopen this completed order from its contact before sending it to Production.');
    if(!hasManufacturingLines(order)||state.jobs[order.id])return;
    const ready=orderReadiness(order);if(ready.status==='blocked'){order.releaseIssue=ready.issues.map(i=>i.openingName+': '+i.message).join(' ');return;}
    try{await publish({job:orderJob(order)});order.status='in-production';delete order.releaseIssue;}
    catch(e){if(![400,409,422].includes(e.status))throw e;order.releaseIssue=e.message;}
  }
  const paymentInput=raw=>{
    const input=raw||{},id=identifier(input.id),amountCents=amount(input.amountCents,'payment amount',10000000000);
    const receivedOn=date(input.receivedOn);if(!receivedOn)fail(400,'Enter the payment date.');
    if(!['cash','check','card','transfer','other'].includes(input.method))fail(400,'Choose a payment method.');
    return {id,amountCents,receivedOn,method:input.method,note:text(input.note||'','payment note',500)};
  };
  if(operation==='order-confirm'){
    const order=get(state.orders,data.id),confirmationId=identifier(data.confirmationId),saleTotalCents=amount(data.saleTotalCents,'agreed order total',10000000000),payment=paymentInput(data.payment);
    if(payment.amountCents>saleTotalCents)fail(400,'Payment cannot exceed the agreed order total.');
    const confirmation={confirmationId,saleTotalCents,payment};
    if(order.finance?.confirmedAt){if(JSON.stringify(order.finance.confirmation)!==JSON.stringify(confirmation))fail(409,'This order was already confirmed. Reload it to record another payment.');return orderResult(order);}
    current(order,data.version);
    order.finance={confirmedAt:time,saleTotalCents,confirmation,payments:payment.amountCents?[{...payment,recordedAt:time}]:[]};
    await sendConfirmedOrder(order);touch(order);return orderResult(order);
  }
  if(operation==='order-payment'){
    const order=get(state.orders,data.id);if(!order.finance?.confirmedAt)fail(400,'Confirm the agreed order total first.');
    const payment=paymentInput(data.payment),previous=order.finance.payments.find(p=>p.id===payment.id);
    if(previous){if(Object.keys(payment).some(key=>payment[key]!==previous[key]))fail(409,'This payment ID was already used. Reload the order.');return orderResult(order);}
    current(order,data.version);if(!payment.amountCents)fail(400,'Enter a payment greater than zero.');
    if(payment.amountCents>orderFinancials(order).balanceCents)fail(400,'Payment cannot exceed the outstanding balance.');
    if(order.finance.payments.length>=1000)fail(400,'Payment record capacity reached.');
    order.finance.payments.push({...payment,recordedAt:time});touch(order);return orderResult(order);
  }
  if(operation==='order-payment-void'){
    const order=get(state.orders,data.id),payment=order.finance?.payments.find(p=>p.id===identifier(data.paymentId));if(!payment)fail(404,'Payment not found.');
    if(payment.voidedAt)return orderResult(order);current(order,data.version);
    payment.voidReason=text(data.reason,'correction reason',500,true);payment.voidedAt=time;touch(order);return orderResult(order);
  }
  if(operation==='order-specifications-save'){
    const order=get(state.orders,data.id);requireCutSheets(order);if(isOrderCompleted(order))fail(409,'Reopen this completed order before changing measurements.');current(order,data.version);
    if(state.jobs[order.id])fail(409,'This order is already in the shop. Its manufacturing specifications are locked.');
    const original=manufacturingOpenings(order);
    if(!Array.isArray(data.openings)||data.openings.length!==original.length)fail(400,'Keep the same ShutterSmart openings and quantities as the sold order.');
    const canonical=openings(data.openings,{...order,productId:'shuttersmart',openings:orderManufacturingOpenings(order)},pricingFor);
    if(canonical.some((o,i)=>o.id!==original[i].id||o.quantity!==original[i].quantity||!isManufacturingLine(o,{productId:'shuttersmart'})))fail(400,'Keep the same ShutterSmart openings and quantities as the sold order.');
    order.specificationHistory=[...(order.specificationHistory||[]),{at:time,openings:structuredClone(orderManufacturingOpenings(order))}].slice(-20);
    order.manufacturingSpecifications=canonical.map(({pricing,...o})=>o);
    if(order.finance?.confirmedAt)await sendConfirmedOrder(order);touch(order);return orderResult(order);
  }
  if(operation==='order-release'){
    const order=get(state.orders,data.id);requireCutSheets(order);if(isOrderCompleted(order))fail(409,'Reopen this completed order before sending it to Production.');if(state.jobs[order.id])return {job:state.jobs[order.id]};
    current(order,data.version);
    const result=await publish({job:{...orderJob(order),due:data.due||''},targetMinutes:data.targetMinutes,due:data.due});
    touch(order);order.status='in-production';return result;
  }
  fail(404,'Unknown sales action.');
}

export function orderJob(order){requireCutSheets(order);return {productId:'shuttersmart',id:order.id,name:order.name,number:order.number,revision:order.manufacturingRevision,customer:contactName(order.customer).slice(0,120),notes:'',due:'',openings:orderManufacturingOpenings(order).map(o=>{const {pricing,...input}=o;return structuredClone(input);})};}
