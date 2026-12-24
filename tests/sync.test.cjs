const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
// Exercise the actual pure merge code without initializing auth or network.
const source=fs.readFileSync(require.resolve('../sync.js'),'utf8');
const mergeSource=source.slice(source.indexOf('  function mergeById('),source.indexOf('  // ── STATE'));
const context=vm.createContext({Date});vm.runInContext(mergeSource,context);
const merge=(...args)=>JSON.parse(JSON.stringify(context.merge(...args)));
test('newer food edits survive stale remote and unrelated library edits',()=>{
  const local=[{id:'a',calories:200,updatedAt:20},{id:'b',calories:10,updatedAt:1}];
  const remote=[{id:'a',calories:100,updatedAt:10},{id:'b',calories:30,updatedAt:30}];
  const result=merge('ft_library',local,remote,false);
  assert.equal(result.find(f=>f.id==='a').calories,200);assert.equal(result.find(f=>f.id==='b').calories,30);
});
test('archive revisions beat stale records; newer restores beat archives',()=>{
  const archive={id:1,archived:true,updatedAt:10};
  assert.equal(merge('ft_library',[archive],[{id:1}],false)[0].archived,true);
  assert.equal(merge('ft_library',[archive],[{id:1,archived:false,updatedAt:20}],true)[0].archived,false);
});
test('legacy rows without revisions follow the known newer blob',()=>{
  assert.equal(merge('ft_library',[{id:1,name:'local'}],[{id:1,name:'remote'}],true)[0].name,'local');
});

test('sleep edits, soft deletion and undo survive stale device merges',()=>{
  const original={id:'sleep',bedDate:'2026-11-12',wakeDate:'2026-11-13',hours:8};
  const edited={...original,hours:7.5,updatedAt:10};
  assert.equal(merge('ft_sleep_logs',[edited],[original],false)[0].hours,7.5);
  const deleted={...edited,deleted:true,updatedAt:20};
  assert.equal(merge('ft_sleep_logs',[deleted],[edited],false)[0].deleted,true);
  const restored={...deleted,deleted:false,updatedAt:30};
  assert.equal(merge('ft_sleep_logs',[deleted],[restored],true)[0].deleted,false);
});

test('workout exercise details and calorie-only metadata survive concurrent merges',()=>{
  const local={d:{date:'d',updatedAt:10,meals:[{id:'quick',calories:450,nutritionMode:'calories',standalone:true,updatedAt:10}],workouts:[{id:'workout',exercises:[{name:'Squat',sets:3,reps:8,weight:100,unit:'lb'}],updatedAt:10}]}};
  const remote={d:{date:'d',updatedAt:20,waterOz:32,meals:[],workouts:[{id:'workout',updatedAt:5}]}};
  const result=merge('ft_days',local,remote,false).d;
  assert.equal(result.meals[0].nutritionMode,'calories');
  assert.equal(result.workouts[0].exercises[0].sets,3);
  assert.equal(result.waterOz,32);
});
test('same-day distinct log additions and per-log edits survive merging',()=>{
  const local={d:{date:'d',updatedAt:10,meals:[{id:1,quantity:2,updatedAt:10}],workouts:[]}};
  const remote={d:{date:'d',updatedAt:20,meals:[{id:1,quantity:1,updatedAt:5},{id:2,quantity:3,updatedAt:20}],workouts:[]}};
  const result=merge('ft_days',local,remote,false).d.meals;
  assert.equal(result.length,2);assert.equal(result.find(x=>x.id===1).quantity,2);
});
test('meal deletion tombstones still prevent resurrection',()=>{
  const local={d:{date:'d',updatedAt:Date.now(),meals:[],removed:{1:Date.now()}}};
  const remote={d:{date:'d',updatedAt:1,meals:[{id:1,quantity:1}]}};
  assert.equal(merge('ft_days',local,remote,true).d.meals.length,0);
});

