const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../health-model');
test('sleep uses explicit dates and rejects backwards, empty or overlong intervals', () => {
  assert.equal(H.sleepDuration('2026-11-12','23:30','2026-11-13','07:15'),7.75);
  assert.equal(H.sleepDuration('2026-11-13','13:00','2026-11-13','14:30'),1.5);
  assert.equal(H.sleepDuration('2026-11-13','23:30','2026-11-13','07:15'),null);
  assert.equal(H.sleepDuration('2026-11-12','','2026-11-13','07:15'),null);
  assert.equal(H.sleepDuration('2026-11-12','07:00','2026-11-14','07:15'),null);
});
test('sleep is attributed to wake day, includes naps and preserves legacy logs', () => {
  const logs=[{id:1,bedDate:'2026-11-12',wakeDate:'2026-11-13',hours:8},{id:2,bedDate:'2026-11-13',hours:1},{id:3,wakeDate:'2026-11-13',hours:9,deleted:true}];
  assert.equal(H.sleepHours(logs,'2026-11-13'),9);
  assert.equal(H.sleepHours(logs,'2026-11-12'),0);
  assert.equal(logs.length,3);
});
test('quick calories are standalone with explicitly untracked macros', () => {
  const entry=H.calorieEntry({id:'quick',name:'',calories:'420',mealType:'Lunch'});
  assert.equal(entry.calories,420);assert.equal(entry.nutritionMode,'calories');assert.equal(entry.standalone,true);
  assert.equal(entry.name,'Quick calories');assert.equal(entry.foodId,undefined);
  for(const calories of ['',-1,Infinity,'oops']) assert.throws(()=>H.calorieEntry({calories}));
});
test('workouts do not require calories and validate exercise sets', () => {
  assert.equal(H.workoutError({name:'Lifting',duration:45,caloriesBurned:''}), '');
  assert.ok(H.workoutError({name:'Lifting',duration:0}));
  assert.ok(H.workoutError({name:'Lifting',duration:45,caloriesBurned:-1}));
  assert.ok(H.workoutError({name:'Lifting',duration:45,exercises:[{name:'Squat',sets:1.5,reps:8}]}));
  assert.equal(H.workoutError({name:'Lifting',duration:45,exercises:[{name:'Squat',sets:3,reps:8,weight:0}]}),'');
});
