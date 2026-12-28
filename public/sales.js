import {isOrderCompleted,activeOrders} from './order-lifecycle.js';
import {isSliding,slidingCode,slidingName} from './sliding.js';
import {EWF_ID,ewfDetails,ewfMeasurement} from './elegant.js';
import {BROADLEAF_ID,broadleafDetails} from './broadleaf.js';
import {createAutosave} from './autosave.js';
import {accountFetch} from './account-storage.js';
import './auth-guard.js';
import {financialMetrics,paymentFields,orderConfirmationLabel,orderPaymentPage,orderPaymentHistory,orderActionsSection} from './order-ui.js';
import {workspaceNav,backLink,rememberReturn,remember,sessionValue,keepScroll,restoreScroll,installNavigationGuard,guardedNavigation,navigateState} from './workspace-nav.js';
import {quoteBuilderURL} from './quote-product.js';
import {PRODUCTS,productId,productName,lineProduct,isManufacturingLine,hasManufacturingLines,manufacturingOpenings,quoteProductNames} from './products.js';
import {contactAddressFields} from './contact-address.js';
import {productionStages} from './shop-state.js';
import {shopRequest,cachedShop,warmWorkspace} from './shop-client.js';
import {startWorkspaceSync,sameSnapshot} from './workspace-sync.js';
import {loadLogo} from './branding.js';
import {drawingSVG} from './layouts.js';
import {frameDescription} from './frames.js';
const $=s=>document.querySelector(s),h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>n===null||n===undefined?'Not priced':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n===0?0:n/100);
const name=c=>[c.firstName,c.lastName].filter(Boolean).join(' '),date=n=>new Date(n).toLocaleDateString('en-US'),status=s=>productionStages.find(stage=>stage.key===s)?.label||({'draft':'Draft','ready':'Ready','ordered':'Ordered','in-production':'In production','removed':'Removed from production','completed':'Completed'}[s]||s);
let modalDirty=false,modalSave=null,confirmationId=crypto.randomUUID(),initialPaymentId=crypto.randomUUID();
let session=null,all={contacts:[],quotes:[],orders:[],pricing:{}},detail=null,error='',search='',busy=false,dirty=false,routeSerial=0,pricingProduct='shuttersmart';
const route=()=>{const [kind='contacts',id]=location.hash.slice(1).split('?')[0].split('/');return {kind:kind||'contacts',id};};
let quoteSaveMessage='Saved';
const quoteAutosave=createAutosave({write:()=>writeQuote(),onState:state=>{
 if(!$('#quote-form'))return;
 dirty=state.dirty;quoteSaveMessage=state.error?'Not saved — '+state.error.message:state.saving||state.dirty?'Saving…':'Saved';
 document.querySelectorAll('[data-quote-save-status]').forEach(el=>{el.textContent=quoteSaveMessage;el.classList.toggle('save-failed',!!state.error);});
 const sidebar=$('#save-state');if(sidebar)sidebar.textContent=quoteSaveMessage;
}});
const heading=(title,subtitle='',actions='')=>`<div class="page-heading"><div><h1>${h(title)}</h1>${subtitle?`<p class="subheading">${h(subtitle)}</p>`:''}</div><div class="btn-row">${actions}</div></div>`;
const button=(title,action,primary=false,disabled=false)=>`<button ${disabled?'disabled':''} type="button" class="btn ${primary?'primary':''}" data-action="${action}">${title}</button>`;
const badge=s=>`<span class="sales-status">${h(status(s))}</span>`;
function toast(s){$('#toast').textContent=s;$('#toast').classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').classList.remove('show'),4500);}
function field(id,label,value='',type='text',wide=false,extra=''){return `<div class="field ${wide?'wide':''}"><label for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" value="${h(value)}" ${extra}></div>`;}
function section(){const kind=route().kind;return kind==='pricing'?'settings':kind==='contact'?'contacts':kind==='quote'||kind==='builder'?'quotes':kind==='order'?'orders':kind;}
function header(){return workspaceNav(section(),session?.local?'Local preview':'Shared workspace');}
function navigation(){return route().kind==='pricing'?'<a class="workspace-back" href="/settings.html">← Settings</a>':'';}
function access(){if(!session)return '<p class="subheading">Connecting…</p>';if(!session.configured)return '<div class="sales-empty">Connect shared storage to use contacts and quotes.</div>';if(session.role==='shop')return '<div class="sales-empty">Contacts, pricing, and quotes require owner access. Use your owner browser to continue.</div>';return `<section class="sales-access"><div class="eyebrow">PRIVATE OWNER ACCESS</div><h1>Contacts & quotes</h1><p class="subheading">Sign in to manage customers, pricing, and orders.</p><form id="login-form">${field('password','Owner password','','password',false,'required autocomplete="current-password"')}<p class="field-error" id="login-error"></p><button class="btn primary">Sign in</button></form></section>`;}
function render(){const {kind}=route();document.title=({contacts:'Contacts',contact:detail?.contact?name(detail.contact):'Contact',quotes:'Quotes',quote:detail?.record?.number||'Quote',orders:'Orders',order:detail?.record?.number||'Order',pricing:'Product pricing',builder:'Quote'}[kind]||'Contacts')+' · Cut Sheets';$('#sales').innerHTML=header()+`<main class="content sales-content" id="main-content">${error?`<div class="error-box" role="alert">${h(error)} ${button('Reload','reload')}</div>`:''}${session?.role==='owner'?navigation()+(detail&&['contact','quote','order','builder'].includes(kind)?kind==='contact'?contactPage():kind==='builder'?builderPage():kind==='order'?detail.financials?.confirmed?orderPage():orderPaymentPage(detail,field,orderMoreOptions(detail.record)):quotePage(kind):['contact','quote','order','builder'].includes(kind)?'<p class="subheading">Loading record…</p>':kind==='pricing'?pricingPage():listPage(kind)):access()}</main>`;bind();}
const deletedView=()=>new URLSearchParams(location.hash.split('?')[1]||'').get('deleted')==='1';
function deleteButton(kind,record,full=false){return `<button type="button" class="${full?'btn':'text-btn'} record-delete" data-delete-kind="${kind}" data-record-id="${h(record.id)}" aria-label="Delete ${kind} ${h(kind==='contact'?name(record):record.number)}">Delete${full?' '+kind:''}</button>`;}
function listResults(kind){if(error)return '<p class="sales-empty">The records could not be loaded. Select Reload above to try again.</p>';return deletedView()?deletedRows(kind):kind==='contacts'?contactRows():recordRows(filteredRecords(kind),kind==='orders'?'order':'quote');}
const removedView=kind=>kind==='contacts'&&deletedView()&&new URLSearchParams(location.hash.split('?')[1]).get('removed')==='1';
function deletedHelp(kind){
 if(kind!=='contacts')return 'Deleted records stay here until you restore them.';
 if(removedView(kind))return '<a href="#contacts?deleted=1">← Back to Deleted</a> · Removed contacts';
 return 'Restore a contact to make it active again.'+(all.archivedContacts?.length?' <a href="#contacts?deleted=1&removed=1">View removed contacts</a>':'');
}
function deletedRows(kind){
 const removed=removedView(kind);
 const records=((removed?all.archivedContacts:all.deleted?.[kind])||[]).filter(r=>[r.name,r.number].join(' ').toLowerCase().includes(search.toLowerCase()));
 if(!records.length)return `<div class="sales-empty">${search?'No matching records.':removed?'No removed contacts.':'No deleted '+h(kind)+'.'}</div>`;
 function actions(r){
  const id=h(r.id),label=h(r.number||r.name);
  if(removed)return `<button type="button" class="btn" data-unarchive-contact="${id}" aria-label="Return ${label} to Deleted">Return to Deleted</button>`;
  const restore=`<button type="button" class="btn" data-restore-kind="${kind.slice(0,-1)}" data-record-id="${id}" aria-label="Restore ${label}">Restore</button>`;
  return kind==='contacts'?restore+` <button type="button" class="text-btn record-delete" data-archive-contact="${id}" aria-label="Remove ${label} from Deleted">Remove</button>`:restore;
 }
 const rows=records.sort((a,b)=>b.deletedAt-a.deletedAt).map(r=>`<tr><td><strong>${h([r.number,r.name].filter(Boolean).join(' · '))}</strong></td><td>${date(r.deletedAt)}</td><td class="record-actions">${actions(r)}</td></tr>`).join('');
 return `<div class="sales-table"><table><thead><tr><th>${h(kind.toUpperCase())}</th><th>DELETED</th><th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function listPage(kind){
 const deleted=deletedView(),title=kind==='contacts'?'Contacts':kind==='orders'?'Orders':'Quotes';
 const tabs=`<nav class="record-tabs" aria-label="${title} view"><a href="#${kind}" ${!deleted?'aria-current="page"':''}>Active</a><a href="#${kind}?deleted=1" ${deleted?'aria-current="page"':''}>Deleted${all.deleted?.[kind]?.length?' ('+all.deleted[kind].length+')':''}</a></nav>`;
 return heading(title,'',kind==='contacts'?button('New contact','new-contact',true):button('Create Quote','new-quote',true))+tabs+(deleted?`<p class="field-help deleted-help">${deletedHelp(kind)}</p>`:kind==='orders'?'<p class="field-help deleted-help">Completed orders are saved under each customer in <a href="#contacts">Contacts</a>.</p>'+financialMetrics(all.financials||{}):'')+`<div class="workspace-toolbar"><input id="sales-search" aria-label="Search ${kind}" placeholder="Search ${kind}…" value="${h(search)}"></div><div id="list-results">${listResults(kind)}</div>`;
}
function filteredRecords(kind){return (kind==='orders'?activeOrders(all.orders):all.quotes).filter(q=>[q.number,q.name,q.productNames,q.customerName||name(all.contacts.find(c=>c.id===q.contactId)||{})].join(' ').toLowerCase().includes(search.toLowerCase()));}
function contactRows(){const list=all.contacts.filter(c=>[name(c),c.email,c.phone,c.address].join(' ').toLowerCase().includes(search.toLowerCase()));return list.length?`<div class="sales-table"><table><thead><tr><th>CONTACT</th><th>PHONE</th><th>QUOTES</th><th>ORDERS</th><th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${list.map(c=>`<tr><td><a href="#contact/${h(c.id)}">${h(name(c))}</a><small>${h(c.email||c.address||'')}</small></td><td>${h(c.phone||'—')}</td><td>${all.quotes.filter(q=>q.contactId===c.id).length}</td><td>${all.orders.filter(q=>q.contactId===c.id).length}</td><td class="record-actions">${deleteButton('contact',c)}</td></tr>`).join('')}</tbody></table></div>`:`<div class="sales-empty">${search?'No matching contacts.':'Add your first contact to start a quote.'}</div>`;}
function recordRows(records,kind){const contactOrder=kind==='order'&&route().kind==='contact';return records.length?`<div class="sales-table"><table><thead><tr><th>${kind.toUpperCase()}</th><th>STATUS</th>${contactOrder?'':'<th>OPENINGS</th>'}<th class="number">TOTAL</th>${kind==='order'&&!contactOrder?'<th class="number">RECEIVED</th><th class="number">BALANCE</th>':''}<th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${[...records].sort((a,b)=>b.updatedAt-a.updatedAt).map(q=>`<tr><td><a data-record="${h(q.id)}" href="${kind==='quote'&&q.status==='draft'?quoteBuilderURL(q):'#'+kind+'/'+h(q.id)}">${h(q.number)} · ${h(q.name)}</a><small>${h(q.productNames||productName(q))} · ${h(q.customerName||name(all.contacts.find(c=>c.id===q.contactId)||{}))} · ${date(q.createdAt)}</small></td><td>${badge(kind==='order'?(isOrderCompleted(q)?'completed':!q.financials?.confirmed?'Needs pricing':q.released?(q.productionStage==='complete'?'Ready to close':q.productionStage):q.readiness?.status==='not-applicable'?q.financials.paymentStatus:q.readiness?.label||q.status):q.status)}${kind==='order'&&!isOrderCompleted(q)&&q.productionStage&&q.manufacturingOpeningCount<q.openingCount?'<small>ShutterSmart production</small>':''}</td>${contactOrder?'':`<td>${q.openingCount}</td>`}<td class="number">${money(kind==='order'&&q.financials?.confirmed?q.financials.saleTotalCents:q.total)}${q.unpriced?'<small>Pricing incomplete</small>':''}${contactOrder&&q.financials?.confirmed?`<small>Paid ${money(q.financials.paidCents)}<br>Balance ${money(q.financials.balanceCents)}</small>`:''}</td>${kind==='order'&&!contactOrder?`<td class="number">${q.financials?.confirmed?money(q.financials.paidCents):'—'}</td><td class="number">${q.financials?.confirmed?money(q.financials.balanceCents):'—'}</td>`:''}<td class="record-actions">${deleteButton(kind,q)}</td></tr>`).join('')}</tbody></table></div>`:`<div class="sales-empty">${kind==='order'&&route().kind==='orders'?'No active orders. Completed orders are saved under Contacts.':`No ${kind}s yet.${kind==='quote'?' Create a quote to add openings and pricing.':' Convert an accepted quote to create an order.'}`}</div>`;}
function contactPage(){const c=detail.contact;return `<a class="sales-back" href="#contacts">← All contacts</a>`+heading(name(c),'',deleteButton('contact',c,true)+button('Edit contact','edit-contact')+button('Create Quote','contact-quote',true))+`<div class="contact-layout"><aside class="contact-summary"><h2>Contact details</h2><dl>${[['Address',c.address],['Phone',c.phone],['Email',c.email]].map(([label,value])=>`<dt>${label}</dt><dd>${h(value||'Not added')}</dd>`).join('')}</dl></aside><div><section class="sales-section"><div class="sales-section-heading"><h2>Quotes</h2><span>${detail.quotes.length}</span></div>${recordRows(detail.quotes,'quote')}</section><section class="sales-section"><div class="sales-section-heading"><h2>Orders</h2><span>${detail.orders.length}</span></div>${recordRows(detail.orders,'order')}</section><section class="sales-section"><div class="sales-section-heading"><h2>Standalone cut sheets</h2><span>${(detail.cutSheets||[]).length}</span></div>${(detail.cutSheets||[]).map(d=>`<div class="workspace-row"><div><a href="/editor.html?draft=${h(d.id)}"><strong>${h(d.number)} · ${h(d.name)}</strong></a><small>${d.openingCount} opening${d.openingCount===1?'':'s'} · ${h(d.archived?'Archived':d.stage)}</small></div>${d.released?`<a href="/owner.html?job=${h(d.id)}">Digital cut sheets →</a>`:''}</div>`).join('')||'<p class="field-help">Link a standalone cut sheet to this contact when creating the job.</p>'}</section><section class="contact-notes"><div class="sales-section-heading"><h2>Contact notes</h2></div><form id="notes-form"><div class="field"><label for="contact-notes">Private notes</label><textarea id="contact-notes" aria-describedby="contact-notes-help" maxlength="10000" placeholder="Site details, preferences, and conversations…">${h(c.notes)}</textarea></div><p class="field-help" id="contact-notes-help">Private to your team. Not included on proposals or cut sheets.</p><div class="form-actions"><button class="btn">Save notes</button></div></form></section></div></div>`;}
const selectedPricing=()=>all.productPricing?.[pricingProduct]||(pricingProduct==='shuttersmart'?all.pricing:{rateCents:null,minimumAreaHundredths:0,version:0});
const productOptions=(selected,pricing=false)=>PRODUCTS.filter(p=>!pricing||p.id!=='other').map(p=>`<option value="${p.id}" ${p.id===selected?'selected':''}>${h(p.name)}</option>`).join('');
function pricingPage(){if(pricingProduct===EWF_ID)return heading('Product pricing')+`<section class="pricing-panel"><div class="field"><label for="pricing-product">Product</label><select id="pricing-product">${productOptions(pricingProduct,true)}</select></div><p class="field-help">EWF Shades use the April 2026 binder’s suggested retail prices, selected options, and the standard per-shade charge. Select the fabric and measurements in the quote builder. Options without a documented price require a confirmed shade and options price.</p></section>`;const p=selectedPricing();return heading('Product pricing')+`<section class="pricing-panel"><div class="field"><label for="pricing-product">Product</label><select id="pricing-product">${productOptions(pricingProduct,true)}</select></div><p class="subheading">Applies to new line items. Saved quotes keep their existing prices.</p><form id="pricing-form"><div class="fields">${field('rate','Price per square foot ($)',p.rateCents==null?'':(p.rateCents/100).toFixed(2),'number',false,'min="0.01" max="10000" step="0.01" required')}${field('minimum','Minimum billable sq ft per unit',((p.minimumAreaHundredths||0)/100).toFixed(2),'number',false,'min="0" max="1000" step="0.01" required')}</div><details class="pricing-explanation"><summary>How pricing is calculated</summary><p>${pricingProduct===BROADLEAF_ID?'Tip-to-tip width × tip-to-tip height':'Width × height'} ÷ 144 = square feet. The minimum applies per unit. Prices round to cents per unit, then multiply by quantity.</p></details><div class="form-actions"><button class="btn primary">Save pricing</button></div><p class="field-error" id="pricing-error"></p></form></section>`;}
function orderMoreOptions(q){
 return `<details class="order-more"><summary>More options</summary><div class="order-more-actions">${deleteButton('order',q,true)}</div></details>`;
}
function orderPage(){
 const {record:q,contact:c,totals:t,financials:f}=detail;
 const customer=name(c)||q.name,contactDetails=[c.address,c.phone,c.email].filter(Boolean);
 return `<div class="order-page">${isOrderCompleted(q)?`<a class="workspace-back" href="/contacts.html#contact/${h(q.contactId)}">← Customer history</a>`:backLink(q.id,'/contacts.html#orders','Orders')}
 <header class="order-heading"><h1>${h(customer)} <span>· ${h(q.number)}</span></h1>${q.name&&q.name!==customer?`<p class="subheading">${h(q.name)}</p>`:''}<p class="order-meta">${date(q.createdAt)} · ${h(quoteProductNames(q))}</p>${contactDetails.length?`<p class="order-contact">${contactDetails.map(h).join('<br>')}</p>`:''}</header>
 ${orderActionsSection(detail)}
 <section class="order-payments" aria-labelledby="order-payments-heading"><h2 id="order-payments-heading">Payment</h2><dl class="order-totals">${[['Order total',f.saleTotalCents],['Paid',f.paidCents],['Balance due',f.balanceCents]].map(([label,value])=>`<div><dt>${label}</dt><dd>${money(value)}</dd></div>`).join('')}</dl>${orderPaymentHistory(detail)}${f.balanceCents>0?`<div class="form-actions">${button('Record payment','payment')}</div>`:'<p class="order-paid">Paid in full</p>'}</section>
 <section class="order-openings" aria-labelledby="order-details-heading"><div class="sales-section-heading"><h2 id="order-details-heading">Customer order details</h2><span class="subheading">${q.openings.length} opening${q.openings.length===1?'':'s'} · ${q.openings.reduce((sum,o)=>sum+o.quantity,0)} unit${q.openings.reduce((sum,o)=>sum+o.quantity,0)===1?'':'s'}</span></div>${q.manufacturingSpecifications?'<p class="field-help order-sold-note">Shop measurement changes appear on the cut sheets. These customer details stay as sold.</p>':''}<div class="quote-lines">${q.openings.map((o,i)=>openingCard(o,i,t.lines.find(l=>l.openingId===o.id),false)).join('')}</div></section>
 ${q.notes?`<section class="order-notes"><h2>Notes</h2><p class="quote-note">${h(q.notes)}</p></section>`:''}
 ${orderMoreOptions(q)}
 </div>`;
}
function quotePage(kind){const {record:q,contact:c,totals:t,released,productionStage}=detail,editable=kind==='quote'&&q.status!=='ordered',manufacturing=hasManufacturingLines(q);return backLink(q.id,'/contacts.html#'+(kind==='order'?'orders':'quotes'),kind==='order'?'Orders':'Quotes')+heading(q.name,q.number+' · '+quoteProductNames(q),deleteButton(kind,q,true)+button(kind==='quote'?'Download proposal':'Download order PDF','document')+(editable?button('Edit line items','build',true):''))+`<div class="quote-customer"><div><strong>${h(name(c))}</strong><span>${h(c.address||'Address not added')}</span></div><div><strong>${h(c.phone||'Phone not added')}</strong><span>${h(c.email)}</span></div><div><strong>${h(q.number)} · ${h(status(kind==='order'?(released?productionStage:manufacturing?detail.readiness?.label:detail.financials?.paymentStatus)||q.status:q.status))}</strong><span>${date(q.createdAt)}${kind==='order'?' · From '+h(q.quoteNumber):''}${kind==='order'&&productionStage&&manufacturingOpenings(q).length<q.openings.length?' · ShutterSmart production status':''}</span></div></div><div class="quote-layout"><div><div class="sales-section-heading"><h2>Openings</h2><span class="subheading">${q.openings.length} opening${q.openings.length===1?'':'s'} · ${q.openings.reduce((sum,o)=>sum+o.quantity,0)} unit${q.openings.reduce((sum,o)=>sum+o.quantity,0)===1?'':'s'}</span></div><div class="quote-lines">${q.openings.length?q.openings.map((o,i)=>openingCard(o,i,t.lines.find(l=>l.openingId===o.id),editable)).join(''):`<div class="sales-empty">${manufacturing?'Configure your first opening to see its preview and price.':'Add an opening with its measurements and product details.'}</div>`}</div>${editable?`<form id="quote-form" class="quote-pricing"><div class="sales-section-heading"><h2>Quote details</h2></div><div class="fields">${field('quote-name','Quote name',q.name,'text',true,'required maxlength="100"')}${field('installation','Installation ($)',(q.installationCents/100).toFixed(2),'number',false,'min="0" step="0.01" required')}${field('discount','Discount ($)',(q.discountCents/100).toFixed(2),'number',false,'min="0" step="0.01" required')}${field('tax','Tax rate (%)',(q.taxBasisPoints/100).toFixed(2),'number',false,'min="0" max="100" step="0.01" required')}${field('valid','Valid through',q.validUntil,'date')}<div class="field wide"><label for="quote-notes">Customer-facing notes</label><textarea id="quote-notes" maxlength="5000">${h(q.notes)}</textarea></div></div><p class="field-help">Tax applies to the product subtotal after discount, plus installation. Enter the rate for this quote.</p><div class="form-actions"><span data-quote-save-status role="status">${h(quoteSaveMessage)}</span><button class="btn">Save now</button></div><p class="field-error" id="quote-error"></p></form>`:q.notes?`<div class="contact-notes"><h2>Notes</h2><p class="quote-note">${h(q.notes)}</p></div>`:''}</div><aside class="quote-summary">${quoteSummary(kind)}</aside></div>`;}
function quoteSummary(kind){const {record:q,totals:t,released,productionStage}=detail,editable=kind==='quote'&&q.status!=='ordered',manufacturing=hasManufacturingLines(q);return `<h2>${t.unpriced?'Priced items subtotal':kind==='order'?'Quoted total':'Quote total'}</h2><dl>${[['Products',t.subtotal],['Discount',-t.discount],['Installation',t.installation],['Tax',t.tax]].map(([label,n])=>`<div><dt>${label}</dt><dd>${money(n)}</dd></div>`).join('')}<div class="grand-total"><dt>Total</dt><dd>${money(t.total)}</dd></div></dl>${t.unpriced?'<p class="field-help">Set pricing before completing this quote.</p>':''}${manufacturing?`<p class="field-help">${manufacturingOpenings(q).length} ShutterSmart line${manufacturingOpenings(q).length===1?'':'s'} ${released?(productionStage==='removed'?'removed from Production':'in Production'):kind==='order'?'for cut sheets':'for cut sheets when sold'}.</p>`:''}${!manufacturing?'<p class="field-help">This quote does not include cut sheets.</p>':''}${editable?button('Use current pricing','reprice')+button('Customer accepted · Create order','convert',true,!!t.unpriced||!q.openings.length):kind==='quote'?(detail.orderDeleted?'<a class="btn" href="#orders?deleted=1">View deleted order</a>':`<a class="btn primary" href="#order/${h(q.orderId)}">Open order →</a>`):manufacturing?`<a class="btn primary" href="/editor.html?order=${h(q.id)}">View / Print Cut Sheets →</a>`+(released?`<a class="btn" href="/owner.html?job=${h(q.id)}">${productionStage==='removed'?'Restore in Production':'Digital cut sheets'} →</a>`:''):''}`;}
function openBuilder(q){if(route().kind==='contact'||['contacts','quotes','orders'].includes(route().kind))rememberReturn(q.id,location.pathname+location.hash,route().kind==='contact'?name(detail.contact):route().kind==='contacts'?'Contacts':route().kind==='orders'?'Orders':'Quotes');location.href=quoteBuilderURL(q);}
function builderPage(){return '<p class="subheading">Opening quote builder…</p>';}
function openingCard(o,i,line,editable){
  if(!Number.isFinite(o.width)||!Number.isFinite(o.height))return `<article class="quote-line simple-quote-line"><div><span class="line-number">${String(i+1).padStart(2,'0')}</span><h3>${h(o.name)}</h3><p>${h(productName(lineProduct(o,detail.record)))}</p><p>Measurements not finished</p>${editable?`<button class="btn" data-edit-opening="${h(o.id)}">Finish measurements</button>`:''}</div><strong>Not priced</strong></article>`;
  if(!isManufacturingLine(o,detail.record))return `<article class="quote-line simple-quote-line"><div><span class="line-number">${String(i+1).padStart(2,'0')}</span><h3>${h(o.name)}</h3><p class="line-product-label">${h(productName(lineProduct(o,detail.record)))}</p><p>${productId(lineProduct(o,detail.record))===EWF_ID?ewfMeasurement(o.width):o.width}″ W × ${productId(lineProduct(o,detail.record))===EWF_ID?ewfMeasurement(o.height):o.height}″ H · ${o.quantity} unit${o.quantity===1?'':'s'}</p>${lineProduct(o,detail.record).productId===EWF_ID?`<div class="opening-details">${ewfDetails(o).map(value=>`<p>${h(value)}</p>`).join('')}</div>`:''}${lineProduct(o,detail.record).productId===BROADLEAF_ID?`<div class="opening-details">${broadleafDetails(o).map(value=>`<p>${h(value)}</p>`).join('')}</div>`:''}${o.notes?`<p class="opening-details">${h(o.notes)}</p>`:''}${editable?`<div class="btn-row"><button class="btn" data-edit-opening="${h(o.id)}">Edit</button><button class="text-btn" data-remove-opening="${h(o.id)}">Remove</button></div>`:''}</div><div class="line-price"><strong>${money(line.lineTotal)}</strong><small>${lineProduct(o,detail.record).productId===EWF_ID?'':line.billableArea.toFixed(2)+' billable sq ft / unit<br>'}${money(line.unitPrice)} each${line.override?' · Custom price':''}</small></div></article>`;
const config=isSliding(o)?slidingName(o)+' · '+slidingCode(o):o.tposts?o.tposts.sections.map(s=>'L'.repeat(s.left)+'R'.repeat(s.right)).join(' | T | '):'L'.repeat(o.left)+'R'.repeat(o.right);return `<article class="quote-line"><div>${drawingSVG(o,{widthLabel:o.width+' in',heightLabel:o.height+' in',louverLayout:detail.previews?.[i]})}</div><div><span class="line-number">${String(i+1).padStart(2,'0')}</span><h3>${h(o.name)}</h3><p class="line-product-label">${h(productName(lineProduct(o,detail.record)))}</p><p>${o.width}″ W × ${o.height}″ H · ${o.quantity} unit${o.quantity===1?'':'s'}<br>${h(frameDescription(o))} · ${o.mount==='I'?'Inside':'Outside'} mount<br>${o.louver}″ louvers · ${h(o.tilt==='Smart'?'Smart View':o.tilt+' tilt')} · ${h(({W:'White',OW:'Off-white',SC:'Swiss coffee'})[o.color])}<br>${h(config)}${o.divider?' · '+(o.divisionMode==='split'?'Split':'Divider')+' at '+o.divider+'″':''}</p></div><div class="line-price"><strong>${money(line.lineTotal)}</strong><small>${line.billableArea.toFixed(2)} billable sq ft / unit<br>${money(line.unitPrice)} each</small></div></article>`;}
const canSync=()=>!busy&&!dirty&&!modalDirty&&!document.querySelector('dialog[open]')&&!document.activeElement?.matches('input,textarea,select');
async function load({quiet=false,force=false}={}){
 const serial=quiet?routeSerial:++routeSerial,{kind,id}=route(),query=['contact','quote','order','builder'].includes(kind)?{kind:kind==='builder'?'quote':kind,id}:null;
 if(!quiet){quoteAutosave.reset();quoteSaveMessage='Saved';search=sessionValue('sales-search:'+kind,'');error='';session=cachedShop('session')||session;all=cachedShop('sales')||all;detail=query?cachedShop('sales-get',query)||null:null;render();}
 try{
  const nextSession=await shopRequest('session',undefined,{force});if(serial!==routeSerial)return;
  if(nextSession.role!=='owner'){session=nextSession;detail=null;render();return;}
  const [next,record]=await Promise.all([shopRequest('sales',undefined,{force}),query?shopRequest('sales-get',query,{force}):null]);
  if(serial!==routeSerial||quiet&&!canSync())return;
  if(kind==='builder'){location.replace(record.record.status==='ordered'?'/contacts.html#quote/'+record.record.id:quoteBuilderURL(record.record));return;}
  const changed=!sameSnapshot(all,next)||!sameSnapshot(detail,record)||!sameSnapshot(session,nextSession)||!!error;
  session=nextSession;all=next;detail=record;error='';
  if(!quiet){dirty=false;confirmationId=crypto.randomUUID();initialPaymentId=crypto.randomUUID();}
  if(!quiet||changed)render();
  if(!quiet){restoreScroll('sales:'+kind);void warmWorkspace();}
 }catch(e){if(serial!==routeSerial)return;if(e.status===410&&query&&!dirty&&!modalDirty&&!busy){detail=null;navigateState('/contacts.html#'+query.kind+'s?deleted=1');toast('This record was moved to Deleted. You can restore it there.');return;}if(quiet)throw e;error=e.message;render();}
 if(!quiet&&location.hash.endsWith('?new=1')&&session?.role==='owner'){history.replaceState(history.state,'',location.pathname+'#quotes');createQuote();}
}
function modal(title,body,footer=''){const d=$('#sales-dialog');d.innerHTML=`<div class="modal-heading"><h2>${h(title)}</h2><button class="icon-btn" aria-label="Close dialog" data-close>×</button></div><div class="modal-body">${body}<p id="modal-error" class="field-error" role="alert"></p></div><div class="modal-footer"><button class="btn" data-close>Cancel</button>${footer}</div>`;modalDirty=false;modalSave=null;d.querySelectorAll('[data-close]').forEach(el=>el.onclick=()=>guardedNavigation(()=>{modalDirty=false;d.close();}));d.oncancel=e=>{if(modalDirty){e.preventDefault();guardedNavigation(()=>{modalDirty=false;d.close();});}};d.showModal();d.querySelector('input')?.focus();}
async function task(fn,target='#quote-error'){if(busy)return;busy=true;const lockedForms=[...document.querySelectorAll('form')];lockedForms.forEach(f=>f.inert=true);document.querySelectorAll('button[type="submit"],#quote-form button,.quote-summary button').forEach(b=>b.disabled=true);try{await fn();}catch(e){const el=$(target);if(el)el.textContent=e.message;else{let box=$('#action-error');if(!box){box=document.createElement('div');box.id='action-error';box.className='error-box';box.setAttribute('role','alert');$('.sales-content').prepend(box);}box.textContent=e.message;box.scrollIntoView({block:'nearest'});}}finally{busy=false;lockedForms.forEach(f=>f.inert=false);document.querySelectorAll('button:disabled').forEach(b=>b.disabled=false);}}
function contactForm(edit=false,forQuote=false){
  const c=edit?detail.contact:{id:crypto.randomUUID(),version:0},address=contactAddressFields(c);
  modal(edit?'Edit contact':'New contact',`<form id="contact-form"><div class="fields">
    ${field('firstName','First name',c.firstName||'','text',false,'maxlength="80" autocomplete="given-name"')}
    ${field('lastName','Last name',c.lastName||'','text',false,'maxlength="80" autocomplete="family-name"')}
    <div class="field wide"><label for="streetAddress">Address</label><textarea id="streetAddress" name="streetAddress" maxlength="500" rows="2" autocomplete="street-address" placeholder="Street address, apartment or unit">${h(address.streetAddress)}</textarea></div>
    <div class="contact-address-location wide">
      ${field('city','City',address.city,'text',false,'maxlength="100" autocomplete="address-level2"')}
      ${field('state','State','Florida','text',false,'readonly tabindex="-1"')}
      ${field('zipCode','ZIP code',address.zipCode,'text',false,'maxlength="10" inputmode="numeric" autocomplete="postal-code" pattern="[0-9]{5}(-[0-9]{4})?" title="5-digit ZIP code or ZIP+4"')}
    </div>
    ${field('phone','Phone number',c.phone||'','tel',false,'maxlength="60" autocomplete="tel"')}
    ${field('email','Email',c.email||'','email',false,'maxlength="254" autocomplete="email"')}
  </div></form>`,`<button class="btn primary" form="contact-form" type="submit">Save contact</button>`);
  modalSave=async()=>{const form=$('#contact-form');if(!form.reportValidity())throw new Error('Check the highlighted contact fields.');const {contact}=await shopRequest('contact-save',{id:c.id,version:c.version,fields:Object.fromEntries(new FormData(form))});modalDirty=false;$('#sales-dialog').close();return contact;};
  $('#contact-form').oninput=()=>{modalDirty=true;};
  $('#contact-form').onsubmit=e=>{e.preventDefault();task(async()=>{const contact=await modalSave();dirty=false;if(forQuote){const {quote}=await shopRequest('quote-create',{id:crypto.randomUUID(),contactId:contact.id});rememberReturn(quote.id,'/contacts.html#quotes','Quotes');location.href=quoteBuilderURL(quote);return;}if(route().id===contact.id)await load();else navigateState('/contacts.html#contact/'+contact.id);toast('Contact saved.');},'#modal-error');};
}
function createQuote(){
  const c=route().kind==='contact'?detail.contact:null;if(!all.contacts.length)return contactForm(false,true);
  modal('Create Quote',`<form id="new-quote-form"><div class="fields"><div class="field wide"><label for="quote-contact">Contact</label><select id="quote-contact" required><option value="">Choose a customer</option>${all.contacts.map(x=>`<option value="${h(x.id)}" ${x.id===c?.id?'selected':''}>${h(name(x))}</option>`).join('')}</select><button type="button" class="text-btn" id="quote-new-contact">+ New customer</button></div>${field('new-quote-name','Quote name',c?name(c).slice(0,100):'','text',true,'required maxlength="100"')}</div></form>`,`<button class="btn primary" type="submit" form="new-quote-form">Create Quote</button>`);
  $('#quote-new-contact').onclick=()=>contactForm(false,true);
  let suggestedName=c?name(c).slice(0,100):'';
  $('#quote-contact').onchange=()=>{
    const input=$('#new-quote-name'),contact=all.contacts.find(c=>c.id===$('#quote-contact').value),next=contact?name(contact).slice(0,100):'';
    if(!input.value.trim()||input.value===suggestedName)input.value=next;
    suggestedName=next;modalDirty=true;
  };
  const id=crypto.randomUUID();
  modalSave=async()=>{if(!$('#new-quote-form').reportValidity())throw new Error('Choose a customer and enter a quote name.');const {quote}=await shopRequest('quote-create',{id,contactId:$('#quote-contact').value,name:$('#new-quote-name').value});modalDirty=false;$('#sales-dialog').close();return quote;};$('#new-quote-form').oninput=()=>{modalDirty=true;};$('#new-quote-form').onsubmit=e=>{e.preventDefault();task(async()=>{const quote=await modalSave();dirty=false;openBuilder(quote);},'#modal-error');};
}
function cents(selector){const value=$(selector).value.trim();if(!/^\d+(\.\d{1,2})?$/.test(value))throw new Error('Enter nonnegative amounts with no more than two decimal places.');return Math.round(Number(value)*100);}
async function writeQuote(extra={}){
 const form=$('#quote-form');if(!form?.checkValidity())throw new Error('Complete the highlighted quote fields.');
 const q=detail.record,fields={name:$('#quote-name').value,installationCents:cents('#installation'),discountCents:cents('#discount'),taxBasisPoints:cents('#tax'),validUntil:$('#valid').value,notes:$('#quote-notes').value,...extra};
 const {quote,totals}=await shopRequest('quote-save',{id:q.id,version:q.version,fields});
 if(detail?.record?.id!==q.id)return quote;
 detail.record=quote;detail.totals=totals;
 if($('.quote-summary')){$('.quote-summary').innerHTML=quoteSummary('quote');$('.quote-summary').querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>action(b.dataset.action));}
 return quote;
}
async function saveQuote(extra={}){
 if(!$('#quote-form')?.reportValidity())throw new Error('Check the highlighted quote fields.');
 if(dirty&&!quoteAutosave.dirty())quoteAutosave.changed();
 await quoteAutosave.flush();
 if(Object.keys(extra).length)await writeQuote(extra);
 dirty=false;return detail.record;
}

async function downloadPDF(action,data,filename){
 const control=document.querySelector(`[data-action="${action==='order-pdf'?'cut-pdf':'document'}"]`),label=control?.textContent;
 if(control){control.disabled=true;control.textContent='Preparing PDF…';}
 try{const response=await accountFetch('/api/shop/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(!response.ok)throw new Error((await response.json()).error);const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);toast(action==='order-pdf'?'Cut sheet PDF downloaded.':data.kind==='order'?'Customer order PDF downloaded.':'Proposal PDF downloaded.');}
 finally{if(control){control.disabled=false;control.textContent=label;}}
}
function paymentData(id){return {id,amountCents:cents('#payment-amount'),receivedOn:$('#payment-date').value,method:$('#payment-method').value,note:$('#payment-note').value};}
async function confirmOrder(){if(!$('#order-confirm-form').reportValidity())throw new Error('Check the highlighted payment fields.');const q=detail.record;await shopRequest('order-confirm',{id:q.id,version:q.version,confirmationId,saleTotalCents:cents('#sale-total'),payment:paymentData(initialPaymentId)});dirty=false;await load();toast(detail.released?'Order confirmed. ShutterSmart cut sheets sent to Production.':detail.readiness?.status==='blocked'?'Order saved. Fix the flagged measurements before cutting.':'Order pricing and payment saved.');}
function completeOrder(reopen=false){
 const q=detail.record,f=detail.financials;
 const explanation=reopen?'This returns the order to active Orders and its saved Production status. Payments, measurements, and completed shop checks stay saved.':`This removes the order from active Orders and Production. It stays saved under <strong>${h(name(detail.contact)||q.name)} → Orders</strong>, with its quote, payments, and cut sheets.`;
 const balance=!reopen&&f.balanceCents>0?`<p><strong>Balance still due: ${money(f.balanceCents)}.</strong> Completing the order does not mark it paid. You can record the payment from the customer’s history.</p>`:'';
 const unfinished=!reopen&&hasManufacturingLines(q)&&detail.productionStage!=='complete'?'<p>Some shop checks are unfinished. Their current progress will be kept as entered.</p>':'';
 modal(reopen?'Reopen order?':'Complete order?',`<p><strong>${h(q.number)} · ${h(q.name)}</strong></p><p>${explanation}</p>${balance}${unfinished}`,`<button type="button" class="btn primary" id="confirm-order-completion">${reopen?'Reopen order':'Complete order'}</button>`);
 $('#confirm-order-completion').onclick=()=>task(async()=>{
  await shopRequest(reopen?'order-reopen':'order-complete',{id:q.id,version:q.version});
  modalDirty=false;$('#sales-dialog').close();dirty=false;
  if(reopen){await load();toast('Order reopened. Saved shop progress kept.');}
  else{navigateState('/contacts.html#contact/'+q.contactId);toast('Order completed and saved in this customer’s history.');}
 },'#modal-error');
}
function recordPayment(){const q=detail.record,paymentId=crypto.randomUUID();modal('Record payment',`<p>Balance due: <strong>${money(detail.financials.balanceCents)}</strong></p><form id="payment-form">${paymentFields(field)}</form><p class="field-help">Record money already received. This does not charge the customer.</p>`,`<button class="btn primary" type="submit" form="payment-form">Save payment</button>`);modalSave=async()=>{if(!$('#payment-form').reportValidity())throw new Error('Check the payment fields.');await shopRequest('order-payment',{id:q.id,version:q.version,payment:paymentData(paymentId)});modalDirty=false;$('#sales-dialog').close();};$('#payment-form').oninput=()=>{modalDirty=true;};$('#payment-form').onsubmit=e=>{e.preventDefault();task(async()=>{await modalSave();await load();toast('Payment recorded.');},'#modal-error');};}
function voidPayment(id){const q=detail.record;modal('Correct a payment entry',`<p>This removes the entry from received payments and restores the balance. It does not issue a refund.</p><form id="void-payment-form">${field('void-reason','Reason for correction','','text',true,'required maxlength="500"')}</form>`,`<button class="btn primary" type="submit" form="void-payment-form">Void entry</button>`);modalSave=async()=>{if(!$('#void-payment-form').reportValidity())throw new Error('Enter a correction reason.');await shopRequest('order-payment-void',{id:q.id,version:q.version,paymentId:id,reason:$('#void-reason').value});modalDirty=false;$('#sales-dialog').close();};$('#void-payment-form').oninput=()=>{modalDirty=true;};$('#void-payment-form').onsubmit=e=>{e.preventDefault();task(async()=>{await modalSave();await load();toast('Payment entry voided.');},'#modal-error');};}
function deleteRecord(kind,id){
 if(busy)return;
 const record=kind==='contact'&&detail?.contact?.id===id&&route().kind==='contact'?detail.contact:detail?.record?.id===id?detail.record:all[kind+'s']?.find(r=>r.id===id);
 if(!record)return;
 const title=kind==='contact'?name(record):[record.number,record.name].join(' · ');
 const explanation=kind==='contact'?'Existing quotes, orders, and cut sheets will be kept.':kind==='quote'?'Any order created from this quote will be kept.':'This removes the order from sales totals and Production, and pauses its cutting timer. Saved payments and production progress are kept. This does not issue a refund.';
 modal('Delete '+kind+'?',`<p><strong>${h(title)}</strong></p><p class="delete-explanation">${explanation}</p><p>You can restore it from the Deleted view.</p>`,`<button type="button" class="btn primary" id="confirm-delete-record">Delete ${kind}</button>`);
 $('#confirm-delete-record').onclick=()=>task(async()=>{
  let version=record.version;
  if(kind==='quote'&&detail?.record?.id===id&&$('#quote-form')){await saveQuote();version=detail.record.version;}
  await shopRequest('sales-delete',{kind,id,version});
  quoteAutosave.reset();dirty=false;modalDirty=false;$('#sales-dialog').close();
  navigateState('/contacts.html#'+kind+'s?deleted=1');toast(kind[0].toUpperCase()+kind.slice(1)+' moved to Deleted.');
 },'#modal-error');
}
function archiveContact(id,undo){
 if(busy||route().kind!=='contacts'||!deletedView()||removedView('contacts')!==undo)return;
 const record=(undo?all.archivedContacts:all.deleted?.contacts)?.find(r=>r.id===id);
 if(!record)return;
 const move=async()=>{
  await shopRequest(undo?'contact-unarchive':'contact-archive',{id,version:record.version});
  if(!undo)$('#sales-dialog').close();
  await load({force:true});
  toast(undo?'Contact returned to Deleted.':'Contact removed from Deleted.');
 };
 if(undo)return task(move);
 modal('Remove from Deleted?',`<p><strong>${h(record.name)}</strong> · Deleted ${date(record.deletedAt)}</p>
 <p class="delete-explanation">Quotes, orders and cut sheets will stay unchanged. You can undo this under “View removed contacts”.</p>`,
 '<button type="button" class="btn primary" id="confirm-archive-contact">Remove from Deleted</button>');
 $('#confirm-archive-contact').onclick=()=>task(move,'#modal-error');
}
function restoreRecord(kind,id){
 const record=all.deleted?.[kind+'s']?.find(r=>r.id===id);if(!record)return;
 return task(async()=>{await shopRequest('sales-restore',{kind,id,version:record.version});navigateState('/contacts.html#'+kind+'/'+id);toast(kind[0].toUpperCase()+kind.slice(1)+' restored.');});
}
function bind(){
 document.querySelectorAll('[data-void-payment]').forEach(b=>b.onclick=()=>voidPayment(b.dataset.voidPayment));
 $('#order-confirm-form')?.addEventListener('submit',e=>{e.preventDefault();task(confirmOrder,'#order-error');});
 for(const id of ['sale-total','payment-amount'])$('#'+id)?.addEventListener('input',()=>{const balance=$('#payment-balance');if(balance){const sale=Number($('#sale-total').value),paid=Number($('#payment-amount').value);balance.textContent=Number.isFinite(sale-paid)?money(Math.round(sale*100)-Math.round(paid*100)):'—';}});

  $('#pricing-product')?.addEventListener('change',e=>{const next=e.target.value;e.target.value=pricingProduct;guardedNavigation(()=>{pricingProduct=next;dirty=false;render();});});
  document.querySelectorAll('[data-edit-opening]').forEach(b=>b.onclick=()=>task(async()=>{await saveQuote();location.href=quoteBuilderURL(detail.record)+'&opening='+encodeURIComponent(b.dataset.editOpening);}));
  document.querySelectorAll('[data-remove-opening]').forEach(b=>b.onclick=()=>{if(!confirm('Remove this opening from the quote?'))return;task(async()=>{await saveQuote({openings:detail.record.openings.filter(o=>o.id!==b.dataset.removeOpening)});await load();toast('Opening removed.');});});
document.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>action(b.dataset.action));$('#sales-search')?.addEventListener('input',e=>{search=e.target.value;remember('sales-search:'+route().kind,search);$('#list-results').innerHTML=listResults(route().kind);});$('#sales').querySelectorAll('form input,form textarea,form select').forEach(el=>el.oninput=()=>{dirty=true;if(el.closest('#quote-form'))quoteAutosave.changed();});$('#login-form')?.addEventListener('submit',e=>{e.preventDefault();task(async()=>{await shopRequest('login',{password:$('#password').value});dirty=false;await load();},'#login-error');});$('#notes-form')?.addEventListener('submit',e=>{e.preventDefault();task(async()=>{await shopRequest('contact-save',{id:detail.contact.id,version:detail.contact.version,fields:{...detail.contact,notes:$('#contact-notes').value}});await load();toast('Notes saved.');});});$('#pricing-form')?.addEventListener('submit',e=>{e.preventDefault();task(async()=>{await shopRequest('pricing-save',{productId:pricingProduct,version:selectedPricing().version,rateCents:cents('#rate'),minimumAreaHundredths:cents('#minimum')});await load();toast('Pricing saved for new line items.');},'#pricing-error');});$('#quote-form')?.addEventListener('submit',e=>{e.preventDefault();task(async()=>{await saveQuote();render();toast('Quote saved.');});});}
function action(a){if(a==='complete-order'||a==='reopen-order')return completeOrder(a==='reopen-order');if(a==='payment')return recordPayment();if(a==='build')return task(async()=>{await saveQuote();openBuilder(detail.record);});if(a==='review')return task(async()=>{await saveQuote();navigateState('/contacts.html#quote/'+detail.record.id);});if(a==='add-opening')return task(async()=>{await saveQuote();openBuilder(detail.record);});if(a==='new-contact'||a==='edit-contact')return guardedNavigation(()=>contactForm(a==='edit-contact'));if(a==='new-quote'||a==='contact-quote')return guardedNavigation(createQuote);if(a==='reload'){return guardedNavigation(()=>load({force:true}));}if(a==='release'){const q=detail.record;modal('Send to Production',`<p>The shop receives the order’s calculated cut sheets. Pricing and private contact notes stay in the owner workspace.</p><form id="release-form"><div class="fields">${field('minutes','Estimated cutting minutes','','number',false,'min="0" max="60000" step="1"')}${field('due','Target date','','date')}</div></form>`,`<button class="btn primary" form="release-form" type="submit">Send to Production</button>`);$('#release-form').onsubmit=e=>{e.preventDefault();task(async()=>{await shopRequest('order-release',{id:q.id,version:q.version,targetMinutes:Number($('#minutes').value),due:$('#due').value});$('#sales-dialog').close();await load();toast('Order sent to shop.');},'#modal-error');};return;}
  if(a==='convert'){return task(async()=>{await saveQuote();render();modal('Convert quote to order',`<p>Create an order from <strong>${h(detail.record.number)}</strong> for <strong>${money(detail.totals.total)}</strong>?</p><p class="subheading">The order will keep these customer details, opening specifications, and prices. This quote will then be locked. Next, confirm the sale total and any payment received.</p>`,`<button class="btn primary" id="confirm-convert">Continue to pricing & payment</button>`);$('#confirm-convert').onclick=()=>task(async()=>{const {order}=await shopRequest('quote-convert',{id:detail.record.id,version:detail.record.version});$('#sales-dialog').close();dirty=false;navigateState('/contacts.html#order/'+order.id);},'#modal-error');});}
  return task(async()=>{const {kind}=route();if(a==='configure'){await saveQuote();location.href=quoteBuilderURL(detail.record);}else if(a==='reprice'||a==='ready'||a==='draft'){await saveQuote(a==='reprice'?{useCurrentPricing:true}:{status:a});render();toast(a==='reprice'?'Current pricing applied.':'Quote saved.');}else if(a==='document'){if(kind==='quote'&&detail.record.status!=='ordered'){await saveQuote();render();}await downloadPDF('sales-document',{kind:kind==='builder'?'quote':kind,id:detail.record.id},detail.record.number+'.pdf');}else if(a==='cut-pdf')await downloadPDF('order-pdf',{id:detail.record.id,units:'mm'},detail.record.number+'-cut-sheets.pdf');});
}
async function persistForm(){
 if(modalDirty){if(!modalSave)throw new Error('Finish this dialog before leaving.');await modalSave();if(!dirty){await load();return;}}
 if(!dirty)return;
 if(route().kind==='pricing'){if(!$('#pricing-form').reportValidity())throw new Error('Check the pricing fields.');const result=await shopRequest('pricing-save',{productId:pricingProduct,version:selectedPricing().version,rateCents:cents('#rate'),minimumAreaHundredths:cents('#minimum')});all=await shopRequest('sales');}
 else if(route().kind==='contact'){const {contact}=await shopRequest('contact-save',{id:detail.contact.id,version:detail.contact.version,fields:{...detail.contact,notes:$('#contact-notes').value}});detail.contact=contact;}
 else if(route().kind==='quote')await saveQuote();
 else if(route().kind==='order'&&$('#order-confirm-form'))await confirmOrder();
 else throw new Error('Save this form before leaving.');
 dirty=false;
}
document.addEventListener('click',e=>{
 const target=e.target.closest?.('button');
 if(!target)return;
 const {deleteKind,restoreKind,recordId,archiveContact:removeId,unarchiveContact:returnId}=target.dataset;
 if(deleteKind)deleteRecord(deleteKind,recordId);
 else if(restoreKind)restoreRecord(restoreKind,recordId);
 else if(removeId)archiveContact(removeId,false);
 else if(returnId)archiveContact(returnId,true);
});
document.addEventListener('click',e=>{const a=e.target.closest('a');if(!a)return;keepScroll('sales:'+route().kind);if(a.dataset.record)rememberReturn(a.dataset.record,location.pathname+location.hash,route().kind==='contact'?name(detail.contact):route().kind==='orders'?'Orders':'Quotes');},true);
window.addEventListener('shop-access-reset',()=>{session=null;all={contacts:[],quotes:[],orders:[],pricing:{}};detail=null;$('#sales-dialog').close();render();});
installNavigationGuard({autoSave:()=>!!$('#quote-form')&&!modalDirty,saveLabel:()=>route().kind==='order'&&$('#order-confirm-form')?orderConfirmationLabel(detail):'Save and leave',isDirty:()=>dirty||modalDirty,save:persistForm,discard:()=>{quoteAutosave.reset();dirty=false;modalDirty=false;},onRoute:load});
await load();
startWorkspaceSync(async()=>{await load({quiet:true,force:true});void warmWorkspace();},{canRefresh:canSync,connected:!!session&&!error});