function syncHarness() {
  const storage=new Map(), timers=[];
  const sandbox=vm.createContext({Date,JSON,URLSearchParams,Promise,location:{search:'',pathname:'/'},window:{},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
    setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:()=>{}});
  const prefix=source.slice(source.indexOf("  'use strict';"),source.indexOf('  // ── PUBLIC API'));
  vm.runInContext(prefix+`;var api={state:()=>({})};
    globalThis.harness={
      configure:(c)=>{client=c;session={user:{id:'test-user'}};hydrated=true;},
      write:(key,value)=>{localSave(key,value);localStamp(key,Date.now());},
      read:localLoad,setup:setupRealtime,queue:queuePush,flush,
      pending:()=>pending,onRemote:(fn)=>remoteHandlers.push(fn)
    };`,sandbox);
  return {h:sandbox.harness,timers};
}
test('realtime merges incoming records with pending local edits and queues the union',()=>{
  const {h}=syncHarness();let receive,emitted;
  const channel={on:(_event,_filter,fn)=>{receive=fn;return channel;},subscribe:()=>channel};
  h.configure({channel:()=>channel});
  h.write('ft_library',[{id:'a',calories:200,updatedAt:20}]);
  h.queue('ft_library',[{id:'a',calories:200,updatedAt:20}]);
  h.onRemote((key,value)=>emitted=value);h.setup();
  receive({new:{key:'ft_library',env:'live',updated_at:new Date().toISOString(),value:[{id:'a',calories:100,updatedAt:10},{id:'b',calories:50,updatedAt:30}]}});
  assert.equal(emitted.find(f=>f.id==='a').calories,200);
  assert.equal(h.read('ft_library').length,2);
  assert.equal(h.pending().ft_library.length,2);
});
test('a failed cloud push retains data for retry',async()=>{
  const {h,timers}=syncHarness();
  h.configure({from:()=>({upsert:()=>Promise.resolve({error:{message:'offline'}})})});
  h.queue('ft_library',[{id:'a',calories:200,updatedAt:20}]);h.flush('ft_library');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.pending().ft_library[0].calories,200);
  assert.ok(timers.length>=2);
});

test('a permanently deleted food stays deleted against stale copies',()=>{
  const food={id:'banana',name:'Banana',archived:true,updatedAt:10};
  const gone={id:'banana',deleted:true,updatedAt:20};
  assert.equal(merge('ft_library',[gone],[food],false)[0].deleted,true);
  assert.equal(merge('ft_library',[food],[gone],true)[0].deleted,true);
});

