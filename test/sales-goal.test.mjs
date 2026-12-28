import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSalesGoal,monthlyProgress,salesPeriod,salesOverview} from '../public/home-sales.js';
import {createShopService} from '../shop-service.mjs';
import {emptyWorkshop} from '../shop-store.mjs';
import {readWorkspaceBackup} from '../workspace-backup.mjs';

test('monthly goal accepts dollar amounts in whole dollars or cents without rounding or guessing',()=>{
 for(const [input,cents] of [['25000',2500000],[' $25,000.50 ',2500050],['0.01',1],['100.5',10050],['100,000,000',10000000000]])assert.equal(parseSalesGoal(input),cents);
 for(const value of ['',' ','0','-5','1.111','20,00','3e6','3000k','100000000.01','NaN'])assert.equal(parseSalesGoal(value),null);
});

test('goal settings survive reload and backup, reject stale edits and can be cleared',async()=>{
 const state=emptyWorkshop();
 const service=()=>createShopService({local:true,store:{transaction:fn=>fn(state)}});
 const save=(amountCents,version)=>service().run('sales-goal-save',{amountCents,version});
 const sales=()=>service().run('sales');
 const before=await sales();
 assert.deepEqual(before.salesGoal,{amountCents:null,version:0});
 for(const invalid of [0,-1,0.5,'100',undefined,10000000001])await assert.rejects(save(invalid,0),e=>e.status===400);
 const {salesGoal}=await save(3000000,0);
 assert.equal(salesGoal.version,1);
 await assert.rejects(save(2000000,0),e=>e.status===409);
 assert.deepEqual((await sales()).salesGoal,salesGoal);
 const backup=await service().run('workspace-backup');
 assert.deepEqual(readWorkspaceBackup(backup).salesGoal,salesGoal);
 assert.equal((await save(950000,1)).salesGoal.amountCents,950000);
 await save(null,2);
 assert.deepEqual(await sales(),{...before,salesGoal:{amountCents:null,version:3,updatedAt:state.salesGoal.updatedAt}});
});

const day='2026-03-08';
const sale=(iso,cents,confirmed=true,paid=0)=>({
 financials:{confirmed,saleTotalCents:cents,balanceCents:cents-paid},squareFeet:100,
 activity:{confirmedAt:Date.parse(iso),depositCents:0,receipts:paid?[[day,paid]]:[]}
});
test('goal always tracks the Eastern calendar month and only confirmed sales, even in rolling or all-time view',()=>{
 const sales={salesGoal:{amountCents:100000},orders:[
  sale('2026-03-01T04:59:59Z',150000),
  sale('2026-03-01T05:00:00Z',99999,true,70000),
  sale('2026-03-02T10:00:00Z',30000,false)
 ]};
 for(const key of ['30d','all','2026-03']){
  const progress=monthlyProgress(sales,salesPeriod(key,day),day);
  assert.deepEqual(progress,{month:'2026-03',sold:99999,goal:100000,percent:99,remaining:1});
 }
 const feb=salesPeriod('2026-02',day);
 assert.equal(monthlyProgress(sales,feb,day).percent,150);
 assert.match(salesOverview({...sales,quotes:[]},feb,day),/\$500 over goal/);
 sales.orders.push(sale('2026-03-02T05:00:00Z',1));
 assert.match(salesOverview({...sales,quotes:[]},salesPeriod('30d',day),day),/Goal reached/);
 assert.equal(monthlyProgress({orders:[]},feb,day),null);
});

test('comparison bars share a scale even for a month with only receipts, and both stay empty without activity',()=>{
 const period=salesPeriod('2026-03',day);
 const markup=orders=>salesOverview({orders,quotes:[]},period,day);
 const widths=html=>Array.from(html.matchAll(/style="width:([0-9.]+)%"/g),m=>Number(m[1]));
 assert.deepEqual(widths(markup([])),[0,0]);
 assert.deepEqual(widths(markup([sale('2026-01-01',60000,true,30000)])),[0,100]);
 assert.deepEqual(widths(markup([sale('2026-03-04',50000,true,15000)])),[100,30]);
 assert.doesNotMatch(markup([]),/NaN|Infinity|undefined/);
});
