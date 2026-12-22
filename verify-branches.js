import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {grade,publicQuestion} from './grading.js';
const {names,questions,papers}=JSON.parse(readFileSync(new URL('./branches.json',import.meta.url)));
assert.equal(Object.keys(names).length,36);
assert.equal(questions.length,10125);
assert.equal(new Set(questions.map(q=>q.id)).size,questions.length);
assert.equal(new Set(papers.map(p=>p.id)).size,papers.length);
let total=0,variants=0;
for(const paper of papers.filter(p=>!p.archiveOnly)){
 const rows=questions.filter(q=>q.paper===paper.id);
 assert(rows.length>0);
 const pack=rows[0].scan[0];
 const scans=readFileSync(new URL('./scans/'+pack+'.bin',import.meta.url));
 for(const q of rows){
  const [i,start,size]=q.scan;
  assert.equal(i,pack);
  assert(q.branch===paper.branch&&q.id.startsWith(q.branch+'_')&&names[q.branch]);
  assert(q.paperPage>=1&&q.paperPage<=paper.pages);
  assert.equal(scans.toString('ascii',start+8,start+12),'WEBP');
  assert.equal(scans.readUInt32LE(start+4)+8,size);
  assert(start+size<=scans.length);
  for(const opt of q.key.split(' | '))assert(grade(q,opt.split(' to ')[0]).correct,q.id);
  assert(!('key' in publicQuestion(q)));
  total++;
 }
 const re={XE:/^XE-[B-I]/,XL:/^XL-[Q-U]/,GE:/^GE-B/,AR:/^AR-B/}[paper.branch];
 const options=[...new Set(rows.map(q=>q.section).filter(s=>re?.test(s)))];
 const pairs=['XE','XL'].includes(paper.branch);
 const choices=pairs?options.flatMap((a,i)=>options.slice(i+1).map(b=>[a,b])):options.length?options.map(a=>[a]):[[]];
 for(const choice of choices){
  const selected=rows.filter(q=>!options.includes(q.section)||choice.includes(q.section));
  assert.equal(selected.length,65,paper.id);
  assert.equal(selected.reduce((v,q)=>v+q.marks,0),100,paper.id);
  variants++;
 }
}
assert.equal(total,questions.length);
assert.equal(variants,274);
console.log('PASS',total,'question records and scan offsets,',variants,'paper combinations');