// ── Egress regressions (from the Supabase days) ─────────────────────────────────────────────
// Postgres jsonb returns object keys shorter-first, then bytewise. The fake
// server stores every upsert that way, like the real one, and echoes it back
// through realtime, so a client that compares key order sees "changes" forever.
function jsonbOrder(v){
  if(Array.isArray(v))return v.map(jsonbOrder);
  if(v&&typeof v==='object'){const out={};Object.keys(v).sort((a,b)=>a.length-b.length||(a<b?-1:a>b?1:0)).forEach(k=>out[k]=jsonbOrder(v[k]));return out;}
  return v;
}
const clone=v=>JSON.parse(JSON.stringify(v));
function fakeServer(){
  const server={rows:new Map(),subs:[],log:{upserts:[],selects:[],inKeys:[]}};
  server.client=()=>({
    from:()=>({
      select(cols){let keys=null;const q={eq:()=>q,in:(_c,k)=>{keys=k;server.log.inKeys.push(k);return q;},
        then(ok,bad){server.log.selects.push(cols);const data=[...server.rows.values()].filter(r=>!keys||keys.includes(r.key))
          .map(r=>cols.includes('value')?{key:r.key,value:clone(r.value),updated_at:r.updated_at}:{key:r.key,updated_at:r.updated_at});
          return Promise.resolve({data,error:null}).then(ok,bad);}};return q;},
      upsert(row){server.log.upserts.push(row.key);const stored={key:row.key,env:row.env,value:jsonbOrder(clone(row.value)),updated_at:row.updated_at};
        server.rows.set(row.key,stored);Promise.resolve().then(()=>server.subs.forEach(fn=>fn({new:clone(stored)})));return Promise.resolve({error:null});},
    }),
    channel:()=>{const ch={on:(_e,_f,fn)=>{server.subs.push(fn);return ch;},subscribe:cb=>{if(cb)cb('SUBSCRIBED');return ch;}};return ch;},
    removeChannel:()=>{},
  });
  return server;
}
function clockedHarness(clock){
  const storage=new Map(),timers=[];let seq=0;
  class FakeDate extends Date{constructor(...a){if(a.length)super(...a);else super(clock.t);}static now(){return clock.t;}}
  const sandbox=vm.createContext({Date:FakeDate,JSON,URLSearchParams,Promise,console:{warn:()=>{}},location:{search:'',pathname:'/'},window:{},
    localStorage:{getItem:k=>storage.has(k)?storage.get(k):null,setItem:(k,v)=>storage.set(k,String(v))},
    setTimeout:(fn,ms)=>{const id=++seq;timers.push({id,fn,at:clock.t+(ms||0)});return id;},
    clearTimeout:id=>{const i=timers.findIndex(t=>t.id===id);if(i>=0)timers.splice(i,1);}});
  const prefix=source.slice(source.indexOf("  'use strict';"),source.indexOf('  // ── PUBLIC API'));
  vm.runInContext(prefix+`;var api={state:()=>({})};
    globalThis.harness={
      connect:(c)=>{client=c;session={user:{id:'test-user'}};},
      write:(key,value,ts)=>{localSave(key,value);localStamp(key,ts||Date.now());},
      read:localLoad,pullAll,setup:setupRealtime,queue:queuePush,
      refresh:typeof refresh==='function'?refresh:null,
      status:()=>status,
    };`,sandbox);
  return {h:sandbox.harness,timers};
}
const settle=()=>new Promise(r=>setImmediate(r));
async function advance(clock,harnesses,ms){
  const end=clock.t+ms;
  for(let guard=0;guard<10000;guard++){
    await settle();
    let next=null,owner=null;
    for(const x of harnesses)for(const t of x.timers)if(t.at<=end&&(!next||t.at<next.at)){next=t;owner=x;}
    if(!next)break;
    owner.timers.splice(owner.timers.indexOf(next),1);
    clock.t=Math.max(clock.t,next.at);next.fn();
  }
  clock.t=end;await settle();
}
function diary(days){
  const out={};const base=Date.parse('2026-11-01T00:00:00Z');
  for(let i=0;i<days;i++){const date=new Date(base+i*864e5).toISOString().slice(0,10);
    // Key order exactly as mergeDay() emits it.
    out[date]={date,meals:[{id:'m'+i,name:'Oats',calories:300+i,protein:10,updatedAt:base+i}],workouts:[],waterOz:64,weight:180,removed:{},updatedAt:base+i};}
  return out;
}

test('pull + realtime echo never loops on jsonb key order',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();const days=diary(30);
  server.rows.set('ft_days',{key:'ft_days',env:'live',value:jsonbOrder(clone(days)),updated_at:new Date(clock.t-1000).toISOString()});
  const a=clockedHarness(clock);a.h.connect(server.client());a.h.write('ft_days',days,clock.t-5000);
  await a.h.pullAll();a.h.setup();
  await advance(clock,[a],120000);
  assert.ok(server.log.upserts.length<=1,'upserts: '+server.log.upserts.length);
  const after=server.log.upserts.length;
  // Each later full pull (sign-in, reconnect) must find nothing to re-upload.
  for(let i=0;i<5;i++){await a.h.pullAll();await advance(clock,[a],30000);}
  assert.equal(server.log.upserts.length,after);
});

