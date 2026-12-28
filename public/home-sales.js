import {escapeHTML as h} from './workspace-nav.js';

const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const feet=new Intl.NumberFormat('en-US',{maximumFractionDigits:2});
const money=cents=>dollars.format(cents/100);
const area=value=>feet.format(value)+' sq ft';
const sum=(rows,read)=>rows.reduce((total,row)=>total+read(row),0);
const count=(n,label)=>n+' '+label+(n===1?'':'s');

// Dates entered on payment forms are already calendar dates. Only timestamps need conversion.
const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
export const shopDay=(time=Date.now())=>eastern.format(time);
const calendar=(date,options)=>new Date(date+'T00:00:00Z').toLocaleDateString('en-US',{...options,timeZone:'UTC'});
const monthName=month=>calendar(month+'-01',{month:'long',year:'numeric'});
const moveMonth=(month,offset)=>{
 const date=new Date(month+'-01T00:00:00Z');
 date.setUTCMonth(date.getUTCMonth()+offset);
 return date.toISOString().slice(0,7);
};
export function salesPeriod(key='30d',today=shopDay()){
 const current=today.slice(0,7);
 if(key==='all')return {key,mode:'all',label:'All time',includes:()=>true};
 if(typeof key==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(key)&&key<=current&&key>='1900-01'){
  return {key,mode:'month',label:monthName(key),includes:day=>day?.slice(0,7)===key,
   previous:key>'1900-01'?moveMonth(key,-1):null,next:key<current?moveMonth(key,1):null};
 }
 // Calendar arithmetic keeps both endpoints inclusive across daylight saving changes.
 const from=new Date(today+'T00:00:00Z');
 from.setUTCDate(from.getUTCDate()-29);
 const start=from.toISOString().slice(0,10);
 const label=calendar(start,{month:'short',day:'numeric',...(start.slice(0,4)!==today.slice(0,4)?{year:'numeric'}:{})})+' – '+calendar(today,{month:'short',day:'numeric',year:'numeric'});
 return {key:'30d',mode:'30d',label,includes:day=>day>=start&&day<=today};
}

function periodControls(period){
 const modes=[['30d','Last 30 days'],['month','By month'],['all','All time']];
 const controls=modes.map(([mode,label])=>`<button type="button" data-period="${mode}" aria-pressed="${mode===period.mode}">${label}</button>`).join('');
 const step=(name,key,arrow)=>`<button type="button" data-month="${key||''}" aria-label="${name} month" ${key?'':'disabled'}>${arrow}</button>`;
 const date=period.mode==='month'?`<div class="overview-month">${step('Previous',period.previous,'‹')}<strong>${period.label}</strong>${step('Next',period.next,'›')}</div>`:period.mode==='30d'?`<span>${period.label}</span>`:'';
 return `<header><div class="overview-title"><h2 id="overview-heading">Sales overview</h2>${date}</div>
 <div class="overview-period" role="group" aria-label="Sales period">${controls}</div></header>`;
}

