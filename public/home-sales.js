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
 return `<header><div class="overview-title"><h1 id="overview-heading">Sales overview</h1>${date}</div>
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

const goalDollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
const goalMoney=value=>value%100?money(value):goalDollars.format(value/100);
const chevron='<svg class="metric-arrow" aria-hidden="true" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5"/></svg>';

export function monthlyProgress(sales,period,today=shopDay()){
 const month=period.mode==='month'?period.key:today.slice(0,7);
 const goal=sales.salesGoal?.amountCents;
 if(!goal)return null;
 const orders=sales.orders.filter(o=>o.financials.confirmed&&shopDay(o.activity.confirmedAt).startsWith(month));
 const sold=sum(orders,o=>o.financials.saleTotalCents);
 // Don't announce goal completion until the sales amount actually reaches it.
 return {month,goal,sold,percent:Math.floor(100*sold/goal),remaining:goal-sold};
}

export function parseSalesGoal(input){
 const raw=input.trim().replace(/^\$\s*/,'');
 if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw))return null;
 const [whole,cents='']=raw.replaceAll(',','').split('.');
 const value=Number(whole)*100+Number(cents.padEnd(2,'0'));
 return Number.isSafeInteger(value)&&value>0&&value<=10000000000?value:null;
}

export function goalForm(goal){
 const amount=goal?.amountCents;
 return `<form id="sales-goal-form">
  <h2 id="goal-heading">Monthly sales goal</h2>
  <label for="sales-goal-amount">How much do you want to sell each month?</label>
  <div class="goal-input"><span aria-hidden="true">$</span><input id="sales-goal-amount" type="text" inputmode="decimal" maxlength="18" placeholder="25,000" value="${amount?goalMoney(amount).slice(1):''}" autocomplete="off" autofocus aria-describedby="goal-error"></div>
  <p class="field-error" id="goal-error" role="alert"></p>
  <div class="goal-actions">${amount?'<button type="button" class="text-btn" id="goal-remove">Remove goal</button>':''}
   <button class="btn" type="button" id="goal-cancel">Cancel</button>
   <button class="btn primary" type="submit">Save goal</button>
  </div>
 </form>`;
}

function goalPanel(progress){
 if(!progress)return `<div class="overview-goal">
  <svg class="goal-target" viewBox="0 0 96 96" aria-hidden="true">
   <circle cx="48" cy="48" r="43"/><circle cx="48" cy="48" r="29"/><circle cx="48" cy="48" r="15"/>
   <path d="M48 48 78 18m-8 8 1-14 10-10 1 12 12 1-10 10Z"/>
  </svg>
  <div><strong>Monthly sales goal</strong><button class="btn primary" data-set-goal type="button" aria-haspopup="dialog">Set goal</button></div>
 </div>`;
 const {month,goal,sold,percent,remaining}=progress;
 const monthLabel=calendar(month+'-01',{month:'long'});
 const caption=remaining>0?goalMoney(remaining)+' to go':remaining<0?goalMoney(-remaining)+' over goal':'Goal reached';
 return `<div class="overview-goal${remaining<=0?' reached':''}">
  <div class="goal-ring">
   <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44"/><circle cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="${Math.min(100,100*sold/goal)} 100" transform="rotate(-90 50 50)"/></svg>
   <strong>${percent>999?'999+':percent}%</strong>
  </div>
  <div class="goal-values">
   <div><strong>${monthLabel} goal</strong><button type="button" class="goal-edit" data-set-goal aria-label="Edit monthly sales goal" aria-haspopup="dialog">Edit</button></div>
   <span>${goalMoney(sold)} of ${goalMoney(goal)}</span>
   <small>${caption}</small>
  </div>
 </div>`;
}

function powerBar(key,metric,scale){
 const percent=scale?metric.cents/scale*100:0;
 return `<button type="button" class="sales-bar" data-sales-metric="${key}" aria-haspopup="dialog">
  <span class="bar-heading"><span>${metric.label}</span><small>${metric.summary}</small><strong>${money(metric.cents)}</strong>${chevron}</span>
  <span class="bar-track" aria-hidden="true"><span style="width:${percent}%"></span></span>
 </button>`;
}

export function salesOverview(sales,period=salesPeriod(),today=shopDay()){
 const metrics=salesMetrics(sales,period);
 const progress=monthlyProgress(sales,period,today);
 // Both bars share a dollar scale. Payments can be larger than sales in the same period.
 const scale=Math.max(metrics.sold.cents,metrics.received.cents,period.mode==='month'&&progress?progress.goal:0);
 const secondary=['quoted','deposits','due'].map(key=>{
  const m=metrics[key];
  return `<button type="button" class="overview-metric" data-sales-metric="${key}" aria-haspopup="dialog">
   <span>${m.label}${chevron}</span><strong>${money(m.cents)}</strong><small>${m.summary}</small>
  </button>`;
 }).join('');
 const pending=sales.orders.filter(o=>!o.financials.confirmed&&period.includes(shopDay(o.createdAt))).length;
 return `<section class="sales-overview" aria-labelledby="overview-heading">
  ${periodControls(period)}
  <div class="overview-card">
   <div class="overview-top">
    <div class="overview-bars">${powerBar('sold',metrics.sold,scale)}${powerBar('received',metrics.received,scale)}</div>
    ${goalPanel(progress)}
   </div>
   <div class="overview-grid">${secondary}</div>
  </div>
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
