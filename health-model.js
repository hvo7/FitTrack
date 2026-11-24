/* Additive helpers. Existing diary, profile and log schemas remain readable. */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FTHealth = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const finite = value => value !== '' && value != null && Number.isFinite(Number(value));
  const positive = value => finite(value) && Number(value) > 0;
  const activeSleep = logs => (logs || []).filter(log => !log.deleted);
  const sleepOn = (logs, date) => activeSleep(logs).filter(log => (log.wakeDate || log.bedDate) === date);
  const sleepHours = (logs, date) => sleepOn(logs, date).reduce((sum, log) => sum + (Number(log.hours) || 0), 0);
  function sleepDuration(bedDate, bedTime, wakeDate, wakeTime) {
    if (![bedDate, bedTime, wakeDate, wakeTime].every(Boolean)) return null;
    const hours = (new Date(`${wakeDate}T${wakeTime}`) - new Date(`${bedDate}T${bedTime}`)) / 3600000;
    return Number.isFinite(hours) && hours > 0 && hours <= 24 ? Math.round(hours * 100) / 100 : null;
  }
  function calorieEntry({id, name, calories, mealType, addedAt}) {
    if (!positive(calories)) throw new Error('Enter calories greater than zero.');
    return {id, name:String(name || '').trim() || 'Quick calories', calories:Number(calories), mealType,
      protein:0, carbs:0, fat:0, fiber:0, standalone:true, nutritionMode:'calories',
      addedAt:addedAt || new Date().toISOString(), updatedAt:Date.now()};
  }
  function workoutError(workout) {
    if (!String(workout.name || '').trim()) return 'Enter an activity name.';
    if (!positive(workout.duration)) return 'Enter a duration greater than zero.';
    if (workout.caloriesBurned !== '' && workout.caloriesBurned != null && (!finite(workout.caloriesBurned) || Number(workout.caloriesBurned) < 0)) return 'Calories must be zero or more.';
    for (const set of workout.exercises || []) {
      if (!String(set.name || '').trim() || !positive(set.sets) || !positive(set.reps) || !Number.isInteger(Number(set.sets)) || !Number.isInteger(Number(set.reps))) return 'Each exercise needs a name and whole numbers for sets and reps.';
      if (set.weight !== '' && set.weight != null && (!finite(set.weight) || Number(set.weight) < 0)) return 'Exercise weight must be zero or more.';
    }
    return '';
  }
  return {finite, positive, activeSleep, sleepOn, sleepHours, sleepDuration, calorieEntry, workoutError};
});
