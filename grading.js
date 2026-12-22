export function publicQuestion(q){
  const {id,topic,category,year,set,number,type,marks,paper,paperPage,section,images,text,filterType}=q;
  return {id,topic,category,year,set,number,type,marks,paper,paperPage,section,images,text,filterType,graded:!!q.key,bonus:q.key==='MTA'};
}
export function valid(q,a){
  return typeof a==='string'&&a.length>0&&(
    q.type==='NAT'?/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(a)&&a.length<=40:
    q.type==='MCQ'?/^[A-D]$/.test(a):q.type==='MSQ'?/^[A-D](;[A-D]){0,3}$/.test(a)&&[...new Set(a.split(';'))].sort().join(';')===a:
    a.trim().length>0&&a.length<=2000);
}
export function grade(q,a){
  const bonus=q.key==='MTA';
  const correct=bonus||!!(q.key&&valid(q,a)&&q.key.split(' | ').some(option=>{
    if(q.type!=='NAT')return option===a;
    const [lo,hi=lo]=option.split(' to ').map(Number);
    return Number(a)>=lo&&Number(a)<=hi;
  }));
  const {id,key,explanation,shortcut,video,discussion}=q;
  return {id,key,correct,explanation,shortcut,video,discussion,points:correct?q.marks:a!==undefined&&q.type==='MCQ'?-q.marks/3:0};
}
export function review(set,answers){
  const results=set.map((q,i)=>grade(q,answers[i]));
  return {results,score:Number(results.reduce((s,r)=>s+r.points,0).toFixed(2))};
}
