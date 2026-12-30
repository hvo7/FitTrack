/* Two real browsers, the real built app, and the Firebase emulators (real
 * security rules, no cloud account). Covers what unit tests cannot: sign-in,
 * live updates both ways, offline edits, migration of on-device data, rules.
 *
 *   node build.js
 *   npx firebase-tools emulators:exec --project demo-fittrack "node tests/firebase-smoke.cjs"
 */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../dist-web');
const PROJECT='demo-fittrack',DB=`http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const config=`window.FT_CONFIG={FIREBASE:{apiKey:'demo',projectId:'${PROJECT}',authDomain:'x',appId:'x',emulator:{auth:'http://127.0.0.1:9099',host:'127.0.0.1',port:8080}}};`;
const types={'.css':'text/css','.js':'text/javascript','.html':'text/html'};
const admin={Authorization:'Bearer owner'};
const until=async(what,fn,ms=15000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await new Promise(r=>setTimeout(r,100));}throw new Error('Timed out: '+what+' (last: '+last+')');};

// A real local server: Chrome refuses to let a mocked page call the emulators.
const server=require('node:http').createServer((req,res)=>{
  const name=new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html');
  if(name==='/config.js'){res.setHeader('Content-Type','text/javascript');return res.end(config);}
  const file=path.join(root,name);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',types[path.extname(name)]||'application/octet-stream');res.end(fs.readFileSync(file));
});

async function device(browser,seed){
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.addInitScript(s=>{if(localStorage.getItem('__seeded'))return;localStorage.setItem('__seeded','1');for(const [k,v] of Object.entries(s))localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v));},seed);
  const page=await context.newPage();page.errors=[];page.on('pageerror',e=>page.errors.push(String(e)));if(process.env.SMOKE_DEBUG){page.on('console',m=>console.log('  [console]',m.text().slice(0,300)));page.on('requestfailed',r=>console.log('  [failed]',r.url().slice(0,120),r.failure()?.errorText));}
  await page.goto('http://127.0.0.1:4173/');
  await page.waitForFunction(()=>FTSync.state().status==='signed-out');
  return {context,page,get:k=>page.evaluate(k=>FTSync.load(k,null),k),status:()=>page.evaluate(()=>FTSync.state().status)};
}
const today=new Date().toISOString().slice(0,10);
const day=(date,meals,extra={})=>({date,meals,workouts:[],waterOz:0,weight:null,removed:{},updatedAt:Date.now()-60000,...extra});
const meal=(id,name)=>({id,name,calories:100,protein:1,carbs:1,fat:1,updatedAt:Date.now()-60000});
const ids=d=>((d&&d['2026-12-01'])||{meals:[]}).meals.map(m=>m.id).sort().join();
const addMeal=(d,id)=>d.page.evaluate(([id])=>{const days=FTSync.load('ft_days',{});const x=days['2026-12-01'];x.meals=[...x.meals,{id,name:id,calories:5,updatedAt:Date.now()}];x.updatedAt=Date.now();FTSync.save('ft_days',days);},[id]);

(async()=>{
  await new Promise(r=>server.listen(4173,'127.0.0.1',r));
  const browser=await chromium.launch();
  try{
    // Two devices that drifted apart while the old provider was refusing them.
    // The desktop signs in first but the phone holds the newer profile.
    const old=String(Date.now()-864e5*3),newer=String(Date.now()-864e5);
    const desktop=await device(browser,{ft_profile:{name:'Old',goals:{calories:1000}},ft_profile__ts:old,ft_days:{'2026-12-01':day('2026-12-01',[meal('shared','Shared'),meal('desk','Desk')])},ft_days__ts:old,ft_library:[{id:'f1',name:'Oats',updatedAt:1}],ft_library__ts:old});
    const phone=await device(browser,{ft_profile:{name:'New',goals:{calories:2000}},ft_profile__ts:newer,ft_days:{'2026-12-01':day('2026-12-01',[meal('shared','Shared'),meal('phone','Phone')])},ft_days__ts:newer});

    // Real sign-up through the dialog, then sign-in on the second device.
    await desktop.page.locator('.sync-pill').first().click();
    await desktop.page.getByRole('button',{name:'Create account'}).click();
    await desktop.page.locator('input[type=email]').fill('a@example.com');
    await desktop.page.locator('input[type=password]').fill('hunter22');
    await desktop.page.getByRole('button',{name:'Sign up'}).click();
    if(process.env.SMOKE_DEBUG){await new Promise(r=>setTimeout(r,3000));console.log(await desktop.page.evaluate(()=>FTSync.state()),await desktop.page.locator('[role=alert]').allTextContents());}
    await until('desktop synced',async()=>await desktop.status()==='synced');
    const wrong=await phone.page.evaluate(()=>FTSync.signIn('a@example.com','nope-nope').catch(e=>e.message));
    assert.match(wrong,/don’t match an account/);
    await phone.page.evaluate(()=>FTSync.signIn('a@example.com','hunter22').then(()=>{}));
    await until('phone holds both sides',async()=>ids(await phone.get('ft_days'))==='desk,phone,shared');
    await until('desktop holds both sides',async()=>ids(await desktop.get('ft_days'))==='desk,phone,shared');
    for(const d of [desktop,phone]){
      await until('newest profile wins',async()=>(await d.get('ft_profile')).name==='New');
      await until('library arrives',async()=>(await d.get('ft_library')).some(f=>f.id==='f1'));
    }
    console.log('ok  migration: both devices end with the union of their data');

    let t=Date.now();await addMeal(phone,'live1');
    await until('phone edit on desktop',async()=>ids(await desktop.get('ft_days')).includes('live1'));
    console.log('ok  phone -> desktop in '+(Date.now()-t)+' ms');
    t=Date.now();await addMeal(desktop,'live2');
    await until('desktop edit on phone',async()=>ids(await phone.get('ft_days')).includes('live2'));
    console.log('ok  desktop -> phone in '+(Date.now()-t)+' ms');

    await Promise.all([addMeal(phone,'race1'),addMeal(desktop,'race2')]);
    for(const d of [desktop,phone])await until('simultaneous edits both survive',async()=>/race1.*race2/.test(ids(await d.get('ft_days'))),30000);
    console.log('ok  simultaneous edits both survive');

    await phone.context.setOffline(true);
    await addMeal(phone,'offline1');await addMeal(desktop,'meanwhile');
    await new Promise(r=>setTimeout(r,8000));
    await phone.context.setOffline(false);t=Date.now();
    for(const d of [desktop,phone])await until('offline edit merges on reconnect',async()=>/meanwhile.*offline1/.test(ids(await d.get('ft_days'))),60000);
    assert.ok(Date.now()-t<20000,'reconnect took '+(Date.now()-t)+' ms');
    console.log('ok  offline edit merges on reconnect in '+(Date.now()-t)+' ms');

    await phone.page.reload();
    await until('still signed in after reload',async()=>await phone.status()==='synced');
    console.log('ok  sign-in survives a reload');

    // Forgot password, through the dialog, with the link Firebase would email.
    const forgetful=await device(browser,{ft_profile:{name:'Reset'}});
    await forgetful.page.locator('.sync-pill').first().click();
    const forgot=forgetful.page.getByRole('button',{name:'Forgot password?'});
    await forgot.click();
    await forgetful.page.getByText('Enter your email above first').waitFor();
    const askFor=async email=>{await forgetful.page.locator('input[type=email]').fill(email);await forgot.click();await forgetful.page.getByText(`If ${email} has an account`).waitFor();};
    await askFor('nobody@example.com'); // must look the same as a real one
    await askFor('a@example.com');
    if(process.env.SMOKE_SHOT)await forgetful.page.screenshot({path:process.env.SMOKE_SHOT});
    const codes=(await (await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/oobCodes`,{headers:admin})).json()).oobCodes;
    assert.deepEqual(codes.map(c=>[c.email,c.requestType]),[['a@example.com','PASSWORD_RESET']]);
    assert.equal((await fetch(codes[0].oobLink+'&newPassword=brand-new-1')).status,200);
    await forgetful.page.locator('input[type=password]').fill('brand-new-1');
    await forgetful.page.getByRole('button',{name:'Sign in',exact:true}).last().click();
    await until('signed in with the new password',async()=>await forgetful.status()==='synced');
    await forgetful.context.close();
    await phone.page.evaluate(()=>FTSync.signIn('a@example.com','brand-new-1').then(()=>{}));
    await desktop.page.evaluate(()=>FTSync.signIn('a@example.com','brand-new-1').then(()=>{}));
    console.log('ok  forgotten password: reset by email, then sign in');

    // Idle devices must not chatter.
    await until('settled',async()=>await desktop.status()==='synced'&&await phone.status()==='synced',30000);
    await new Promise(r=>setTimeout(r,3000));
    const used=()=>phone.page.evaluate(()=>FTSync.state().downloadedToday);
    const before=await used();await new Promise(r=>setTimeout(r,8000));
    assert.ok(await used()-before<2000,'idle traffic '+(await used()-before));
    console.log('ok  idle devices stay quiet');

    // A diary past 1 MiB.
    await desktop.page.evaluate(()=>{const lib=[];for(let i=0;i<9000;i++)lib.push({id:'x'+i,name:'漢字 food '+i,note:'y'.repeat(120),updatedAt:Date.now()});FTSync.save('ft_library',lib);});
    await until('multi-part blob arrives',async()=>(await phone.get('ft_library')).some(f=>f.id==='x8999'),30000);
    console.log('ok  data past the 1 MiB document limit syncs');

    // Security rules, over plain REST like an outsider.
    const users=await (await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`,{method:'POST',headers:{...admin,'Content-Type':'application/json'},body:'{}'})).json();
    const uid=users.userInfo[0].localId;
    const other=await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'b@example.com',password:'hunter22',returnSecureToken:true})})).json();
    const target=`${DB}/users/${uid}/envs/live`;
    assert.equal((await fetch(target)).status,403);
    assert.equal((await fetch(target,{headers:{Authorization:'Bearer '+other.idToken}})).status,403);
    assert.equal((await fetch(target,{headers:admin})).status,200);
    console.log('ok  rules: other accounts and signed-out callers are refused');

    // Apple Health inbox, exactly as the Shortcut sends it.
    const send=(token,payload)=>fetch(`${DB}/ingest/${token}/inbox`,{method:'POST',headers:{'Content-Type':'application/json'},body:`{"fields":{"payload":{"stringValue":"${payload}"}}}`});
    const token='ftk_live_'+'A'.repeat(43);
    assert.equal((await send(token,today+':1')).status,403);
    const page=phone.page;
    await page.evaluate(async([cfg,token])=>{
      eval(cfg);window.__c=FTCloud.createClient(FTFirebase,{...FT_CONFIG.FIREBASE},'live-test'.slice(0,4)+'x');
    },[config,token]).catch(()=>{});
    // The app's own client is private to sync.js; sign a second one in.
    const registered=await page.evaluate(async token=>{
      const c=window.__c;const r=await c.auth.signInWithPassword({email:'a@example.com',password:'brand-new-1'});if(r.error)return r.error;
      window.__got=[];await c.ingest.register(token);
      c.channel().on('',{},p=>window.__got.push(p.new)).subscribe(()=>{});
      return c.ingest.status();
    },token);
    assert.equal(registered.connected,true);
    assert.equal((await send(token,today+':4321')).status,200);
    await until('steps filed',()=>page.evaluate(d=>window.__got.some(r=>r.key==='ft_health_import'&&r.value[d]?.steps===4321),today));
    await until('inbox emptied',async()=>!(await (await fetch(`${DB}/ingest/${token}/inbox`,{headers:admin})).json()).documents);
    assert.equal((await fetch(`${DB}/ingest/${token}`)).status,403);
    assert.equal((await fetch(`${DB}/ingest/${token}/inbox`)).status,403);
    assert.equal((await fetch(`${DB}/ingest/${token}/inbox`,{headers:{Authorization:'Bearer '+other.idToken}})).status,403);
    const second=token.replace(/A$/,'B');
    await page.evaluate(t=>window.__c.ingest.register(t),second);
    assert.equal((await send(token,today+':5')).status,403);
    assert.equal((await send(second,today+':5000')).status,200);
    await until('new token works',()=>page.evaluate(d=>window.__got.some(r=>r.value[d]?.steps===5000),today));
    assert.equal((await page.evaluate(()=>window.__c.ingest.revoke())).connected,false);
    assert.equal((await send(second,today+':5')).status,403);
    console.log('ok  Apple Health inbox: write-only by token, replace and revoke work');

    assert.deepEqual([...desktop.page.errors,...phone.page.errors],[]);
    console.log('all passed');
  }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