// The owner sales data already omits deleted records. Completed orders still count.
export function salesMetrics({orders,quotes},period=salesPeriod('all')){
 const priced=quotes.filter(q=>q.openingCount>0&&!q.unpriced&&!q.orderDeleted&&period.includes(shopDay(q.createdAt)));
 const confirmed=orders.filter(o=>o.financials.confirmed);
 const sold=confirmed.filter(o=>period.includes(shopDay(o.activity.confirmedAt)));
 const deposits=confirmed.filter(o=>o.activity.depositCents>0&&period.includes(o.activity.depositOn));
 // A payment may arrive months after its order was sold.
 const receipts=[];
 for(const order of confirmed){
  const payments=order.activity.receipts.filter(([day])=>period.includes(day));
  if(payments.length)receipts.push({...order,receivedCents:sum(payments,entry=>entry[1]),latestOn:payments.map(entry=>entry[0]).sort().at(-1)});
 }
 const due=sold.filter(o=>o.financials.balanceCents>0);
 const open=priced.filter(q=>!q.orderId&&q.status!=='ordered');
 const measured=(rows,kind)=>count(rows.length,kind)+' · '+area(sum(rows,r=>r.squareFeet));
 const metric=(label,rows,value,day,summary,note)=>({label,rows,value,day,cents:sum(rows,value),summary,note});
 return {
  quoted:metric('Quoted',priced,q=>q.total,q=>shopDay(q.createdAt),measured(priced,'quote'),
   'Fully priced quotes created in this period, including those converted to orders. '+money(sum(open,q=>q.total))+' in open quotes. Square footage includes quantities, before pricing minimums.'),
  sold:metric('Sold',sold,o=>o.financials.saleTotalCents,o=>shopDay(o.activity.confirmedAt),measured(sold,'order'),
   'Agreed totals for orders confirmed in this period, including completed work. Square footage uses order measurements and quantities, before pricing minimums.'),
  deposits:metric('Deposits',deposits,o=>o.activity.depositCents,o=>o.activity.depositOn,count(deposits.length,'deposit'),
   'The first recorded payment counts as a deposit if it was less than the full sale. Deposits use the date received and count toward total received. Voided payments are skipped.'),
  received:metric('Total received',receipts,o=>o.receivedCents,o=>o.latestOn,'Includes deposits',
   'Payments received in this period, even on older orders. Each row shows the amount received and the last payment date for that order in this period. Voided payments are excluded.'),
  due:metric('Balance due',due,o=>o.financials.balanceCents,o=>shopDay(o.activity.confirmedAt),due.length?count(due.length,'order')+' with a balance':'No balance due',
   'What customers still owe today on orders confirmed in this period. Choose All time for every outstanding balance. Select an order to review or record a payment.')
 };
}

export function salesOverview(sales,period=salesPeriod()){
 const metrics=Object.entries(salesMetrics(sales,period)).map(([key,m])=>
  `<button type="button" class="overview-metric" data-sales-metric="${key}" aria-haspopup="dialog">
   <span>${m.label}<svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5"/></svg></span>
   <strong>${money(m.cents)}</strong><small>${m.summary}</small>
  </button>`).join('');
 const pending=sales.orders.filter(o=>!o.financials.confirmed&&period.includes(shopDay(o.createdAt))).length;
 return `<section class="sales-overview" aria-labelledby="overview-heading">
  ${periodControls(period)}
  <div class="overview-grid">${metrics}</div>
  ${pending?`<p class="field-help"><a href="/contacts.html#orders">${count(pending,'order')} awaiting price confirmation</a> excluded from sales totals.</p>`:''}
 </section>`;
}

export function metricBreakdown(sales,key,period=salesPeriod()){
 const metric=salesMetrics(sales,period)[key];
 const quoted=key==='quoted',kind=quoted?'quote':'order';
 const rows=[...metric.rows].sort((a,b)=>key==='due'?metric.value(b)-metric.value(a):metric.day(b).localeCompare(metric.day(a)));
 const links=rows.map(record=>{
  const line=[record.number,calendar(metric.day(record),{month:'short',day:'numeric',year:'numeric'})];
  if(quoted||key==='sold')line.push(area(record.squareFeet));
  if(quoted)line.push(record.status==='ordered'?'Converted':'Open');
  return `<a class="overview-record" href="/contacts.html#${kind}/${encodeURIComponent(record.id)}" data-record="${h(record.id)}">
   <span>${h(record.customerName||record.name)}<small>${h(line.join(' · '))}</small></span>
   <strong>${money(metric.value(record))}</strong></a>`;
 }).join('');
 return `<div class="modal-heading"><h2 id="metric-heading">${metric.label} · ${money(metric.cents)}</h2>
  <form method="dialog"><button class="icon-btn" type="submit" aria-label="Close breakdown" autofocus>×</button></form></div>
  <p class="overview-note"><strong>${period.label}</strong> · ${metric.note}</p>
  <div class="overview-records">${links||'<p class="workspace-empty">No matching '+kind+'s yet.</p>'}</div>`;
}
