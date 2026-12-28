import {accountSession} from './auth-guard.js';
import {shopRequest} from './shop-client.js';

if(accountSession?.role==='owner'){
  const {company}=await shopRequest('company-get',undefined,{force:true});
  const $=id=>document.getElementById(id);
  const input=$('rows'),status=$('status'),preview=$('preview'),save=$('save');
  $('company').textContent=company.name+' · '+company.address;
  document.querySelector('main').hidden=false;
  let review='',rows=[];
  const reset=()=>{review='';rows=[];save.disabled=true;preview.disabled=!input.value;status.textContent='';};
  input.oninput=reset;
  window.addEventListener('pagehide',()=>{input.value='';reset();});
  window.addEventListener('shop-access-reset',()=>{input.value='';reset();document.querySelector('main').hidden=true;});
  preview.onclick=async()=>{
    reset();input.readOnly=true;preview.disabled=true;
    try{
      try{rows=JSON.parse(input.value);}catch{throw Error('Check the format of the pasted rows.');}
      const p=await shopRequest('contact-import-preview',{rows});
      review=p.review;
      status.textContent=rows.length+' rows reviewed. '+p.before+' active contacts. '+p.add+' to add. '+p.duplicates.length+' repeated rows. '+p.present.length+' already saved. '+p.check.length+' held for review.'+
        (p.check.length?' Check rows '+p.check.join(', ')+'.':'');
      save.textContent='Add '+p.add+' contacts';
      save.disabled=!p.add;
    }catch(e){status.textContent=e.message;}
    finally{input.readOnly=false;preview.disabled=false;}
  };
  save.onclick=async()=>{
    if(!review||save.disabled)return;
    save.disabled=true;preview.disabled=true;input.readOnly=true;
    status.textContent='Saving contacts…';
    try{
      const result=await shopRequest('contact-import',{rows,review});
      input.value='';reset();
      const {contacts}=await shopRequest('sales',undefined,{force:true});
      const saved=new Set(contacts.map(c=>c.id));
      if(!result.created.every(id=>saved.has(id)))throw Error('Check saved contacts before retrying.');
      status.textContent=result.created.length+' new contacts verified. '+contacts.length+' active contacts.';
    }catch(e){reset();status.textContent=e.message;}
    finally{input.readOnly=false;}
  };
}