test('a real edit is pushed once and its echo does not bounce',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();const days=diary(5);
  server.rows.set('ft_days',{key:'ft_days',env:'live',value:jsonbOrder(clone(days)),updated_at:new Date(clock.t-1000).toISOString()});
  const a=clockedHarness(clock);a.h.connect(server.client());a.h.write('ft_days',days,clock.t-5000);
  await a.h.pullAll();a.h.setup();await advance(clock,[a],5000);
  const edited=clone(days);edited['2026-11-03'].waterOz=80;edited['2026-11-03'].updatedAt=clock.t;
  a.h.write('ft_days',edited);a.h.queue('ft_days',edited);
  await advance(clock,[a],60000);
  assert.equal(server.log.upserts.length,1);
  assert.equal(server.rows.get('ft_days').value['2026-11-03'].waterOz,80);
});

test('steady-state refresh asks only for timestamps, then fetches just the changed key',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();const ts=new Date(clock.t-1000).toISOString();
  server.rows.set('ft_days',{key:'ft_days',env:'live',value:jsonbOrder(diary(3)),updated_at:ts});
  server.rows.set('ft_profile',{key:'ft_profile',env:'live',value:{name:'A'},updated_at:ts});
  const a=clockedHarness(clock);a.h.connect(server.client());
  await a.h.pullAll();await advance(clock,[a],2000);
  server.log.selects.length=0;
  a.h.refresh(true);await advance(clock,[a],2000);
  assert.deepEqual(server.log.selects,['key,updated_at']);
  assert.equal(server.log.upserts.length,0);
  server.rows.set('ft_profile',{key:'ft_profile',env:'live',value:{name:'B'},updated_at:new Date(clock.t).toISOString()});
  a.h.refresh(true);await advance(clock,[a],2000);
  assert.deepEqual(server.log.selects,['key,updated_at','key,updated_at','key,value,updated_at']);
  assert.deepEqual([...server.log.inKeys.at(-1)],['ft_profile']);
  assert.equal(a.h.read('ft_profile').name,'B');
});

test('circuit breaker pauses a key that keeps changing, then resumes',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();
  const a=clockedHarness(clock);a.h.connect(server.client());
  await a.h.pullAll();
  for(let i=0;i<20;i++){a.h.queue('ft_profile',{n:i});await advance(clock,[a],2000);}
  assert.equal(server.log.upserts.length,6);
  assert.equal(a.h.status(),'error');
  await advance(clock,[a],5*60*1000);
  assert.equal(server.log.upserts.length,7);
  assert.equal(server.rows.get('ft_profile').value.n,19);
});

test('two devices converge without ping-pong',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();const days=diary(10);
  server.rows.set('ft_days',{key:'ft_days',env:'live',value:jsonbOrder(clone(days)),updated_at:new Date(clock.t-1000).toISOString()});
  const a=clockedHarness(clock),b=clockedHarness(clock);
  a.h.connect(server.client());b.h.connect(server.client());
  const da=clone(days);da['2026-11-02'].meals.push({id:'a1',calories:100,updatedAt:clock.t});da['2026-11-02'].updatedAt=clock.t;
  const db=clone(days);db['2026-11-02'].meals.push({id:'b1',calories:200,updatedAt:clock.t+1});db['2026-11-02'].updatedAt=clock.t+1;
  a.h.write('ft_days',da);b.h.write('ft_days',db);
  await a.h.pullAll();a.h.setup();await b.h.pullAll();b.h.setup();
  await advance(clock,[a,b],120000);
  assert.ok(server.log.upserts.length<=4,'upserts: '+server.log.upserts.length);
  const ids=v=>v['2026-11-02'].meals.map(m=>m.id).sort();
  assert.deepEqual(ids(a.h.read('ft_days')),['a1','b1','m1']);
  assert.deepEqual(ids(b.h.read('ft_days')),['a1','b1','m1']);
  const n=server.log.upserts.length;await advance(clock,[a,b],120000);
  assert.equal(server.log.upserts.length,n);
});

