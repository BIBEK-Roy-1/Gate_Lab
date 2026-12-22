import {spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {MongoClient} from 'mongodb';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {grade} from './grading.js';
import {readFileSync} from 'node:fs';
const seed=JSON.parse(readFileSync('seed.json'));
for(const q of seed.questions.filter(q=>q.key))assert(grade(q,q.key.split(' | ')[0].split(' to ')[0]).correct,q.id);
const uri=process.env.TEST_MONGODB_URI;
if(!uri?.startsWith('mongodb://127.0.0.1:'))throw Error('Use a local TEST_MONGODB_URI.');
const name='test_'+randomUUID().replaceAll('-',''),client=new MongoClient(uri),db=client.db(name);
const secret=()=>randomBytes(24).toString('hex');
const admin=secret(),password=secret().slice(0,6),token=secret();
const server=spawn(process.execPath,['server.js'],{env:{...process.env,GATE_PROXY_SECRET:token,MONGODB_URI:uri,MONGODB_DB:name,ADMIN_USERNAME:'owner',ADMIN_PASSWORD:admin,PORT:'38919'},stdio:['ignore','pipe','inherit']});
let cookie='';
async function api(path,data,status=200,access=token){
 const r=await fetch('http://127.0.0.1:38919/api/'+path,{method:data?'POST':'GET',headers:{cookie,'content-type':'application/json','x-gate-proxy':access},body:data?JSON.stringify(data):undefined});
 assert.equal(r.status,status,path+' returned '+r.status);
 if(r.headers.get('set-cookie')){
   const line=r.headers.get('set-cookie');assert(line.includes('HttpOnly')&&line.includes('Secure')&&line.includes('SameSite=Strict'));cookie=line.split(';')[0];
 }
 return r.json();
}
try{
 await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Startup failed')})]);
 await api('boot',null,403,'invalid');
 let boot=await api('boot');assert(!boot.questions&&!boot.user);
 await api('practice',{id:'2025-1-1',answer:'A'},401);
 await api('board',null,401);
 await api('finish',{answers:{}},401);
 await api('session',null,401);
 await api('admin/users',null,401);
 await api('signup',{name:'short',password:'12345'},400);
 const student=await api('signup',{name:'learner',password,role:'admin'});assert(!student.admin);
 const layout={theme:'Dark',view:'List',space:'Compact',accent:'Forest',size:'Large',order:['topic','mock','year','progress','tools'],hidden:['tools']};
 await api('layout',{...layout,order:['topic']},400);
 await api('layout',{...layout,theme:'bad'},400);
 await api('layout',layout);
 assert.deepEqual((await api('boot')).layout,layout);
 const session=await db.collection('sessions').findOne({});assert(!session.expires);
 boot=await api('boot');assert.equal(boot.questions.length,1999);
 assert(boot.questions.every(q=>!('key' in q)&&!('explanation' in q)));
 assert.equal((await api('session')).name,'learner');
 await api('signup',{name:'LEARNER',password},409);
 await api('admin/users',null,403);
 await api('admin/delete',{id:'a',kind:'paper'},403);
 await api('practice',{id:'2025-1-1',answer:'A'});
 assert((await api('boot')).attempts[0][2].correct);
 await api('branch',{branch:'BAD'},400);
 await api('branch',{branch:'EE'});
 await api('login',{name:'learner',password});
 const ee=await api('boot');
 assert.equal(ee.activity.find(x=>x._id==='CS').solved,1);
 await api('practice',{id:ee.questions[0].id,answer:'A',activeBranch:'CS'},409);
 assert.deepEqual(await api('board'),[]);
 assert.equal(ee.branch,'EE');assert.equal(ee.questions.length,260);assert.equal(ee.attempts.length,0);
 await api('practice',{id:'2025-1-1',answer:'A'},400);
 const qid=ee.questions[0].id;
 assert.equal(Buffer.from((await api('scan/'+qid)).data,'base64').toString('ascii',0,4),'RIFF');
 await api('practice',{id:qid,answer:'A'});
 await api('branch',{branch:'CS'});
 assert.equal((await api('boot')).attempts.length,1);
 await api('scan/'+qid,null,404);
 await api('branch',{branch:'EE'});
 assert.equal((await api('boot')).attempts[0][0],qid);
 await api('branch',{branch:'CS'});
 for(const code of Object.keys(ee.branches)){
   await api('branch',{branch:code});
   const state=await api('boot');
   assert.equal(state.branch,code);
   assert(state.papers.length>0&&state.questions.length>0);
   if(code!=='CS')assert(state.questions.every(q=>q.id.startsWith(code+'_')&&!('key' in q)));
 }
 await api('branch',{branch:'CS'});
 const test=await api('start',{ids:['2025-1-1'],mode:0});
 const items=test.ids.map(id=>seed.questions.find(q=>q.id===id));
 assert.equal(items.reduce((s,q)=>s+q.marks,0),10);
 const answers=Object.fromEntries(items.map((q,i)=>[i,q.key.split(' | ')[0].split(' to ')[0]]));
 const result=await api('finish',{id:test.id,answers,score:900});
 assert.equal(result.score,10);
 assert.equal((await api('finish',{id:test.id,answers:{}})).score,10);
 const count=new Set([...test.ids,'2025-1-1']).size;
 for(const mode of [1,2,3]){
  const {id}=await api('start',{ids:['2025-1-1'],mode});
  const draft={id,answers:{0:'A'},visited:{0:true},flags:{0:true},index:0,revision:0};
  await api('draft',draft);
  await api('login',{name:'learner',password});
  const remote=(await api('boot')).draft;
  assert.equal(remote.answers[0],'A');assert(remote.flags[0]);
  await api('draft',draft,409);
  await api('finish',{...draft,revision:remote.revision});
 }
 assert.equal((await api('history')).length,4);
 await api('practice',{id:'2025-1-1',answer:'B'});
 assert.deepEqual(await api('board'),[{name:'learner',solved:count,attempted:count}]);
 assert.equal((await api('boot')).solved.length,count);
 const expired=await api('start',{ids:['2025-1-1'],mode:0});
 await db.collection('tests').updateOne({_id:expired.id},{$set:{deadline:0}});
 const first=seed.questions.find(q=>q.id===expired.ids[0]);
 await api('draft',{id:expired.id,revision:0,index:0,answers:{},flags:{},visited:{}},409);
 assert.equal((await api('finish',{id:expired.id,answers:{0:first.key.split(' | ')[0].split(' to ')[0]}})).score,0);
 await api('logout',{});await api('session',null,401);await api('login',{name:'owner',password},401);
 await api('login',{name:'owner',password:admin});
 const [user]=await api('admin/users');assert(!user.hash&&!user.salt);
 await api('admin/user',{action:'disable',id:user._id});assert.equal((await api('board')).length,0);
 const q={text:'Test only',topic:'Example',category:'Temporary',number:1,set:1,year:2025,type:'MCQ',marks:1,key:'A',shortcut:'',explanation:'',discussion:'',video:''};
 await api('admin/question',q);
 const id=(await db.collection('questions').findOne({topic:q.topic})).id;
 await api('admin/question',{...q,id,key:'B'});
 await api('admin/reclassify',{topic:q.topic,newTopic:'Moved',category:q.category,newCategory:'Updated'});
 assert.equal((await api('admin/question/'+id)).category,'Updated');
 await api('admin/delete',{kind:'question',id});
 assert.equal(await db.collection('questions').countDocuments({branch:null}),1999);
 await api('logout',{});await api('admin/users',null,401);
 console.log('PASS: seed, keys, role checks, authentication, progress, scoring, expiry, retries, leaderboard and admin changes');
}finally{
 server.kill();await db.dropDatabase();await client.close();
}
