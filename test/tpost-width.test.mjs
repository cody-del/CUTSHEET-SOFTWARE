import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,decodePDFRawStream} from 'pdf-lib';
import {calculate,combinedParts} from '../calculations.mjs';
import {createPDF,formatPrintLength} from '../pdf.mjs';
import {widthFixtures} from './fixtures/tpost-width-before.mjs';

const allowance=1.5875;
const horizontal=new Set(['Louvers','Top rail','Bottom rail','Divider rail']);
const close=(actual,expected,label)=>assert.ok(Math.abs(actual-expected)<1e-8,`${label}: ${actual} != ${expected}`);
const pdfText=pdf=>pdf.getPages().flatMap(page=>page.node.Contents().asArray().flatMap(ref=>{
  const stream=Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString();
  return [...stream.matchAll(/<([\da-f]+)> Tj/gi)].map(([,hex])=>Buffer.from(hex,'hex').toString('latin1'));
}));

for(const {id,input,before} of widthFixtures)test(`${id}: only T-post panel widths gain a full 1/16 inch per panel`,()=>{
  const original=structuredClone(input),result=calculate(input),isTpost=!!input.tposts;
  assert.equal(result.parts.length,before.parts.length);
  result.parts.forEach((part,i)=>{
    const [name,profile,length,quantity,perUnit,section]=before.parts[i];
    assert.deepEqual([part.name,part.profile,part.quantity,part.perUnit,part.section??null],[name,profile,quantity,perUnit,section]);
    close(part.length,length+(isTpost&&horizontal.has(name)?allowance:0),`${id}: ${name}, section ${section}`);
  });
  assert.equal(result.machining.length,before.machining.length);
  result.machining.forEach((item,i)=>{
    const old=before.machining[i];
    assert.equal(item.label,old.label);
    close(item.value,old.value+(isTpost&&/^Section \d+ louver midpoint$/.test(item.label)?allowance/2:0),item.label);
  });
  for(const key of ['hinges','panelHeight','gap','louverLayout','warnings'])assert.deepEqual(result[key],before[key],`${id}: ${key} unchanged`);
  if(isTpost){
    assert.equal(result.sections.length,before.sections.length);
    result.sections.forEach((section,i)=>{
      const old=before.sections[i];
      assert.deepEqual({...section,railLength:old.railLength,louverLength:old.louverLength},old,'section geometry and panel counts unchanged');
      close(section.railLength,old.railLength+allowance,'rail width');
      close(section.louverLength,old.louverLength+allowance,'louver width');
    });
  }
  assert.deepEqual(input,original,'the saved opening is not rewritten');
  assert.deepEqual(calculate(input),result,'repeat calculations never accumulate the allowance');
});

test('T-post width allowance updates aluminum reinforcement at the actual new louver width',()=>{
  const input=structuredClone(widthFixtures[0].input);
  // This geometry previously yielded 614 mm louvers, just below the 615 mm threshold.
  input.width+=2*(614-361.2)/25.4;
  input.tposts.positions=[input.width/2];
  const result=calculate(input);
  for(const part of result.parts.filter(p=>p.name==='Louvers')){
    close(part.length,615.5875,'reinforced louver');
    assert.match(part.profile,/WITH ALUMINUM/);
  }
});

test('individual and combined PDFs print adjusted T-post cuts with unchanged frame and stile cuts',async()=>{
  const fixture=widthFixtures.find(f=>f.id==='2-posts');
  const {input,before}=fixture;
  const result=calculate(input),grouped=combinedParts([input]);
  for(const part of result.parts){
    const match=grouped.find(p=>p.name===part.name&&p.profile===part.profile&&Math.abs(p.length-part.length)<1e-8);
    assert.ok(match,`${part.name} appears in the cutting list at its exact calculated length`);
  }
  for(const combined of [false,true]){
    const pdf=await PDFDocument.load(await createPDF({number:'WIDTH-ONLY',openings:[input]},{units:'mm',combined}));
    const text=pdfText(pdf);
    before.parts.forEach(([name,,length])=>{
      const expected=formatPrintLength(length+(horizontal.has(name)?allowance:0),'mm');
      assert.ok(text.includes(expected),`${combined?'combined':'individual'}: ${name} prints ${expected} mm`);
    });
  }
});
