import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {progressTarget} from '../public/shop-progress.js';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import schema from '../source/account-schema.json' with {type:'json'};
import {accountStore} from '../account-store.mjs';
import {createAccountAuth} from '../account-auth.mjs';
import {accountShopHandler} from '../account-api.mjs';
import {emptyWorkshop} from '../shop-store.mjs';
import {calculationHandler} from '../netlify/functions/api.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const SA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',SB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const secret='test-only-session-secret-at-least-thirty-two-characters',code='test-only-invitation-code';
const token=sid=>'verified.'+Buffer.from(JSON.stringify({session_id:sid})).toString('base64url')+'.test';
const contact={firstName:'Private',lastName:'Customer',address:'123 Example St',phone:'555-0100',email:'private@example.invalid',notes:'Account A only'};
const opening={id:'opening-a',name:'Private opening',width:36,height:59.5,quantity:2,left:1,right:1,louver:4,frame:'TR',sides:'4W',mount:'I',sizeMethod:'S',color:'W',tilt:'Back',stile:'Flat',divider:0,notes:''};
async function fixture(t,{recoveryError=null}={}){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA vault;
 CREATE TABLE auth.users (id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz);
 CREATE TABLE auth.sessions (id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
 CREATE TABLE vault.decrypted_secrets(name text PRIMARY KEY,decrypted_secret text);
 CREATE TABLE public.cutsheet_workshop(id text PRIMARY KEY,data jsonb);
 GRANT ALL ON public.cutsheet_workshop TO anon,authenticated;
 `);
 await db.query('INSERT INTO public.cutsheet_workshop VALUES ($1,$2)',['main',{...emptyWorkshop(),contacts:{legacy:{name:'Preserved legacy record'}}}]);
 const pool={query:(sql,args)=>sql===schema.sql?db.exec(sql):db.query(sql,args),connect:async()=>({query:(sql,args)=>sql===schema.sql?db.exec(sql):db.query(sql,args),release(){}})};
 const store=accountStore(pool);await store.init();
 await db.query('INSERT INTO vault.decrypted_secrets VALUES ($1,$2),($3,$4)',['CUTSHEET_SIGNUP_ACCESS_CODE',code,'CUTSHEET_SUPABASE_PUBLISHABLE_KEY','test-public-key']);
 const users={};for(const [id,sid,email]of [[A,SA,'a@example.invalid'],[B,SB,'b@example.invalid']]){
  await db.query('INSERT INTO auth.users VALUES ($1,$2,now())',[id,email]);await db.query('INSERT INTO auth.sessions VALUES ($1,$2)',[sid,id]);
  users[token(sid)]={id,email,email_confirmed_at:new Date().toISOString(),is_anonymous:false};
 }
 const calls=[];const clientFactory=()=>({auth:{
  getUser:async tok=>({data:{user:users[tok]},error:users[tok]?null:{message:'Invalid token'}}),
  signInWithPassword:async data=>{calls.push(['login',data.email]);const pair=Object.entries(users).find(([,u])=>u.email===data.email);return pair&&data.password==='valid-password-123'?{data:{session:{access_token:pair[0],refresh_token:'refresh-'+pair[1].id}}}:{data:{},error:{}};},
  signUp:async data=>{calls.push(['signup',data.email]);return {data:{user:{id:A},session:null}};},
  refreshSession:async()=>({data:{},error:{message:'Expired'}}),
  setSession:async()=>({data:{},error:null}),signOut:async()=>({error:null}),
  resetPasswordForEmail:async()=>({error:recoveryError}),updateUser:async()=>({error:null})
 }});
 const auth=createAccountAuth({store,env:{CUTSHEET_SESSION_SECRET:secret},clientFactory,settingsFetch:async()=>({ok:true,json:async()=>({external:{email:true},mailer_autoconfirm:false})})});
 const api=accountShopHandler({store,auth,secret,shopOwnerEmail:'a@example.invalid'});
 const req=(action,data,id=A,extra={})=>new Request('https://example.test/api/shop/'+action,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'content-type':'application/json'}),...(id?{cookie:'__Host-cutsheet-access='+token(id===A?SA:SB),'x-cutsheet-account':id}:{}),...extra},...(data===undefined?{}:{body:JSON.stringify(data)})});
 const run=async(action,data,id=A,extra={})=>{const response=await api.handler(req(action,data,id,extra));return {status:response.status,value:await response.json(),response};};
 const enroll=async id=>{const user=users[token(id===A?SA:SB)];await store.approveEmail(user.email);assert.equal(await store.enroll(user),true);};
 return {db,store,auth,api,calls,req,run,enroll,users};
}

test('database RLS isolates users even with another owner ID; anonymous access and legacy access are denied',async t=>{
 const {db,store,enroll}=await fixture(t);await enroll(A);await enroll(B);
 await store.workspace(A).transaction(s=>{s.contacts={one:contact};});await store.workspace(B).transaction(s=>{s.contacts={};});
 await db.query('BEGIN');await db.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:B})]);await db.query('SET LOCAL ROLE cutsheet_app');
 assert.deepEqual((await db.query('SELECT owner_id FROM cutsheet_private.workspaces')).rows.map(r=>r.owner_id),[B]);
 assert.equal((await db.query('SELECT data FROM cutsheet_private.workspaces WHERE owner_id=$1',[A])).rows.length,0);
 assert.equal((await db.query('UPDATE cutsheet_private.workspaces SET data=$2 WHERE owner_id=$1',[A,{}])).affectedRows,0);
 await assert.rejects(db.query('UPDATE cutsheet_private.workspaces SET owner_id=$1 WHERE owner_id=$2',[A,B]),/row-level security/);await db.query('ROLLBACK');
 for(const role of ['anon','authenticated']){await db.query('BEGIN');await db.exec('SET LOCAL ROLE '+role);await assert.rejects(db.query('SELECT * FROM cutsheet_private.workspaces'),/permission denied/);await db.query('ROLLBACK');await db.query('BEGIN');await db.exec('SET LOCAL ROLE '+role);await assert.rejects(db.query('SELECT * FROM public.cutsheet_workshop'),/permission denied/);await db.query('ROLLBACK');}
 assert.equal((await db.query('SELECT data FROM public.cutsheet_workshop')).rows[0].data.contacts.legacy.name,'Preserved legacy record');
 assert.equal((await store.workspace(A).transaction(s=>s.contacts.one)).phone,contact.phone);
});

test('account endpoints isolate contact records, jobs, PDFs and writes; legacy cookies and public mode cannot bypass login',async t=>{
 const f=await fixture(t);await f.enroll(A);await f.enroll(B);
 assert.equal((await f.run('contact-save',{id:'customer-a',version:0,fields:contact})).status,200);
 assert.equal((await f.run('sales',undefined,B)).value.contacts.length,0);
 assert.equal((await f.run('workspace-backup')).value.data.contacts['customer-a'].email,contact.email);
 assert.equal((await f.run('workspace-backup',undefined,B)).value.data.contacts?.['customer-a'],undefined);
 assert.equal((await f.run('workspace-backup',undefined,null)).status,401);
 assert.equal((await f.run('company-save',{version:0,fields:{name:'Account A Company',terms:'Account A terms'}})).status,200);
 assert.equal((await f.run('company-get',undefined,B)).value.company.name,'');
 assert.equal((await f.run('company-save',{version:1,ownerId:A,fields:{name:'Overwrite A'}},B)).status,409);
 assert.equal((await f.run('sales-goal-save',{version:0,amountCents:8500000})).status,200);
 assert.equal((await f.run('sales',undefined,B)).value.salesGoal.amountCents,null);
 assert.equal((await f.run('sales-goal-save',{version:1,amountCents:100,ownerId:A},B)).status,409);
 assert.equal((await f.run('sales')).value.salesGoal.amountCents,8500000);
 assert.equal((await f.run('company-get')).value.company.name,'Account A Company');
 assert.equal((await f.run('company-get',undefined,null)).status,401);
 assert.equal((await f.run('sales-get',{kind:'contact',id:'customer-a'},B)).status,404);
 assert.equal((await f.run('contact-save',{id:'customer-a',version:1,fields:{...contact,phone:'attacker'}},B)).status,409);
 assert.equal((await f.run('publish',{job:{id:'job-a',name:'Private job',number:'A-001',openings:[opening],notes:''}})).status,200);
 assert.equal((await f.run('jobs',undefined,B)).value.jobs.length,0);
 for(const action of ['job-get','job-pdf'])assert.equal((await f.run(action,{id:'job-a'},B)).status,404);
 assert.equal((await f.run('line',{id:'job-a',version:2,lineId:'opening-a-0',status:'cut'},B)).status,404);
 for(const action of ['sales','jobs','workspace','dashboard'])assert.equal((await f.run(action,undefined,null,{cookie:'cutsheet_owner=old; cutsheet_shop=old'})).status,401);
 assert.equal((await f.run('session',undefined,null)).value.role,null);
 assert.equal((await f.run('sales',undefined,A,{'x-cutsheet-account':B})).status,409);
 const denied=await f.api.protect(new Request('https://example.test/api/info'),calculationHandler);assert.equal(denied.status,401);
});

test('delete and restore stay inside the authenticated owner workspace for contacts, quotes and orders',async t=>{
 const f=await fixture(t);await f.enroll(A);await f.enroll(B);
 await f.run('contact-save',{id:'customer-a',version:0,fields:contact});
 await f.run('pricing-save',{version:0,rateCents:2500,minimumAreaHundredths:0});
 let q=(await f.run('quote-create',{id:'quote-a',contactId:'customer-a'})).value.quote;
 q=(await f.run('quote-save',{id:q.id,version:q.version,fields:{openings:[opening]}})).value.quote;
 const order=(await f.run('quote-convert',{id:q.id,version:q.version})).value.order;
 for(const [kind,id]of [['contact','customer-a'],['quote','quote-a'],['order',order.id]]){
  const detail=(await f.run('sales-get',{kind,id})).value,record=detail.record||detail.contact;
  assert.equal((await f.run('sales-delete',{kind,id,version:record.version,ownerId:A},B)).status,404);
  assert.equal((await f.run('sales-delete',{kind,id,version:record.version})).status,200);
  const deleted=(await f.run('sales')).value.deleted[kind+'s'].find(r=>r.id===id);
  assert.equal((await f.run('sales',undefined,B)).value.deleted[kind+'s'].length,0);
  assert.equal((await f.run('sales-restore',{kind,id,version:deleted.version,ownerId:A},B)).status,404);
  assert.equal((await f.run('sales-get',{kind,id})).status,410);
  assert.equal((await f.run('sales-restore',{kind,id,version:deleted.version})).status,200);
  assert.equal((await f.run('sales-get',{kind,id})).status,200);
 }
});

test('production removal and recovery stay inside the authenticated owner workspace',async t=>{
 const f=await fixture(t);await f.enroll(A);await f.enroll(B);
 const published=await f.run('publish',{job:{id:'job-a',name:'Private job',number:'A-001',openings:[opening],notes:''}});
 const job=published.value.job;
 assert.equal((await f.run('production-remove',{id:job.id,version:job.version,ownerId:A},B)).status,404);
 assert.equal((await f.run('production-remove',{id:job.id,version:job.version})).status,200);
 const board=(await f.run('dashboard')).value;assert.equal(board.jobs.length,0);assert.equal(board.removedJobs.length,1);
 assert.equal((await f.run('dashboard',undefined,B)).value.removedJobs.length,0);
 assert.equal((await f.run('production-restore',{id:job.id,version:board.removedJobs[0].version,ownerId:A},B)).status,404);
 assert.equal((await f.run('production-restore',{id:job.id,version:board.removedJobs[0].version})).status,200);
 assert.equal((await f.run('jobs')).value.jobs.length,1);
});

test('signup needs the secret; direct Auth users, unconfirmed users and revoked sessions cannot enroll',async t=>{
 const f=await fixture(t);
 const request=(action,data)=>new Request('https://example.test/api/auth/'+action,{method:'POST',headers:{'Content-Type':'application/json',origin:'https://example.test'},body:JSON.stringify(data)});
 const signup=accessCode=>f.auth.handle(request('signup',{email:'a@example.invalid',password:'valid-password-123',accessCode}));
 assert.equal((await signup('wrong')).status,403);assert.equal(f.calls.length,0);
 assert.equal((await f.run('sales')).status,401); // A valid Supabase token alone is insufficient.
 const response=await signup(code);assert.equal(response.status,200);assert.equal((await response.json()).confirmationRequired,true);
 const a=f.users[token(SA)];a.email_confirmed_at=null;assert.equal((await f.run('sales')).status,401);a.email_confirmed_at=new Date().toISOString();
 assert.equal((await f.run('sales')).status,200);
 const login=await f.auth.handle(request('login',{email:a.email,password:'valid-password-123'}));assert.equal(login.status,200);
 for(const value of login.headers.getSetCookie())assert.match(value,/HttpOnly; Secure; SameSite=Strict/);
 assert.equal((await login.json()).access_token,undefined);
 await f.db.query('DELETE FROM auth.sessions WHERE id=$1',[SA]);assert.equal((await f.run('sales')).status,401);
 assert.equal((await f.run('sales',undefined,B)).status,401);
 assert.equal((await f.auth.handle(new Request('https://example.test/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json',origin:'https://evil.test'},body:'{}'}))).status,403);
});

test('paired shop iPads stay within the account that issued their code and can be revoked',async t=>{
 const f=await fixture(t);await f.enroll(A);await f.enroll(B);
 const pairing=await f.run('pairing',{name:'Account A iPad'});assert.equal(pairing.status,200);
 const paired=await f.run('pair',{code:pairing.value.code},null);assert.equal(paired.status,200);
 const cookie=paired.response.headers.getSetCookie().find(c=>c.startsWith('__Host-cutsheet-device=')&&!c.startsWith('__Host-cutsheet-device=;')).split(';')[0];
 const own={'cookie':cookie,'x-cutsheet-account':A};
 assert.equal((await f.run('publish',{job:{id:'worker-job',name:'Private Customer',number:'O-001',notes:'Pack separately',openings:[{...opening,customerEmail:'private@example.invalid',customerPhone:'555-0100',pricing:{unitPrice:1234}}]}})).status,200);
 assert.equal((await f.run('session',undefined,null,own)).value.ownerId,A);
 const list=await f.run('jobs',undefined,null,own);assert.equal(list.status,200);
 const event={eventId:randomUUID(),action:'line',payload:{id:'worker-job',lineId:'opening-a-0',status:'cut'},base:progressTarget(list.value.jobs[0],'line',{lineId:'opening-a-0'}),revision:1,createdAt:Date.now()};
 for(let retry=0;retry<2;retry++){const ack=await f.run('sync',event,null,own);assert.equal(ack.status,200);for(const value of ['Private Customer','private@example.invalid','unitPrice'])assert.ok(!JSON.stringify(ack.value).includes(value));}
 assert.equal((await f.run('heartbeat',{pendingUpdates:2},null,own)).status,200);
 const heartbeatBoard=await f.run('dashboard');assert.equal(heartbeatBoard.value.devices[0].pendingUpdates,2);assert.ok(heartbeatBoard.value.devices[0].lastSeenAt);
 const forbidden=await f.api.protect(f.req('backup',undefined,null,own),()=>new Response('private backup'));assert.equal(forbidden.status,401);

 for(const privateValue of ['Private Customer','private@example.invalid','555-0100','unitPrice','a@example.invalid'])assert.ok(!JSON.stringify(list.value).includes(privateValue));
 for(const action of ['sales','workspace','company-get','dashboard','workspace-backup'])assert.equal((await f.run(action,undefined,null,own)).status,403);
 for(const [action,data]of [['sales-get',{kind:'order',id:'worker-job'}],['sales-document',{kind:'order',id:'worker-job'}],['order-pdf',{id:'worker-job'}],['pairing',{name:'Forbidden'}],['revoke',{deviceId:'Forbidden'}]])assert.equal((await f.run(action,data,null,own)).status,403);
 const workerPDF=await f.api.handler(f.req('job-pdf',{id:'worker-job'},null,own));assert.equal(workerPDF.status,200);assert.equal(workerPDF.headers.get('content-type'),'application/pdf');
 assert.equal((await f.run('jobs',undefined,null,{...own,'x-cutsheet-account':B})).status,409);
 assert.equal((await f.run('jobs',undefined,null,{...own,cookie:cookie+'tampered'})).status,401);
 const board=await f.run('dashboard');await f.run('revoke',{deviceId:board.value.devices[0].id});
 assert.equal((await f.run('jobs',undefined,null,own)).status,401);
});

test('deployed SQL is exactly the reviewed migration',async()=>{
 assert.equal(schema.sql,await readFile(new URL('../supabase/migrations/20261019125949_account_workspaces.sql',import.meta.url),'utf8'));
});

test('reusable shop code stays in the configured account, hides private data, and rotation revokes old logins',async t=>{
 const f=await fixture(t);await f.enroll(A);await f.enroll(B);
 const codeA='test only shared code A',codeB='test only shared code B';
 for(const [id,code]of [[A,codeA],[B,codeB]])assert.equal((await f.run('shop-access-save',{code,confirmCode:code},id)).status,200);
 await f.run('publish',{job:{id:'shared-worker-job',name:'Private Customer',number:'A-001',openings:[opening]}});
 await f.run('publish',{job:{id:'other-worker-job',name:'Other Customer',number:'B-001',openings:[opening]}},B);
 assert.equal((await f.run('shop-login',{code:codeB,ownerId:B,email:'b@example.invalid'},null)).status,401);
 const sessions=[];
 for(let i=0;i<2;i++){
  const login=await f.run('shop-login',{code:codeA,ownerId:B,email:'b@example.invalid'},null);
  assert.equal(login.status,200);assert.deepEqual(login.value,{ok:true});
  const header=login.response.headers.getSetCookie().find(c=>c.startsWith('__Host-cutsheet-device=')&&!c.startsWith('__Host-cutsheet-device=;'));
  assert.match(header,/HttpOnly; Secure; SameSite=Strict; Max-Age=15552000/);
  const headers={cookie:header.split(';')[0],'x-cutsheet-account':A};sessions.push(headers);
  const session=(await f.run('session',undefined,null,headers)).value;assert.equal(session.role,'shop');assert.equal(session.ownerId,A);
  const jobs=(await f.run('jobs',undefined,null,headers)).value;
  assert.deepEqual(jobs.jobs.map(j=>j.id),['shared-worker-job']);
  for(const value of ['Private Customer','Other Customer','shopAccess',codeA,'salt','hash'])assert.ok(!JSON.stringify(jobs).includes(value));
  for(const action of ['sales','company-get','workspace','workspace-backup','dashboard'])assert.equal((await f.run(action,undefined,null,headers)).status,403);
  assert.equal((await f.run('shop-access-save',{code:codeB,confirmCode:codeB},null,headers)).status,403);
  assert.equal((await f.run('jobs',undefined,null,{...headers,'x-cutsheet-account':B})).status,409);
  assert.equal((await f.run('jobs',undefined,null,{...headers,cookie:headers.cookie+'tampered'})).status,401);
 }
 assert.notEqual(sessions[0].cookie,sessions[1].cookie);
 const board=(await f.run('dashboard')).value;
 assert.equal(board.shopAccess.enabled,true);assert.deepEqual(Object.keys(board.shopAccess).sort(),['enabled','updatedAt']);
 assert.equal((await f.run('workspace-backup')).value.data.shopAccess,undefined);
 const stored=await f.store.workspace(A).transaction(s=>s.shopAccess,{readOnly:true});
 assert.ok(stored.hash&&stored.salt);assert.ok(!JSON.stringify(stored).includes(codeA));
 const next='replacement test only code';await f.run('shop-access-save',{code:next,confirmCode:next});
 for(const headers of sessions)assert.equal((await f.run('jobs',undefined,null,headers)).status,401);
 assert.equal((await f.run('shop-login',{code:codeA},null)).status,401);
 assert.equal((await f.run('shop-login',{code:next},null)).status,200);
 await f.db.query('UPDATE cutsheet_private.accounts SET disabled=true WHERE user_id=$1',[A]);
 assert.equal((await f.run('shop-login',{code:next},null)).status,401);
});


test('password-recovery delivery failures never claim an email was sent',async t=>{
 const f=await fixture(t,{recoveryError:{code:'email_address_not_authorized'}});
 const response=await f.auth.handle(new Request('https://example.test/api/auth/recover',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'a@example.invalid'})}));
 assert.equal(response.status,503);assert.match((await response.json()).error,/email is unavailable/);
});

test('read-only snapshots preserve database timestamps and do not create workspaces',async t=>{
 const f=await fixture(t);await f.enroll(A);await f.enroll(B);
 await f.store.workspace(A).transaction(s=>{s.contacts={one:contact};});
 const before=(await f.db.query('SELECT updated_at FROM cutsheet_private.workspaces WHERE owner_id=$1',[A])).rows[0].updated_at;
 assert.equal((await f.store.workspace(A).transaction(s=>s.contacts.one,{readOnly:true})).phone,contact.phone);
 await f.store.workspace(B).transaction(s=>s,{readOnly:true});
 const rows=(await f.db.query('SELECT owner_id,updated_at FROM cutsheet_private.workspaces')).rows;
 assert.equal(rows.length,1);assert.equal(+new Date(rows[0].updated_at),+new Date(before));
 const response=await f.api.protect(f.req('backup'),(_request,identity)=>new Response(identity.ownerId));assert.equal(await response.text(),A);
});
