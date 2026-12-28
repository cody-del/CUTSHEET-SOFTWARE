// Integer cents only. Accepted totals and receipts never change quoted line prices.
// Home needs dates and amounts, but no payment notes, methods or IDs.
export function orderActivity(order){
 const finance=order.finance;
 if(!finance?.confirmedAt)return null;
 const payments=finance.payments?.filter(p=>!p.voidedAt&&p.amountCents>0)||[];
 const byDay=new Map();
 for(const p of payments)byDay.set(p.receivedOn,(byDay.get(p.receivedOn)||0)+p.amountCents);
 // Determine the deposit before filtering to a month so later installments never count again.
 const first=payments[0],deposit=first&&first.amountCents<finance.saleTotalCents?first:null;
 return {confirmedAt:finance.confirmedAt,depositCents:deposit?.amountCents||0,depositOn:deposit?.receivedOn||null,receipts:[...byDay]};
}
export function orderFinancials(order,quotedTotal=0){
 const confirmed=!!order.finance?.confirmedAt,saleTotalCents=confirmed?order.finance.saleTotalCents:quotedTotal;
 const paidCents=(order.finance?.payments||[]).filter(p=>!p.voidedAt).reduce((sum,p)=>sum+p.amountCents,0);
 return {confirmed,saleTotalCents,paidCents,balanceCents:saleTotalCents-paidCents,paymentStatus:!confirmed?'Needs pricing':paidCents===saleTotalCents?'Paid':paidCents?'Partially paid':'Unpaid'};
}
export function salesFinancials(orders){
 return orders.reduce((sum,o)=>{const f=o.financials;if(!f?.confirmed){sum.needsPricing++;return sum;}sum.soldCents+=f.saleTotalCents;sum.receivedCents+=f.paidCents;sum.balanceCents+=f.balanceCents;return sum;},{soldCents:0,receivedCents:0,balanceCents:0,needsPricing:0});
}
