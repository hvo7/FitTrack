/* FitTrack 3.0 UI suite: walks every button and control in an isolated browser.
 * It never connects to the user's account. Run after `npm run build:web`. */
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../dist-web');
const TABS=['Today','Food','Activity','Trends'];
(async()=>{
  let browser;
  try {
    browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'chrome'});
    const context=await browser.newContext({viewport:{width:1440,height:1050},serviceWorkers:'block',acceptDownloads:true}),page=await context.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
    await page.addInitScript(()=>{
      if(localStorage.getItem('revamp-test'))return;
      const iso=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
      const now=new Date(),date=iso(now),previous=new Date(now);previous.setDate(previous.getDate()-1);const yesterday=iso(previous);
      localStorage.setItem('ft_profile',JSON.stringify({name:'Henry',currentWeight:180,targetWeight:170,startWeight:185,goals:{calories:2200,protein:150,carbs:240,fat:70,fiber:25,water:100},customLegacyField:'preserve'}));
      localStorage.setItem('ft_library',JSON.stringify([{id:'oats',name:'Oats',calories:200,protein:8,carbs:30,fat:5,fiber:4,servingQty:50,servingUnit:'g',servingSize:'50 g'}]));
      localStorage.setItem('ft_days',JSON.stringify({[date]:{date,waterOz:32,workouts:[],meals:[{id:'old-food',foodId:'oats',name:'Oats',quantity:50,unit:'g',servingSize:'50 g',mealType:'Breakfast',calories:200,protein:8,carbs:30,fat:5,fiber:4}]},'2025-01-03':{date:'2025-01-03',meals:[{id:'oldest',name:'Legacy meal',calories:500,standalone:true,mealType:'Lunch'}],waterOz:12,workouts:[{id:'old-workout',name:'Walk',duration:30,caloriesBurned:100}]}}));
      localStorage.setItem('ft_sleep_logs',JSON.stringify([{id:'old-sleep',bedDate:'2025-01-02',bedTime:'23:00',wakeDate:'2025-01-03',wakeTime:'07:00',hours:8}]));
      localStorage.setItem('ft_weight_logs',JSON.stringify([{id:'old-weight',date:'2025-01-03',time:'08:00',weight:185}]));
      localStorage.setItem('revamp-test',JSON.stringify({date,yesterday}));
    });
    await require('./browser-fixture.cjs').routeBuild(page,root);
    await page.goto('http://fittrack.test/');
    const ready=()=>page.locator('.view-heading h1').waitFor();
    await ready();
    const seed=await page.evaluate(()=>JSON.parse(localStorage.getItem('revamp-test')));
    const snapshot=()=>page.evaluate(()=>Object.fromEntries(['ft_profile','ft_days','ft_library','ft_weight_logs','ft_sleep_logs'].map(k=>[k,JSON.parse(localStorage.getItem(k))])));
    const initial=await snapshot();
    const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
    const nav=label=>page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:label,exact:true}).click();
    const settings=()=>button('Settings').click();
    const heading=()=>page.locator('.view-heading h1').innerText();
    const dialog=()=>page.getByRole('dialog');
    const closed=()=>page.locator('.overlay').waitFor({state:'detached'});
    const dismiss=async()=>{for(const b of await page.locator('.app-notice').getByRole('button',{name:/^Dismiss/}).all())await b.click();};
    const today=()=>page.evaluate(d=>JSON.parse(localStorage.ft_days)[d],seed.date);

    /* Navigation: four tabs, Add and Settings. */
    assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button').count(),5);
    for(const label of TABS){await nav(label);assert.equal(await heading(),label);}
    await settings();assert.equal(await heading(),'Settings');
    await nav('Today');assert.match(await page.locator('.ring-caption').innerText(),/calories left/);assert.equal(await page.locator('.ring-number').innerText(),'2,000');

    /* Today: header actions, tiles and the food preview. */
    await button('Quick calories').click();
    await dialog().getByLabel('Calories (kcal)').fill('450');await dialog().getByLabel('Name (optional)').fill('Lunch out');
    await button('Lunch',dialog()).click();await button('Add calories',dialog()).click();await closed();
    assert.match(await page.locator('.meal-row').filter({hasText:'Lunch out'}).innerText(),/macros untracked/);
    assert.equal(await page.locator('.ring-number').innerText(),'1,550');
    await button('Log food').click();await page.getByRole('button',{name:/Oats.*50 g/}).click();await button('Add to diary').click();await closed();
    assert.equal(await page.locator('.meal-row').count(),3);
    for(const tile of ['Water','Sleep','Move']){await nav('Today');await page.getByRole('button',{name:new RegExp('^'+tile+':')}).click();assert.equal(await heading(),'Activity');}
    await nav('Today');await button('See all').click();assert.equal(await heading(),'Food');

    /* Food: per-meal add buttons, edit, remove, undo and the Settings link. */
    for(const meal of ['breakfast','lunch','dinner','snack']){await button('Log '+meal).click();assert.equal(await page.locator('.mt-btn.sel').innerText(),meal[0].toUpperCase()+meal.slice(1));await button('Cancel').click();await closed();}
    await button('Edit Lunch out').click();await page.getByLabel('Calories (kcal)').fill('470');await button('Save changes').click();await closed();
    assert.equal(await page.locator('.meal-row').filter({hasText:'Lunch out'}).locator('.meal-cal-num').innerText(),'470');
    await button('Remove Lunch out').click();assert.equal(await page.locator('.meal-row').count(),2);await button('Undo').click();assert.equal(await page.locator('.meal-row').count(),3);
    await page.locator('.food-hint').getByRole('button',{name:'Settings'}).click();assert.equal(await heading(),'Settings');

    /* Settings: tracking preferences, theme, goals, profile, weight, backup. */
    await page.getByLabel(/Calorie-only view/).check();await nav('Today');assert.equal(await page.locator('.macro-grid').count(),0);
    await page.reload();await ready();assert.equal(await page.locator('.macro-grid').count(),0);
    await settings();await page.getByLabel(/Calorie-only view/).uncheck();await nav('Today');assert.equal(await page.locator('.macro-grid').count(),1);
    await settings();await page.getByLabel(/Include workout calories/).uncheck();assert.equal((await snapshot()).ft_profile.includeExerciseCalories,false);await page.getByLabel(/Include workout calories/).check();
    await button('Dark').click();assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(12, 18, 16)');
    await page.reload();await ready();assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark');
    await page.screenshot({animations:'disabled',path:path.join(root,'revamp-dark.png')});
    await settings();await button('Light').click();assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'light');
    await button('Edit goals').click();await page.getByLabel('Sleep (hours)').fill('7.5');await page.getByLabel('Weekly workouts (sessions)').fill('4');await button('Save goals').click();await closed();
    await button('Edit profile').click();await dialog().getByLabel('Name',{exact:true}).fill('Henry V');await button('Save',dialog()).click();await closed();assert.equal((await snapshot()).ft_profile.name,'Henry V');
    await button('Log weight').click();await page.getByLabel('Weight (lb)').fill('179.5');await button('Save weight').click();await closed();
    const downloadPromise=page.waitForEvent('download');await button('Export backup').click();const download=await downloadPromise;
    const backup=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert.equal(backup.ft_profile.goals.sleep,7.5);assert.equal(backup.ft_profile.goals.workouts,4);assert.equal(backup.ft_weight_logs.length,2);assert.deepEqual(backup.ft_days['2025-01-03'],initial.ft_days['2025-01-03']);

    /* Settings: saved foods (new, edit, log, archive, restore). */
    await button('+ New food').click();await dialog().getByLabel('Name',{exact:true}).fill('Rice');await dialog().getByLabel('Calories (kcal)').fill('130');await button('Save food').click();await closed();
    assert.equal(await page.locator('.database-row').count(),2);
    const rice=page.locator('.database-row').filter({hasText:'Rice'});
    await button('Edit',rice).click();await dialog().getByLabel('Calories (kcal)').fill('140');await button('Save food').click();await closed();assert.match(await rice.innerText(),/140 kcal/);
    await button('Log',rice).click();await button('Add to diary').click();await closed();assert.ok((await today()).meals.some(m=>m.name==='Rice'));await dismiss();
    await button('Archive',rice).click();assert.equal(await page.locator('.database-row').count(),1);await dismiss();
    await page.getByLabel('Archived',{exact:true}).check();await button('Restore',page.locator('.database-row')).click();await page.getByLabel('Archived',{exact:true}).uncheck();assert.equal(await page.locator('.database-row').count(),2);await dismiss();
    await page.getByLabel('Search saved foods').fill('oat');assert.equal(await page.locator('.database-row').count(),1);

    /* Add sheet: every row, from a tab that has no logging of its own. */
    await nav('Trends');const add=()=>button('Add a log').click();
    await add();await dialog().getByRole('button',{name:/^Food/}).click();assert.equal(await page.locator('.food-log-modal').count(),1);await button('Cancel').click();await closed();
    await add();await dialog().getByRole('button',{name:/^Quick calories/}).click();assert.equal(await dialog().getAttribute('aria-label'),'Quick calories');await button('Cancel').click();await closed();
    await add();await button('Add 8 oz of water').click();assert.equal((await today()).waterOz,40);assert.match(await dialog().innerText(),/40 of 100 oz/);
    await button('Add 16 oz of water').click();await button('Add 24 oz of water').click();assert.equal((await today()).waterOz,80);await button('Close dialog').click();await closed();await dismiss();
    await add();await dialog().getByRole('button',{name:/^Sleep/}).click();assert.equal(await heading(),'Activity');
    assert.equal(await page.getByLabel('Wake date',{exact:true}).inputValue(),seed.date);assert.equal(await page.getByLabel('Bed date',{exact:true}).inputValue(),seed.yesterday);
    assert.equal(await page.getByLabel('How did you sleep? (optional)').count(),0,'sleep quality stays tucked away');
    await page.getByLabel('Bedtime',{exact:true}).fill('23:30');await page.getByLabel('Wake time',{exact:true}).fill('07:15');
    await button('More details').click();await page.getByLabel('How did you sleep? (optional)').selectOption('Restful');await button('Fewer details').click();await button('More details').click();
    await button('Save sleep').click();await closed();assert.match(await page.locator('.sleep-list').innerText(),/7h 45m/);
    await nav('Today');await add();await dialog().getByRole('button',{name:/^Workout/}).click();assert.equal(await heading(),'Today');
    assert.equal(await dialog().getByLabel('Exercise 1 name').count(),0,'exercise detail stays tucked away');
    await button('Strength Training',dialog()).click().catch(()=>{});
    await dialog().getByLabel('Activity',{exact:true}).fill('Upper body');await dialog().getByLabel('Duration (min)').fill('45');
    await button('More details',dialog()).click();await page.getByRole('button',{name:'+ Add exercise'}).click();
    await dialog().getByLabel('Exercise 1 name').fill('Bench press');await dialog().getByLabel('Exercise 1 weight').fill('95');
    await page.getByRole('button',{name:'+ Add exercise'}).click();await button('Remove exercise 2').click();
    await dialog().getByLabel('Notes (optional)').fill('Steady effort');await button('Save workout').click();await closed();
    assert.match(await page.getByRole('button',{name:/^Move:/}).innerText(),/45/);

    /* Activity: water, sleep and workouts. */
    await nav('Activity');
    await page.getByRole('heading',{name:'Upper body',exact:true}).waitFor();
    await button('1 exercise').click();assert.match(await page.locator('.exercise-list').innerText(),/3 × 10 · 95 lb/);await button('Hide details',page.locator('.workout-list')).click();assert.equal(await page.locator('.exercise-list').count(),0);
    let data=await snapshot();assert.equal(data.ft_days[seed.date].workouts[0].caloriesBurned,0);
    await button('Edit Upper body').click();await page.getByLabel('Duration (min)').fill('50');await button('Save workout').click();await closed();assert.match(await page.locator('.workout-list .big-stat').innerText(),/50 min/);
    await button('Remove Upper body').click();assert.equal(await page.locator('.workout-list .session-card').count(),0);await button('Undo').click();assert.equal(await page.locator('.workout-list .session-card').count(),1);
    await button('Log workout').click();await button('Cancel').click();await closed();
    await button('Details').click();assert.match(await page.locator('.sleep-list .session-notes').innerText(),/Restful/);
    await button('Edit sleep log').click();await page.getByLabel('Wake time',{exact:true}).fill('07:30');await button('Save sleep').click();await closed();assert.match(await page.locator('.sleep-list').innerText(),/8h 0m/);
    await button('Remove sleep log').click();assert.equal(await page.locator('.sleep-list .session-card').count(),0);await button('Undo').click();assert.equal(await page.locator('.sleep-list .session-card').count(),1);
    await button('Add a nap').click();await button('Cancel').click();await closed();
    await button('+ 16 oz').click();assert.match(await page.locator('.water-display').innerText(),/^96/);
    await button('Undo').click();assert.match(await page.locator('.water-display').innerText(),/^80/);
    await button('+ 24 oz').click();await button('Undo').click();
    await button('Adjust total').click();await page.getByLabel('Daily total (oz)').fill('40');await button('Save total').click();await closed();
    await button('Custom water amount').click();await page.getByLabel('Amount (oz)').fill('12');await button('Add water',dialog()).click();await closed();assert.match(await page.locator('.water-display').innerText(),/^52/);
    await button('Dismiss change').click();

    /* Date controls. */
    await button('Previous day').click();await button('+ 8 oz').click();
    data=await snapshot();assert.equal(data.ft_days[seed.yesterday].waterOz,8);assert.equal(data.ft_days[seed.date].waterOz,52);
    await button('Jump to Today').click();await button('Dismiss change').click();assert.equal(await button('Jump to Today').count(),0);
    await button('Next day').click();await button('Jump to Today').click();
    await page.getByLabel('Selected date').fill(seed.yesterday);assert.match(await page.locator('.water-display').innerText(),/^8/);await button('Jump to Today').click();

    /* Trends: metric and range switches, date search, history and chart. */
    await nav('Trends');
    for(const metric of ['Workouts','Sleep','Water','Calories']){await button(metric,page.locator('.trends-panel')).click();assert.match(await page.locator('.week-chart').getAttribute('aria-label'),new RegExp(metric==='Water'?'water':metric.toLowerCase()));}
    await button('30 days').click();assert.equal(await page.locator('.chart-column').count(),30);await button('7 days').click();assert.equal(await page.locator('.chart-column').count(),7);
    await page.locator('.chart-column').first().click();assert.notEqual(await heading(),'Trends');await button('Jump to Today').click();await nav('Trends');
    await page.getByLabel('Find a date').fill('2025-01-03');assert.equal(await page.locator('.hist-card').count(),1);
    await button('Clear').click();assert.ok(await page.locator('.hist-card').count()>1);await page.getByLabel('Find a date').fill('2025-01-03');
    await page.locator('.hist-card').click();assert.match(await page.locator('.meal-row').innerText(),/Legacy meal/);
    await button('Jump to Today').click();

    /* Account pill, notices and stored data. */
    await page.getByRole('button',{name:/^Account and sync/}).click();assert.match(await dialog().innerText(),/Account/);await page.keyboard.press('Escape');await closed();
    await page.reload();await ready();data=await snapshot();
    assert.deepEqual(data.ft_days['2025-01-03'],initial.ft_days['2025-01-03']);assert.deepEqual(data.ft_library.find(f=>f.id==='oats'),initial.ft_library[0]);assert.deepEqual(data.ft_sleep_logs.find(x=>x.id==='old-sleep'),initial.ft_sleep_logs[0]);assert.equal(data.ft_profile.customLegacyField,'preserve');assert.deepEqual(data.ft_weight_logs[0],initial.ft_weight_logs[0]);

    /* Screens, layout and touch targets at every width. */
    for(const label of TABS){await nav(label);await page.screenshot({animations:'disabled',path:path.join(root,`revamp-${label.toLowerCase()}.png`)});}
    await settings();await page.screenshot({animations:'disabled',path:path.join(root,'revamp-settings.png')});
    for(const width of [1024,768,600,390,320]){
      await page.setViewportSize({width,height:900});
      for(const label of [...TABS,'Settings']){
        if(label==='Settings')await settings();else await nav(label);
        const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.content,.topbar,.sidebar,.card,.tile')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className||'html'));
        assert.deepEqual(overflow,[],`${label} overflows at ${width}px`);
        const unnamed=await page.evaluate(()=>[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!(b.getAttribute('aria-label')||b.innerText.trim())).map(b=>b.className));
        assert.deepEqual(unnamed,[],`${label} has unnamed buttons at ${width}px`);
        if(width===390){
          const small=await page.evaluate(()=>[...document.querySelectorAll('button,select,input:not([type=checkbox]),label.preference,label.check-label')].filter(e=>e.offsetParent&&!e.matches('.chart-column')).map(e=>{const r=e.getBoundingClientRect();return {name:(e.getAttribute('aria-label')||e.innerText||e.className).trim(),w:Math.round(r.width),h:Math.round(r.height)};}).filter(r=>r.w<44||r.h<44));
          assert.deepEqual(small,[],`${label} has touch targets under 44px`);
        }
      }
      if(width===390){await nav('Today');await page.screenshot({animations:'disabled',path:path.join(root,'revamp-mobile.png')});
        await button('Add a log').click();await page.screenshot({animations:'disabled',path:path.join(root,'revamp-add.png')});
        const sheet=await page.locator('.modal').boundingBox();assert.ok(Math.abs(sheet.y+sheet.height-900)<2,'dialogs sit on the bottom edge on phones');await page.keyboard.press('Escape');await closed();}
    }
    await nav('Activity');await button('Log workout').click();await button('More details').click();await page.getByRole('button',{name:'+ Add exercise'}).click();assert.equal(await page.locator('.modal').evaluate(e=>e.scrollWidth>e.clientWidth+2),false);await page.keyboard.press('Escape');assert.equal(await page.locator('.overlay').count(),0);
    await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await page.locator('.content').evaluate(e=>getComputedStyle(e).animationName),'none');

    /* First run. */
    const fresh=await browser.newContext({viewport:{width:390,height:900},serviceWorkers:'block'}),freshPage=await fresh.newPage();await require('./browser-fixture.cjs').routeBuild(freshPage,root);
    await freshPage.goto('http://fittrack.test/');await freshPage.getByLabel('Your name (optional)').fill('New user');await freshPage.getByRole('button',{name:'Calories + macros',exact:true}).click();await freshPage.getByRole('button',{name:'Calories only',exact:true}).click();await freshPage.getByRole('button',{name:'Get started',exact:true}).click();await freshPage.locator('.view-heading h1').waitFor();
    assert.equal(await freshPage.locator('.macro-grid').count(),0);assert.equal(await freshPage.locator('.meal-row').count(),0);
    await freshPage.getByRole('button',{name:'Add your first food',exact:true}).click();assert.equal(await freshPage.locator('.food-log-modal').count(),1);await fresh.close();
    assert.deepEqual(errors,[]);
    console.log('FitTrack 3.0 smoke passed: four tabs, Add sheet, every Today/Food/Activity/Trends/Settings control, theme switch, saved foods, date controls, legacy data, five widths, touch targets, keyboard and reduced motion.');
  } finally {await browser?.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
