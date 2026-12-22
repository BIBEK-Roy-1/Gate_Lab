import {open} from 'node:fs/promises';
let branches,sections;
const selected=req=>req.user.branch||'CS';
const scope=req=>({branch:selected(req)==='CS'?{$in:[null,'CS']}:selected(req)});
import express from 'express';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import {MongoClient} from 'mongodb';
import {randomBytes,randomUUID,createHash,argon2,timingSafeEqual,randomInt} from 'node:crypto';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {publicQuestion,grade,valid,review} from './grading.js';
const {MONGODB_URI,ADMIN_USERNAME,ADMIN_PASSWORD,GATE_PROXY_SECRET,PORT=3000}=process.env;
if(!MONGODB_URI||!GATE_PROXY_SECRET||GATE_PROXY_SECRET.length<32)throw Error('Missing database or proxy configuration');
const dbClient=new MongoClient(MONGODB_URI,{serverSelectionTimeoutMS:8000});
const db=dbClient.db(process.env.MONGODB_DB||'gate_lab');
const users=db.collection('users'),sessions=db.collection('sessions'),bank=db.collection('questions'),papers=db.collection('papers'),tests=db.collection('tests'),progress=db.collection('progress');
const digest=s=>createHash('sha256').update(s).digest();
const username=s=>typeof s==='string'&&/^[A-Za-z0-9_]{3,30}$/.test(s);
const passwordOk=p=>typeof p==='string'&&p.length>=6&&p.length<=128;
async function hash(password,salt=randomBytes(16).toString('hex')){
 const bytes=await promisify(argon2)('argon2id',{message:Buffer.from(password),nonce:Buffer.from(salt,'hex'),parallelism:1,tagLength:32,memory:19456,passes:2});
 return {salt,hash:bytes.toString('hex')};
}
async function init(){
 await dbClient.connect();
 await users.createIndex({name:1},{unique:true});
 await sessions.createIndex({expires:1},{expireAfterSeconds:0});
 await tests.createIndex({expires:1},{expireAfterSeconds:0});
 await progress.createIndex({user:1,id:1},{unique:true});
 await tests.createIndex({user:1,finished:-1});
 if(!await users.findOne({role:'admin'})){
   if(!username(ADMIN_USERNAME)||!passwordOk(ADMIN_PASSWORD)||ADMIN_PASSWORD.length<16)throw Error('Configure a valid seed admin');
   await users.insertOne({_id:randomUUID(),name:ADMIN_USERNAME.toLowerCase(),role:'admin',...await hash(ADMIN_PASSWORD)});
 }
 if(!await db.collection('meta').findOne({_id:'initial-import'})){
   const seed=JSON.parse(readFileSync(new URL('./seed.json',import.meta.url)));
   for(const [collection,records] of [[bank,seed.questions],[papers,seed.papers]]){
     await collection.bulkWrite(records.map(r=>({updateOne:{filter:{_id:r.id},update:{$setOnInsert:r},upsert:true}})));
   }
   await db.collection('meta').updateOne({_id:'initial-import'},{$setOnInsert:{at:new Date()}},{upsert:true});
 }
 const extra=JSON.parse(readFileSync(new URL('./branches.json',import.meta.url)));
 branches=extra.names;sections=extra.sections;
 await bank.createIndex({branch:1});
 const meta=db.collection('meta'),marker={_id:'branches-2023-26-v1'};
 if(!await meta.findOne(marker)){
   for(const [collection,records] of [[bank,extra.questions],[papers,extra.papers]]){
     for(let i=0;i<records.length;i+=500){
       await collection.bulkWrite(records.slice(i,i+500).map(r=>({updateOne:{filter:{_id:r.id},update:{$setOnInsert:r},upsert:true}})));
     }
   }
   await meta.updateOne(marker,{$setOnInsert:{at:new Date()}},{upsert:true});
 }
}
// Preserve one row per account and question. A retry changes the current
// response but cannot award a second solve or erase a previous success.
function record(user,id,answer,at,correct){
 const newer={$lte:[{$ifNull:['$at',new Date(0)]},at]};
 return {updateOne:{filter:{user,id},upsert:true,update:[{$set:{
  at:{$cond:[newer,at,'$at']},
  answer:{$cond:[newer,{$literal:answer},'$answer']},
  solved:{$or:[{$eq:['$solved',true]},correct]},
  attempted:{$or:[{$eq:['$attempted',true]},answer!==null]}
 }}]}};
}
async function syncTest(t){
 const ops=[];
 for(const [index,answer] of Object.entries(t.answers||{})){
  const r=t.review.results[index];
  if(r)ops.push(record(t.user,r.id,answer,t.finished,!!r.correct&&r.key!=='MTA'));
 }
 if(ops.length)await progress.bulkWrite(ops);
 await tests.updateOne({_id:t._id},{$set:{synced:true},$unset:{expires:1}});
}
async function migrate(){
 const bankById=new Map((await bank.find({},{projection:{id:1,key:1,marks:1,type:1}}).toArray()).map(q=>[q.id,q]));
 for await(const row of progress.find({attempted:{$exists:false}})){
  const q=bankById.get(row.id);
  if(q)await progress.bulkWrite([record(row.user,row.id,row.answer,row.at,grade(q,row.answer).correct&&!publicQuestion(q).bonus)]);
 }
 for await(const t of tests.find({finished:{$type:'date'},synced:{$ne:true}}))await syncTest(t);
}
const app=express();
app.disable('x-powered-by');app.use(helmet());
const fail=(status,message)=>{throw Object.assign(Error(message),{codeHttp:status})};
const check=ok=>{if(!ok)fail(400,'Invalid request. Check your fields.')};
const cookie='__Host-gatelab';
const publicUser=u=>u?{name:u.name,admin:u.role==='admin'}:null;
// A persistent cookie is renewed on each authenticated request.
const lifetime=400*24*3600*1000;
const cookieOptions={secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:lifetime};
app.get('/health',(_,res)=>res.json({ok:true}));
app.use('/api',async(req,res,next)=>{
 res.set('Cache-Control','no-store');
 if(!timingSafeEqual(digest(req.get('x-gate-proxy')||''),digest(GATE_PROXY_SECRET)))fail(403,'Forbidden');
 const token=req.headers.cookie?.match(/(?:^|;\s*)__Host-gatelab=([0-9a-f]{64})(?:;|$)/)?.[1];
 if(token){
  req.sid=digest(token).toString('hex');
  const s=await sessions.findOne({_id:req.sid,$or:[{expires:{$exists:false}},{expires:{$gt:new Date()}}]});
  if(s)req.user=await users.findOne({_id:s.user,disabled:{$ne:true}});
  if(req.user){
   if(s.expires)await sessions.updateOne({_id:req.sid},{$unset:{expires:1}});
   if(req.method==='GET'&&req.path==='/boot')res.cookie(cookie,token,cookieOptions);
  }
 }
 next();
});
const requireAccount=(req,res,next)=>{if(!req.user)fail(401,"Please sign in.");next()};
app.use(express.json({limit:'128kb',strict:true}));
const limiter=rateLimit({windowMs:900000,limit:18,keyGenerator:r=>r.get('x-gate-client')||'shared',standardHeaders:true,legacyHeaders:false,message:{error:'Too many attempts. Try again in 15 minutes.'}});
app.post(['/api/login','/api/signup'],limiter,async(req,res)=>{
 const {name,password}=req.body;
 if(!username(name)||!passwordOk(password))fail(400,'Use 3–30 letters, digits or underscores and a 6–128 character password.');
 const normalized=name.toLowerCase();
 let u;
 if(req.path==='/api/signup'){
   u={_id:randomUUID(),name:normalized,role:'student',...await hash(password)};
   await users.insertOne(u);
 }else{
   u=await users.findOne({name:normalized});
   const test=await hash(password,u?.salt);
   if(!u||u.disabled||!timingSafeEqual(Buffer.from(test.hash,'hex'),Buffer.from(u.hash,'hex')))fail(401,'Invalid username or password.');
 }
 if(req.sid)await sessions.deleteOne({_id:req.sid});
 const token=randomBytes(32).toString('hex');
 await sessions.insertOne({_id:digest(token).toString('hex'),user:u._id,createdAt:new Date()});
 res.cookie(cookie,token,cookieOptions).json(publicUser(u));
});
app.post('/api/logout',async(req,res)=>{
 if(req.sid)await sessions.deleteOne({_id:req.sid});
 res.clearCookie(cookie,{path:'/',secure:true,httpOnly:true,sameSite:'strict'}).json({ok:true});
});
app.use('/api',(req,res,next)=>{
 if(req.user&&req.body?.activeBranch&&req.body.activeBranch!==selected(req)&&req.path!=='/logout')
   fail(409,'Your branch changed on another device. Reload to continue.');
 next();
});
app.post('/api/branch',requireAccount,async(req,res)=>{
 const code=req.body.branch;
 check(typeof code==='string'&&Object.hasOwn(branches,code));
 await users.updateOne({_id:req.user._id},{$set:{branch:code}});
 res.json({branch:code});
});
app.get('/api/scan/:id',requireAccount,async(req,res)=>{
 const q=await bank.findOne({...scope(req),_id:req.params.id},{projection:{scan:1}});
 if(!q?.scan)fail(404,'Scan unavailable.');
 const [pack,start,size]=q.scan;
 check([pack,start,size].every(n=>Number.isSafeInteger(n)&&n>=0)&&size<=3000000);
 const file=await open(new URL('./scans/'+pack+'.bin',import.meta.url),'r');
 try{
  const buffer=Buffer.alloc(size);
  const {bytesRead}=await file.read(buffer,0,size,start);
  if(bytesRead!==size)fail(503,'Scan incomplete.');
  res.json({data:buffer.toString('base64')});
 }finally{await file.close()}
});
app.get('/api/boot',async(req,res)=>{
 if(!req.user)return res.json({connected:true,user:null});
 const rows=await bank.find(scope(req)).toArray();
 const map=new Map(rows.map(q=>[q.id,q]));
 const attempts=req.user?await progress.find({user:req.user._id}).sort({at:1}).toArray():[];
 const active=await tests.findOne({...scope(req),user:req.user._id,finished:null,mode:{$exists:true}},{sort:{deadline:-1}});
 const draft=active&&{id:active._id,deadline:active.deadline,ids:active.set.map(q=>q.id),mode:active.mode,title:active.title,revision:active.revision,...active.draft};
 const activity=await progress.aggregate([
   {$match:{user:req.user._id,attempted:true}},
   {$lookup:{from:'questions',localField:'id',foreignField:'_id',as:'question',pipeline:[{$project:{branch:1,key:1}}]}},
   {$unwind:'$question'},
   {$group:{_id:{$ifNull:['$question.branch','CS']},attempted:{$sum:1},solved:{$sum:{$cond:[{$and:['$solved',{$ne:['$question.key','MTA']},{$ifNull:['$question.key',false]}]},1,0]}}}}
 ]).toArray();
 res.json({branch:selected(req),branches,sections,activity,connected:true,user:publicUser(req.user),draft,layout:req.user.layout,questions:rows.map(publicQuestion),papers:await papers.find(scope(req),{projection:{_id:0}}).sort({year:-1}).toArray(),
 solved:attempts.filter(x=>x.solved&&map.get(x.id)?.key&&map.get(x.id).key!=='MTA').map(x=>x.id),
 attempts:attempts.filter(x=>map.has(x.id)&&x.answer!=null).map(x=>[x.id,x.answer,grade(map.get(x.id),x.answer)])});
});
app.post('/api/layout',requireAccount,async(req,res)=>{
 const {view,space,accent,size,order,hidden,theme=req.user.layout?.theme||'System'}=req.body;
 check(['System','Light','Dark'].includes(theme));
 const allowed=['progress','tools','topic','mock','year'];
 check(['Cards','List'].includes(view)&&['Comfortable','Compact'].includes(space)&&['Violet','Ocean','Forest','Berry'].includes(accent)&&['Standard','Large'].includes(size));
 for(const values of [order,hidden])check(Array.isArray(values)&&new Set(values).size===values.length&&values.every(v=>allowed.includes(v)));
 check(order.length===allowed.length&&hidden.length<allowed.length);
 const layout={view,space,accent,size,order,hidden,theme};
 await users.updateOne({_id:req.user._id},{$set:{layout}});
 res.json({layout});
});
app.get('/api/session',requireAccount,(req,res)=>res.json(publicUser(req.user)));
app.post('/api/practice',requireAccount,async(req,res)=>{
 const {id,answer}=req.body;check(typeof id==='string');
 const q=await bank.findOne({...scope(req),_id:id});check(q);
 if(answer===null){
   await progress.bulkWrite([record(req.user._id,id,null,new Date(),false)]);
   return res.json({ok:true});
 }
 check(valid(q,answer));
 await progress.bulkWrite([record(req.user._id,id,answer,new Date(),grade(q,answer).correct&&q.key!=='MTA')]);
 res.json(grade(q,answer));
});
function rapid(rows){
 const sums=[[]];
 for(let i=rows.length-1;i>=0;i--){
  const j=randomInt(i+1);[rows[i],rows[j]]=[rows[j],rows[i]];
  const q=rows[i];
  for(let n=10;n>=q.marks;n--)if(!sums[n]&&sums[n-q.marks])sums[n]=[...sums[n-q.marks],q];
  if(sums[10])return sums[10].sort((a,b)=>Number(b.topic==='General Aptitude')-Number(a.topic==='General Aptitude'));
 }
 fail(409,'Not enough graded questions for a rapid test.');
}
const signed=(req,res,next)=>{if(!req.user)fail(401,'Please sign in again.');next()};
app.post('/api/start',signed,async(req,res)=>{
 const {mode,ids}=req.body;
 check([0,1,2,3].includes(mode)&&Array.isArray(ids)&&ids.length>0&&ids.length<=300&&ids.every(id=>typeof id==='string')&&new Set(ids).size===ids.length);
 let set;
 if(mode===0)set=rapid(await bank.find({...scope(req),key:{$nin:[null,'MTA','']},marks:{$in:[1,2]}}).toArray());
 else{
  const rows=await bank.find({...scope(req),_id:{$in:ids}}).toArray();
  set=ids.map(id=>rows.find(x=>x.id===id));
  check(set.every(q=>q?.key));
 }
 const deadline=Date.now()+Math.ceil(set.reduce((s,q)=>s+q.marks,0)*1.8)*60000;
 const title=['Rapid test',set[0].category,set[0].topic,'GATE '+set[0].year+' · '+selected(req)+' Set '+set[0].set][mode];
 const test={branch:selected(req),_id:randomUUID(),user:req.user._id,set,mode,title,deadline,revision:0,finished:null,expires:new Date(deadline+86400000)};
 await tests.insertOne(test);
 res.json({id:test._id,ids:set.map(q=>q.id),deadline});
});
function validateAnswers(set,answers){
 check(answers&&typeof answers==='object'&&!Array.isArray(answers));
 check(Object.entries(answers).every(([i,v])=>/^(0|[1-9]\d*)$/.test(i)&&set[i]&&valid(set[i],v)));
}
app.post('/api/draft',signed,async(req,res)=>{
 const {id,answers,index,flags,visited,revision}=req.body;
 check(typeof id==='string'&&Number.isInteger(revision));
 const match={...scope(req),_id:id,user:req.user._id,finished:null,revision};
 const t=await tests.findOne(match);
 if(t&&Date.now()>t.deadline)fail(409,'Time expired. Submitting saved answers.');
 if(!t)fail(409,'Test changed on another device. Reload to continue.');
 validateAnswers(t.set,answers);
 check(Number.isInteger(index)&&t.set[index]);
 for(const obj of [flags,visited])check(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.entries(obj).every(([k,v])=>/^\d+$/.test(k)&&t.set[k]&&typeof v==='boolean'));
 const write=await tests.updateOne(match,{$set:{draft:{answers,index,flags,visited}},$inc:{revision:1}});
 if(!write.modifiedCount)fail(409,'Test changed on another device. Reload to continue.');
 res.json({revision:revision+1});
});
app.post('/api/finish',signed,async(req,res)=>{
 const {id,answers,revision}=req.body;
 check(typeof id==='string');
 const match={...scope(req),_id:id,user:req.user._id};
 let test=await tests.findOne(match);
 if(!test)fail(404,'Test not found.');
 if(!test.finished){
  const submitted=Date.now()>test.deadline?(test.draft?.answers||{}):answers;
  validateAnswers(test.set,submitted);
  const result=review(test.set,submitted);
  const summary=test.set.map(({topic,marks,type,key})=>({topic,marks,type,bonus:key==='MTA'}));
  if(revision!==undefined)check(Number.isInteger(revision));
  await tests.updateOne({...match,finished:null,revision:revision??{$in:[0,null]}},{
    $set:{finished:new Date(),score:result.score,review:result,answers:submitted,summary,flags:test.draft?.flags||{}},
    $unset:{set:1,expires:1,draft:1}
  });
  test=await tests.findOne(match);
  if(!test?.finished)fail(409,'Test changed on another device. Reload to continue.');
 }
 if(!test.synced)await syncTest(test);
 res.json({...test.review,answers:test.answers});
});
app.get('/api/history',signed,async(req,res)=>{
 const rows=await tests.find({...scope(req),user:req.user._id,finished:{$type:'date'}},{projection:{title:1,score:1,finished:1,mode:1,summary:1,'review.results.points':1,'review.results.id':1,answers:1}}).sort({finished:-1}).limit(30).toArray();
 res.json(rows.map(t=>({id:t._id,title:t.title||'Past test',mode:t.mode,score:t.score,finished:t.finished,summary:t.summary,
 results:t.review.results.map((r,i)=>({...r,answered:t.answers?.[i]!==undefined}))})));
});
app.get('/api/board',signed,async(req,res)=>{
 const rows=await progress.aggregate([
  {$match:{attempted:true}},
  {$lookup:{from:'questions',localField:'id',foreignField:'_id',as:'q',pipeline:[{$match:scope(req)},{$project:{key:1}}]}},{$unwind:'$q'},
  {$group:{_id:'$user',attempted:{$sum:1},solved:{$sum:{$cond:[{$and:['$solved',{$ne:['$q.key','MTA']},{$ifNull:['$q.key',false]}]},1,0]}}}},
  {$lookup:{from:'users',localField:'_id',foreignField:'_id',as:'account'}},{$unwind:'$account'},
  {$match:{'account.disabled':{$ne:true},'account.role':'student'}},{$sort:{solved:-1,attempted:-1,'account.name':1}},{$limit:100},
  {$project:{_id:0,name:'$account.name',solved:1,attempted:1}}
 ]).toArray();res.json(rows);
});
app.use('/api/admin',signed,(req,res,next)=>{if(req.user.role!=='admin')fail(403,'Administrator access required.');next()});
const str=(v,max=100)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const int=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
const link=v=>str(v,1000)&&/^https:\/\/[a-z0-9.-]+\//i.test(v);
app.get('/api/admin/question/:id',async(req,res)=>{
 const q=await bank.findOne({...scope(req),_id:req.params.id});if(!q)fail(404,'Question not found.');res.json(q);
});
app.post('/api/admin/question',async(req,res)=>{
 const {id,topic,category,year,set,number,type,marks,text,key,explanation,shortcut,discussion,video,useText}=req.body;
 check(str(topic)&&str(category)&&str(text,20000)&&int(year,1990,2100)&&int(set,1,99)&&int(number,1,9999));
 check(['MCQ','NAT','MSQ','Practice'].includes(type));
 check([explanation,shortcut].every(s=>typeof s==='string'&&s.length<=10000)&&(!discussion||link(discussion))&&(!video||typeof video==='string'&&/^[\w-]{11}$/.test(video)));
 if(type!=='Practice'){
  check([1,2].includes(marks)&&str(key,150));
  if(key!=='MTA')check(key.split(' | ').every(a=>{
    if(type!=='NAT')return valid({type},a);
    const r=a.split(' to ');return r.length<=2&&r.every(n=>valid({type},n))&&Number(r[0])<=Number(r.at(-1));
  }));
 }
 const q={topic:topic.trim(),category:category.trim(),year,set,number,type,text,explanation,shortcut,discussion,video,
 marks:type==='Practice'?null:marks,key:type==='Practice'?null:key,filterType:type==='Practice'?'Written response':type};
 if(req.body.section!==undefined){
   const code=req.body.section;
   check(typeof code==='string'&&(!code||(Object.hasOwn(sections,code)&&code.startsWith(selected(req).split('-')[0]+'-'))));
   q.section=code;
 }
 if(id){
   check(str(id));if(useText)q.images=[];
   check((await bank.updateOne({...scope(req),_id:id},{$set:q})).matchedCount);
 }else{
   q.id=randomUUID();await bank.insertOne({branch:selected(req),...q,_id:q.id,images:[]});
 }
 res.json({ok:true});
});
app.post('/api/admin/reclassify',async(req,res)=>{
 const {topic,category,newTopic,newCategory}=req.body;
 check(str(topic)&&str(newTopic)&&(!category||str(category)&&str(newCategory)));
 const query={topic},changes={topic:newTopic.trim()};
 if(category){query.category=category;changes.category=newCategory.trim()}
 const result=await bank.updateMany({...query,...scope(req)},{$set:changes});
 res.json({count:result.modifiedCount});
});
app.post('/api/admin/paper',async(req,res)=>{
 const {id,year,set,pages,url}=req.body;
 check(int(year,1990,2100)&&int(set,1,99)&&int(pages,1,5000)&&(link(url)||str(id)&&url===''));
 if(id){check(str(id));check((await papers.updateOne({...scope(req),_id:id},{$set:{year,set,pages,url}})).matchedCount)}
 else{const uuid=randomUUID();await papers.insertOne({branch:selected(req),_id:uuid,id:uuid,year,set,pages,url})}
 res.json({ok:true});
});
app.get('/api/admin/users',async(_,res)=>res.json(await users.find({role:'student'},{projection:{name:1,disabled:1}}).toArray()));
app.post('/api/admin/user',async(req,res)=>{
 const {id,action}=req.body;
 check(str(id)&&['disable','enable','reset','delete'].includes(action));
 const query={_id:id,role:'student'};
 check(await users.findOne(query));
 if(action==='reset')await tests.deleteMany({...scope(req),user:id});
 if(action==='delete')await tests.deleteMany({user:id});
 if(action==='delete'){
  await users.deleteOne(query);await progress.deleteMany({user:id});
 }else if(action!=='reset')await users.updateOne(query,{$set:{disabled:action==='disable'}});
 if(action!=='reset')await sessions.deleteMany({user:id});
 res.json({ok:true});
});
app.post('/api/admin/delete',async(req,res)=>{
 const {id,kind}=req.body;check(str(id)&&['question','paper'].includes(kind));
 check((await (kind==='question'?bank:papers).deleteOne({...scope(req),_id:id})).deletedCount);
 if(kind==='question')await progress.deleteMany({id});
 res.json({ok:true});
});
app.use((_,res)=>res.status(404).json({error:'Not found'}));
app.use((err,req,res,next)=>{
 const status=err.code===11000?409:err.codeHttp||err.status||500;
 res.status(status).json({error:err.code===11000?'That name is unavailable.':err.codeHttp?err.message:'Unable to process the request.'});
});
try{
 await init();await migrate();
 app.listen(Number(PORT),'0.0.0.0',()=>console.log('GATE API ready'));
}catch (error) {
    console.error("Startup failed:", error.name);
    console.error('Check database access, seed files and administrator configuration.');
    process.exit(1);
}
