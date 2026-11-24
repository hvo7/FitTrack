/* Isolated UI regression suite: never connects to the user's account. */
const {chromium}=require('playwright');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../dist-web');
const server=http.createServer((req,res)=>{
  const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));
  if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
  if(file.endsWith('config.js')){res.setHeader('Content-Type','text/javascript');res.end('window.FT_CONFIG={};');return;}
  try{res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':file.endsWith('.html')?'text/html':'application/octet-stream');res.end(fs.readFileSync(file));}catch{res.writeHead(404).end();}
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'chrome'});
    const context=await browser.newContext({viewport:{width:1440,height:1050},serviceWorkers:'block'}),page=await context.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
    await page.addInitScript(()=>{
      if(localStorage.getItem('revamp-test'))return;
      const now=new Date(),date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
      const previous=new Date(now);previous.setDate(previous.getDate()-1);const yesterday=[previous.getFullYear(),String(previous.getMonth()+1).padStart(2,'0'),String(previous.getDate()).padStart(2,'0')].join('-');
      localStorage.setItem('ft_profile',JSON.stringify({name:'Henry',currentWeight:180,targetWeight:170,startWeight:185,goals:{calories:2200,protein:150,carbs:240,fat:70,fiber:25,water:100},customLegacyField:'preserve'}));
      localStorage.setItem('ft_library',JSON.stringify([{id:'oats',name:'Oats',calories:200,protein:8,carbs:30,fat:5,fiber:4,servingQty:50,servingUnit:'g',servingSize:'50 g'}]));
      localStorage.setItem('ft_days',JSON.stringify({[date]:{date,waterOz:32,workouts:[],meals:[{id:'old-food',foodId:'oats',name:'Oats',quantity:50,unit:'g',servingSize:'50 g',mealType:'Breakfast',calories:200,protein:8,carbs:30,fat:5,fiber:4}]},'2025-01-03':{date:'2025-01-03',meals:[{id:'oldest',name:'Legacy meal',calories:500,standalone:true,mealType:'Lunch'}],waterOz:12,workouts:[{id:'old-workout',name:'Walk',duration:30,caloriesBurned:100}]}}));
      localStorage.setItem('ft_sleep_logs',JSON.stringify([{id:'old-sleep',bedDate:'2025-01-02',bedTime:'23:00',wakeDate:'2025-01-03',wakeTime:'07:00',hours:8}]));
      localStorage.setItem('ft_weight_logs',JSON.stringify([{id:'old-weight',date:'2025-01-03',time:'08:00',weight:185}]));
      localStorage.setItem('revamp-test',JSON.stringify({date,yesterday}));
    });
    await require('./browser-fixture.cjs').routeBuild(page,root);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('.view-heading h1').waitFor();
    const seed=await page.evaluate(()=>JSON.parse(localStorage.getItem('revamp-test')));
    const snapshot=()=>page.evaluate(()=>Object.fromEntries(['ft_profile','ft_days','ft_library','ft_weight_logs','ft_sleep_logs'].map(k=>[k,JSON.parse(localStorage.getItem(k))])));
    const initial=await snapshot();
    const nav=label=>page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:label,exact:true}).click();
    await page.getByRole('button',{name:'Quick calories',exact:true}).click();
    let dialog=page.getByRole('dialog');
    await dialog.getByLabel('Calories (kcal)').fill('450');await dialog.getByLabel('Name (optional)').fill('Lunch out');
    await dialog.getByRole('button',{name:'Lunch',exact:true}).click();await dialog.getByRole('button',{name:'Add calories',exact:true}).click();
    await page.locator('.meal-row').filter({hasText:'Lunch out'}).waitFor();
    assert.match(await page.locator('.meal-row').filter({hasText:'Lunch out'}).innerText(),/macros untracked/);
    await nav('Nutrition');await page.getByRole('button',{name:'Calories only',exact:true}).click();assert.equal(await page.locator('.macro-grid').count(),0);
    await page.reload();await nav('Nutrition');assert.equal(await page.locator('.macro-grid').count(),0);
    await page.getByRole('button',{name:'Calories + macros',exact:true}).click();assert.equal(await page.locator('.macro-grid').count(),1);
    await page.getByRole('button',{name:'Edit Lunch out',exact:true}).click();await page.getByLabel('Calories (kcal)').fill('470');await page.getByRole('button',{name:'Save changes',exact:true}).click();
    assert.equal(await page.locator('.meal-row').filter({hasText:'Lunch out'}).locator('.meal-cal-num').innerText(),'470');
    await nav('Workouts');await page.getByRole('button',{name:'Log workout',exact:true}).click();
    dialog=page.getByRole('dialog');await dialog.getByLabel('Activity',{exact:true}).fill('Upper body');await dialog.getByLabel('Duration (min)').fill('45');await dialog.getByRole('button',{name:'+ Add exercise'}).click();
    await dialog.getByLabel('Exercise 1 name').fill('Bench press');await dialog.getByLabel('Exercise 1 weight').fill('95');await dialog.getByLabel('Notes (optional)').fill('Steady effort');await dialog.getByRole('button',{name:'Save workout'}).click();
    await page.getByRole('heading',{name:'Upper body',exact:true}).waitFor();assert.match(await page.locator('.exercise-list').innerText(),/3 × 10 · 95 lb/);
    let data=await snapshot();assert.equal(data.ft_days[seed.date].workouts[0].caloriesBurned,0);
    await page.getByRole('button',{name:'Edit Upper body'}).click();await page.getByLabel('Duration (min)').fill('50');await page.getByRole('button',{name:'Save workout'}).click();
    await page.getByRole('button',{name:'Remove Upper body'}).click();assert.equal(await page.locator('.session-card').count(),0);await page.getByRole('button',{name:'Undo',exact:true}).click();assert.equal(await page.locator('.session-card').count(),1);
    await nav('Sleep');await page.getByRole('button',{name:'Log sleep',exact:true}).click();
    assert.equal(await page.getByLabel('Wake date',{exact:true}).inputValue(),seed.date);assert.equal(await page.getByLabel('Bed date',{exact:true}).inputValue(),seed.yesterday);
    await page.getByLabel('Bedtime',{exact:true}).fill('23:30');await page.getByLabel('Wake time',{exact:true}).fill('07:15');await page.getByLabel('How did you sleep? (optional)').selectOption('Restful');await page.getByRole('button',{name:'Save sleep'}).click();
    assert.match(await page.locator('.session-list').innerText(),/7h 45m/);
    await page.getByRole('button',{name:'Edit sleep log'}).click();await page.getByLabel('Wake time',{exact:true}).fill('07:30');await page.getByRole('button',{name:'Save sleep'}).click();
    await page.getByRole('button',{name:'Remove sleep log'}).click();assert.equal(await page.locator('.session-card').count(),0);await page.getByRole('button',{name:'Undo',exact:true}).click();assert.equal(await page.locator('.session-card').count(),1);
    await nav('Hydration');await page.getByRole('button',{name:'+ 16 oz',exact:true}).click();assert.match(await page.locator('.water-display').innerText(),/^48/);
    await page.getByRole('button',{name:'Undo',exact:true}).click();assert.match(await page.locator('.water-display').innerText(),/^32/);
    await page.getByRole('button',{name:'Adjust total',exact:true}).click();await page.getByLabel('Daily total (oz)').fill('40');await page.getByRole('button',{name:'Save total'}).click();
    await page.getByRole('button',{name:'Dismiss change'}).click();
    await page.getByRole('button',{name:'Previous day'}).click();await page.getByRole('button',{name:'+ 8 oz',exact:true}).click();
    data=await snapshot();assert.equal(data.ft_days[seed.yesterday].waterOz,8);assert.equal(data.ft_days[seed.date].waterOz,40);
    await page.getByRole('button',{name:'Jump to Today'}).click();await page.getByRole('button',{name:'Dismiss change'}).click();
    await nav('Trends');await page.getByRole('button',{name:'30 days',exact:true}).click();await page.getByLabel('Find a date').fill('2025-01-03');
    assert.equal(await page.locator('.hist-card').count(),1);await page.locator('.hist-card').click();assert.match(await page.locator('.meal-row').innerText(),/Legacy meal/);
    await page.getByRole('button',{name:'Jump to Today'}).click();
    await page.reload();await page.locator('.view-heading h1').waitFor();data=await snapshot();
    assert.deepEqual(data.ft_days['2025-01-03'],initial.ft_days['2025-01-03']);assert.deepEqual(data.ft_weight_logs,initial.ft_weight_logs);assert.deepEqual(data.ft_library,initial.ft_library);assert.deepEqual(data.ft_sleep_logs.find(x=>x.id==='old-sleep'),initial.ft_sleep_logs[0]);assert.equal(data.ft_profile.customLegacyField,'preserve');
    for(const label of ['Today','Nutrition','Workouts','Sleep','Hydration','Trends']){await nav(label);await page.screenshot({animations:'disabled',path:path.join(root,`revamp-${label.toLowerCase()}.png`)});}
    for(const width of [1024,768,600,390,320]){await page.setViewportSize({width,height:900});for(const label of ['Today','Nutrition','Workouts','Sleep','Hydration','Trends']){await nav(label);const overflow=await page.evaluate(()=>[...document.querySelectorAll('.content,.topbar,.sidebar,.card')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className));assert.deepEqual(overflow,[],`${label} at ${width}px`);}if(width===390){await nav('Today');await page.screenshot({animations:'disabled',path:path.join(root,'revamp-mobile.png')});}}
    await nav('Workouts');await page.getByRole('button',{name:'Log workout',exact:true}).click();await page.getByRole('button',{name:'+ Add exercise'}).click();assert.equal(await page.locator('.modal').evaluate(e=>e.scrollWidth>e.clientWidth+2),false);await page.keyboard.press('Escape');assert.equal(await page.locator('.overlay').count(),0);
    await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await page.locator('.content').evaluate(e=>getComputedStyle(e).animationName),'none');
    await page.setViewportSize({width:1280,height:950});
    await page.getByRole('button',{name:'Your settings',exact:true}).click();
    await page.getByRole('button',{name:'Edit goals',exact:true}).click();
    await page.screenshot({animations:'disabled',path:path.join(root,'revamp-goals.png')});
    await page.getByLabel('Sleep (hours)').fill('7.5');await page.getByLabel('Weekly workouts (sessions)').fill('4');await page.getByRole('button',{name:'Save goals',exact:true}).click();
    await page.getByRole('button',{name:'Log weight',exact:true}).click();await page.getByLabel('Weight (lb)').fill('179.5');await page.getByRole('button',{name:'Save weight',exact:true}).click();
    await page.screenshot({animations:'disabled',path:path.join(root,'revamp-settings.png')});
    const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Export backup',exact:true}).click();const download=await downloadPromise;
    const backup=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert.equal(backup.ft_profile.goals.sleep,7.5);assert.equal(backup.ft_profile.goals.workouts,4);assert.equal(backup.ft_weight_logs.length,2);assert.deepEqual(backup.ft_days['2025-01-03'],initial.ft_days['2025-01-03']);
    const fresh=await browser.newContext({viewport:{width:390,height:900},serviceWorkers:'block'}),freshPage=await fresh.newPage();await require('./browser-fixture.cjs').routeBuild(freshPage,root);
    await freshPage.goto('http://fittrack.test/');await freshPage.getByLabel('Your name (optional)').fill('New user');await freshPage.getByRole('button',{name:'Calories only',exact:true}).click();await freshPage.getByRole('button',{name:'Get started',exact:true}).click();await freshPage.locator('.view-heading h1').waitFor();assert.equal(await freshPage.locator('.macro-grid').count(),0);assert.equal(await freshPage.locator('.meal-row').count(),0);await fresh.close();
    assert.deepEqual(errors,[]);console.log('Revamp smoke passed: calories-only, macros, workout sets/edit/undo, sleep wake-day/edit/undo, hydration/history, legacy preservation, reload persistence, six tabs at five widths, modal keyboard and reduced motion.');
  } finally {await browser?.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