test('a realtime reconnect settles instead of rejoining every few seconds',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();let joins=0;const live=[];
  const base=server.client();
  const client={...base,
    channel:()=>{joins++;const ch={cb:null,on:(_e,_f,fn)=>{server.subs.push(fn);return ch;},subscribe:cb=>{ch.cb=cb;live.push(ch);cb('SUBSCRIBED');return ch;}};return ch;},
    // Like supabase-js: removing a channel reports CLOSED to its subscriber.
    removeChannel:ch=>{ch.cb&&ch.cb('CLOSED');}};
  const a=clockedHarness(clock);a.h.connect(client);
  await a.h.pullAll();a.h.setup();
  live.at(-1).cb('CHANNEL_ERROR'); // one dropped socket
  await advance(clock,[a],10*60*1000);
  assert.ok(joins<=3,'joins: '+joins);
});

test('past the daily data ceiling the device stops downloading until tomorrow',async()=>{
  const clock={t:Date.parse('2026-12-10T12:00:00Z')};
  const server=fakeServer();
  server.rows.set('ft_profile',{key:'ft_profile',env:'live',value:{big:'x'.repeat(1024*1024)},updated_at:new Date(clock.t).toISOString()});
  const a=clockedHarness(clock);a.h.connect(server.client());
  for(let i=0;i<40;i++){await a.h.pullAll();}
  const pulls=server.log.selects.length;
  assert.ok(pulls<=26&&pulls>=24,'pulls: '+pulls);
  assert.equal(a.h.status(),'error');
  await a.h.pullAll();assert.equal(server.log.selects.length,pulls);
  clock.t+=24*3600*1000;
  await a.h.pullAll();assert.equal(server.log.selects.length,pulls+1);
});

test('a refused write merges and retries at once, without a breaker strike',async()=>{
  const clock={t:Date.parse('2026-12-24T12:00:00Z')};
  const server=fakeServer();const base=server.client();let refuse=0,tries=0;
  const client={...base,from:()=>{const t=base.from();return {...t,upsert:row=>{tries++;return refuse-->0?Promise.resolve({error:{code:'conflict',message:'Merging'}}):t.upsert(row);}};}};
  const a=clockedHarness(clock);a.h.connect(client);await a.h.pullAll();
  for(let i=0;i<4;i++){refuse=3;a.h.write('ft_profile',{n:i});a.h.queue('ft_profile',{n:i});await advance(clock,[a],5000);assert.equal(server.rows.get('ft_profile').value.n,i);assert.equal(a.h.status(),'synced');}
  assert.equal(tries,16);
  // Refused forever: it must slow down, not spin.
  refuse=1e9;tries=0;a.h.write('ft_profile',{n:99});a.h.queue('ft_profile',{n:99});await advance(clock,[a],60000);
  assert.ok(tries<=12,'tries: '+tries);assert.equal(a.h.status(),'error');
});

test('failed uploads while offline do not pause syncing after reconnecting',async()=>{
  const clock={t:Date.parse('2026-12-24T12:00:00Z')};
  const server=fakeServer();const base=server.client();let offline=false;
  const client={...base,from:()=>{const t=base.from();return {...t,upsert:row=>offline?Promise.resolve({error:{code:'unavailable',message:'offline'}}):t.upsert(row)};}};
  const a=clockedHarness(clock);a.h.connect(client);await a.h.pullAll();offline=true;
  for(let i=0;i<10;i++){a.h.write('ft_profile',{n:i});a.h.queue('ft_profile',{n:i});await advance(clock,[a],2000);}
  offline=false;await a.h.pullAll();await advance(clock,[a],2000);
  assert.equal(server.rows.get('ft_profile').value.n,9);assert.equal(a.h.status(),'synced');
});
