/* FitTrack — cloud sync layer.
 *
 * Exposes `window.FTSync`. The app stays local-first: every write lands in
 * localStorage immediately and the UI never blocks on the network. Cloud
 * pushes are debounced, and remote changes arrive over a realtime listener.
 * The provider itself (Firebase) is behind cloud.js.
 *
 * Two environments — 'live' and 'dev' — share one Firebase project but write
 * to separate documents (the `env` level), so poking at dev can never corrupt
 * live data.
 */
(function () {
  'use strict';

  var KEYS = ['ft_profile', 'ft_days', 'ft_library', 'ft_weight_logs', 'ft_sleep_logs'];
  var PUSH_DEBOUNCE_MS = 900;

  // ── ENVIRONMENT ────────────────────────────────────────────────────────────
  // Precedence: ?env= query param (Electron passes this) > /dev/ in the path.
  function detectEnv() {
    try {
      var q = new URLSearchParams(location.search).get('env');
      if (q === 'dev' || q === 'live') return q;
    } catch (e) {}
    return /(^|\/)dev\/?$|\/dev\//.test(location.pathname) ? 'dev' : 'live';
  }

  var ENV = detectEnv();

  /* Where to navigate to reach the other environment.
   *
   * On a web deploy the two builds live at different paths (/ and /dev/). In
   * Electron's bundled mode there is only one file:// document, so the switch
   * is a query parameter on the same page instead. */
  function urlForEnv(env) {
    if (location.protocol === 'file:') {
      return location.pathname + (env === 'dev' ? '?env=dev' : '?env=live');
    }
    // Drop any filename first, then the /dev/ segment, so this works whether
    // the URL is ".../FitTrack/dev/" or ".../FitTrack/dev/index.html".
    var dir = location.pathname.replace(/[^/]*$/, '');
    var root = dir.replace(/dev\/$/, '');
    return env === 'dev' ? root + 'dev/' : root;
  }

  // Each environment keeps its own localStorage namespace, so the dev build's
  // offline cache never overwrites what the live build has cached.
  function nsKey(key) { return ENV === 'dev' ? 'dev__' + key : key; }

  // ── MERGE STRATEGY ─────────────────────────────────────────────────────────
  // Whole-blob last-write-wins loses data when two devices are edited between
  // syncs. These merges are structural instead, so concurrent edits on
  // different days (or different foods) both survive. Only a genuine conflict
  // — the same day edited on both devices — falls back to newest-wins.

  function mergeById(local, remote, localNewer) {
    var map = Object.create(null), order = [];
    var older = localNewer ? remote : local, newer = localNewer ? local : remote;
    (older || []).concat(newer || []).forEach(function (item) {
      if (!item) return;
      var id = String(item.id != null ? item.id : canon(item));
      if (!(id in map)) order.push(id);
      // Per-food revisions survive unrelated edits elsewhere in the library.
      // Archive is a revision too, so stale devices cannot resurrect a food.
      if (!map[id] || (Number(item.updatedAt) || 0) >= (Number(map[id].updatedAt) || 0)) map[id] = item;
    });
    return order.map(function (id) { return map[id]; });
  }

  /* Order-insensitive serialization, for every "did this change?" check.
   *
   * Postgres jsonb hands objects back with its own key order (shorter keys
   * first), not the order the app wrote them in. Comparing plain
   * JSON.stringify output therefore saw every server copy as different from
   * the local one, so each pull re-uploaded ft_days and each realtime echo of
   * that upload triggered another: a full-blob write loop, about once a second
   * per open window, that burned through a whole month's download quota. Sorting
   * keys makes identical data compare equal however it was ordered. Arrays keep
   * their order because their order is meaningful. */
  function canon(v) {
    return JSON.stringify(v === undefined ? null : v, function (_k, val) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        var out = {};
        Object.keys(val).sort().forEach(function (k) { out[k] = val[k]; });
        return out;
      }
      return val;
    });
  }

  /* Tombstones. Merging lists by id means a deleted item would come back from
   * whichever device had not heard about the deletion, so a delete is recorded
   * as `removed[id] = when` rather than a silent disappearance. They are
   * pruned after a month — by then every device has long since seen it. */
  var TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  function mergeRemoved(a, b) {
    var out = {}, cutoff = Date.now() - TOMBSTONE_TTL_MS, id;
    [a, b].forEach(function (src) {
      for (id in (src || {})) {
        var ts = Number(src[id]) || 0;
        if (ts >= cutoff && ts > (out[id] || 0)) out[id] = ts;
      }
    });
    return out;
  }

  /* Union two lists of {id} with the newer side winning any id present on
   * both, and anything tombstoned dropped. */
  function mergeItems(older, newer, removed) {
    var map = Object.create(null), order = [];
    [older, newer].forEach(function (arr) {
      (arr || []).forEach(function (item) {
        if (!item || item.id == null) return;
        var id = String(item.id);
        if (removed[id]) return;
        if (!(id in map)) order.push(id);
        if (!map[id] || (Number(item.updatedAt) || 0) >= (Number(map[id].updatedAt) || 0)) map[id] = item;
      });
    });
    return order.map(function (id) { return map[id]; });
  }

  /* One day, edited on two devices.
   *
   * Taking the whole day from whichever device wrote last was the bug behind
   * "logging on my phone didn't show up on my desktop": breakfast added on one
   * and dinner on the other, on the same date, meant one of them was simply
   * dropped. Merge the day's *contents* instead — meals and workouts union by
   * id — and let recency decide only the genuinely single-valued fields. */
  function mergeDay(local, remote, localNewer) {
    if (!local) return remote;
    if (!remote) return local;

    var removed = mergeRemoved(local.removed, remote.removed);
    var lTs = Number(local.updatedAt) || 0, rTs = Number(remote.updatedAt) || 0;
    var localWins = lTs === rTs ? !!localNewer : lTs > rTs;
    var older = localWins ? remote : local;
    var newer = localWins ? local : remote;

    return {
      date: local.date || remote.date,
      meals: mergeItems(older.meals, newer.meals, removed),
      workouts: mergeItems(older.workouts, newer.workouts, removed),
      waterOz: newer.waterOz != null ? newer.waterOz : older.waterOz,
      weight: newer.weight != null ? newer.weight : (older.weight != null ? older.weight : null),
      removed: removed,
      updatedAt: Math.max(lTs, rTs),
    };
  }

  function mergeDays(local, remote, localNewer) {
    var out = {}, d;
    for (d in (remote || {})) out[d] = remote[d];
    for (d in (local || {})) {
      out[d] = (d in out) ? mergeDay(local[d], out[d], localNewer) : local[d];
    }
    return out;
  }

  function merge(key, local, remote, localNewer) {
    if (local == null) return remote;
    if (remote == null) return local;
    if (key === 'ft_days') return mergeDays(local, remote, localNewer);
    if (key === 'ft_library' || key === 'ft_weight_logs' || key === 'ft_sleep_logs') {
      return mergeById(local, remote, localNewer);
    }
    return localNewer ? local : remote; // ft_profile — a small scalar blob
  }

  // ── STATE ──────────────────────────────────────────────────────────────────
  var client = null;
  var session = null;
  var channel = null;
  var ready = false;
  var configured = false;
  var hydrated = false;                 // has the initial pull reconciled with the server yet?
  var lastSeen = Object.create(null);   // key -> canon() of the value we believe the server holds
  var lastServerTs = Object.create(null); // key -> server updated_at (ms) we last read or wrote
  var pending = Object.create(null);    // key -> value awaiting a debounced push
  var timers = Object.create(null);
  var status = 'offline';               // offline | signed-out | syncing | synced | error
  var statusDetail = '';
  var listeners = [];
  var remoteHandlers = [];

  function setStatus(s, detail) {
    status = s;
    statusDetail = detail || '';
    listeners.forEach(function (fn) { try { fn(api.state()); } catch (e) {} });
  }

  // ── LOCAL STORAGE (namespaced by env) ──────────────────────────────────────
  function localLoad(key, fallback) {
    try {
      var v = localStorage.getItem(nsKey(key));
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }

  function localSave(key, value) {
    try { localStorage.setItem(nsKey(key), JSON.stringify(value)); } catch (e) {}
  }

  function localStamp(key, ts) {
    try { localStorage.setItem(nsKey(key) + '__ts', String(ts || Date.now())); } catch (e) {}
  }

  function localStampOf(key) {
    try { return Number(localStorage.getItem(nsKey(key) + '__ts')) || 0; } catch (e) { return 0; }
  }

  // On first run in dev, seed from whatever live has cached locally so the dev
  // build opens with realistic data instead of an empty onboarding screen.
  function seedDevFromLive() {
    if (ENV !== 'dev') return;
    try {
      if (localStorage.getItem('dev__seeded')) return;
      KEYS.forEach(function (k) {
        var v = localStorage.getItem(k);
        if (v != null) localStorage.setItem('dev__' + k, v);
      });
      localStorage.setItem('dev__seeded', '1');
    } catch (e) {}
  }

  // ── INIT ───────────────────────────────────────────────────────────────────
  function init() {
    seedDevFromLive();

    var cfg = window.FT_CONFIG || {};
    configured = !!(cfg.FIREBASE && cfg.FIREBASE.apiKey && cfg.FIREBASE.projectId);

    if (!configured || !window.FTFirebase || !window.FTCloud) {
      ready = true;
      setStatus('offline', configured ? 'Sync library failed to load' : 'Cloud sync not configured');
      return;
    }

    client = window.FTCloud.createClient(window.FTFirebase, cfg.FIREBASE, ENV);

    client.auth.getSession().then(function (res) {
      applySession(res && res.data ? res.data.session : null);
      ready = true;
    }).catch(function () {
      ready = true;
      setStatus('error', 'Could not reach the sync server');
    });

    client.auth.onAuthStateChange(function (_evt, s) { applySession(s); });
  }

  function applySession(s) {
    var changed = (s && s.user ? s.user.id : null) !== (session && session.user ? session.user.id : null);
    session = s || null;
    if (!session) {
      teardownRealtime();
      hydrated = false;
      setStatus('signed-out');
      return;
    }
    if (changed) {
      setStatus('syncing');
      pullAll().then(setupRealtime);
    } else {
      listeners.forEach(function (fn) { try { fn(api.state()); } catch (e) {} });
    }
  }

  // ── PULL ───────────────────────────────────────────────────────────────────
  // Reconciles the server against local on sign-in, then hands merged values to
  // the app and writes anything local-only back up.
  //
  // With `onlyKeys`, fetches just those rows: checkForChanges uses this so a
  // change to one small key never re-downloads the whole diary.
  function pullAll(onlyKeys) {
    if (!client || !session) return Promise.resolve();
    var keys = onlyKeys && onlyKeys.length ? onlyKeys : KEYS;
    if (overBudget()) { budgetExceeded(); return Promise.resolve(); }
    setStatus('syncing');

    var query = client
      .from('fittrack_state')
      .select('key,value,updated_at')
      .eq('user_id', session.user.id)
      .eq('env', ENV);
    if (keys !== KEYS) query = query.in('key', keys);

    return query
      .then(function (res) {
        countDownload(res.data, 600);
        if (res.error) { pullFailed(res.error.message); return; }

        var remoteByKey = Object.create(null);
        (res.data || []).forEach(function (r) { remoteByKey[r.key] = r; });

        var toPush = [];

        keys.forEach(function (key) {
          var row = remoteByKey[key];
          if (row) lastServerTs[key] = new Date(row.updated_at).getTime();
          // Anything the app queued while we were still hydrating is newer than
          // what localLoad would return, so prefer it.
          var local = (key in pending) ? pending[key] : localLoad(key, null);
          var remote = row ? row.value : null;
          var remoteTs = row ? new Date(row.updated_at).getTime() : 0;
          var localNewer = localStampOf(key) > remoteTs;

          var merged = merge(key, local, remote, localNewer);
          if (merged == null) return;

          var mergedJson = canon(merged);
          var remoteJson = canon(remote);
          localSave(key, merged);
          lastSeen[key] = remoteJson;
          delete pending[key];

          emitRemote(key, merged);

          // Local contributed something the server does not have yet.
          if (mergedJson !== remoteJson) toPush.push([key, merged]);
        });

        // Only now is it safe to write: every key has been reconciled against
        // the server, so no push can clobber another device's work.
        hydrated = true;
        toPush.forEach(function (p) { queuePush(p[0], p[1], true); });

        if (status === 'syncing' && !toPush.length) setStatus('synced');
      })
      .catch(function (e) { pullFailed(String(e && e.message || e)); });
  }

  /* A failed pull leaves us not knowing the server's state, so pushing would
   * risk clobbering another device. Stay unhydrated — writes keep landing in
   * localStorage — and retry with a backoff so a flaky connection recovers on
   * its own rather than silently staying local forever. */
  var pullRetry = null;
  var pullBackoff = 4000;

  function pullFailed(message) {
    hydrated = false;
    setStatus('error', message);
    if (pullRetry) clearTimeout(pullRetry);
    pullRetry = setTimeout(function () {
      pullBackoff = Math.min(pullBackoff * 2, 60000);
      pullAll().then(function () { if (hydrated) pullBackoff = 4000; });
    }, pullBackoff);
  }

  // ── PUSH ───────────────────────────────────────────────────────────────────
  function queuePush(key, value, immediate) {
    if (!client || !session) return;
    if (canon(value) === lastSeen[key]) return; // nothing actually changed

    pending[key] = value;
    // While the breaker is open, a resume timer is already scheduled; keep it.
    if (pausedUntil[key] && Date.now() < pausedUntil[key]) return;
    if (timers[key]) clearTimeout(timers[key]);

    // Until the first pull has reconciled local against the server, a push
    // would be built from local-only data and could overwrite whatever another
    // device wrote while this one was closed. Hold it; pullAll flushes.
    if (!hydrated) return;

    if (immediate) { flush(key); return; }
    timers[key] = setTimeout(function () { flush(key); }, PUSH_DEBOUNCE_MS);
  }

  /* Circuit breaker. A merge that never settles (the jsonb key-order bug was
   * one) turns into a silent write loop that eats the hosting quota. More than
   * BREAKER_MAX pushes of one key inside BREAKER_WINDOW_MS pauses pushing that
   * key for BREAKER_PAUSE_MS. Edits keep landing locally meanwhile, and the
   * latest one is pushed when the pause ends. */
  var BREAKER_MAX = 6;
  var BREAKER_WINDOW_MS = 60 * 1000;
  var BREAKER_PAUSE_MS = 5 * 60 * 1000;
  var pushLog = Object.create(null);    // key -> timestamps of recent pushes
  var pausedUntil = Object.create(null);
  var breakerWarned = false;
  var pushBackoff = Object.create(null); // key -> ms before retrying a failed push

  var CONFLICT_RETRIES = 5;
  var conflicts = Object.create(null);   // key -> refused writes in a row

  function breakerTripped(key) {
    var now = Date.now();
    if (pausedUntil[key] && now < pausedUntil[key]) return true;
    var log = (pushLog[key] || []).filter(function (t) { return now - t < BREAKER_WINDOW_MS; });
    pushLog[key] = log;
    if (log.length < BREAKER_MAX) { log.push(now); return false; }

    pausedUntil[key] = now + BREAKER_PAUSE_MS;
    setStatus('error', 'Sync paused: too many writes');
    if (!breakerWarned && typeof console !== 'undefined') {
      breakerWarned = true;
      console.warn('FitTrack sync: ' + key + ' was pushed ' + log.length +
        ' times in a minute; pausing its uploads for 5 minutes.');
    }
    if (timers[key]) clearTimeout(timers[key]);
    timers[key] = setTimeout(function () {
      timers[key] = null;
      delete pausedUntil[key];
      pushLog[key] = [];
      flush(key);
    }, BREAKER_PAUSE_MS);
    return true;
  }

  function flush(key) {
    if (!client || !session || !(key in pending)) return;
    if (breakerTripped(key)) return; // value stays pending for the resume
    var value = pending[key];
    delete pending[key];
    timers[key] = null;

    var json = canon(value);
    /* First upload of a key the server has never held (a new account, or the
     * move to a new provider): date it by when it was last edited here, not by
     * now, or an old copy uploaded first would beat a newer one elsewhere. */
    var sentAt = new Date(lastServerTs[key] ? Date.now() : (localStampOf(key) || Date.now()));
    setStatus('syncing');

    client
      .from('fittrack_state')
      .upsert({
        user_id: session.user.id,
        env: ENV,
        key: key,
        value: value,
        updated_at: sentAt.toISOString(),
      }, { onConflict: 'user_id,env,key' })
      .then(function (res) {
        if (res.error) { retryPush(res.error.message, res.error.code === 'conflict'); return; }
        delete conflicts[key];
        lastSeen[key] = json;
        lastServerTs[key] = sentAt.getTime();
        delete pushBackoff[key];
        if (!Object.keys(pending).length) setStatus('synced');
      })
      .catch(function (e) { retryPush(String(e && e.message || e)); });

    function retryPush(message, conflict) {
      // Keep the latest queued edit, or restore the failed write for retry.
      if (!(key in pending)) pending[key] = value;
      if (timers[key]) clearTimeout(timers[key]);
      // The breaker counts uploads that happened. This one did not, and a run
      // of offline attempts must not pause syncing once the network is back.
      if (pushLog[key]) pushLog[key].pop();
      /* Another device saved first. Nothing is wrong and nothing was written,
       * so merge and try again at once: no error shown and no growing wait. If
       * it keeps losing, fall through to the backoff like any other failure. */
      if (conflict && (conflicts[key] = (conflicts[key] || 0) + 1) <= CONFLICT_RETRIES) {
        timers[key] = setTimeout(function () { pullAll([key]); }, 200 + Math.random() * 400);
        return;
      }
      setStatus('error', message);
      // Back off, so a server that keeps refusing the write is not hit with a
      // full re-download every few seconds.
      var wait = pushBackoff[key] = Math.min((pushBackoff[key] || 2500) * 2, BREAKER_PAUSE_MS);
      timers[key] = setTimeout(function () { pullAll(); }, wait);
    }
  }

  function flushAll() { Object.keys(pending).forEach(flush); }

  // ── REALTIME ───────────────────────────────────────────────────────────────
  function setupRealtime() {
    if (!client || !session) return;
    teardownRealtime();
    if (overBudget()) return;

    var ch = channel = client
      .channel('fittrack_state_' + ENV)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'fittrack_state',
        filter: 'user_id=eq.' + session.user.id,
      }, function (payload) {
        if (ch !== channel) return;
        var row = payload.new;
        if (!row || row.env !== ENV || KEYS.indexOf(row.key) === -1) return;
        countDownload(row.value, 200);
        if (overBudget()) { budgetExceeded(); return; }

        var rowTs = new Date(row.updated_at).getTime();
        if (rowTs > (lastServerTs[row.key] || 0)) lastServerTs[row.key] = rowTs;
        var json = canon(row.value);
        if (json === lastSeen[row.key]) return; // our own write echoing back

        // Realtime must reconcile too: replacing the local blob here discards
        // pending offline edits even though the regular pull correctly merges.
        var remoteTs = rowTs;
        var local = (row.key in pending) ? pending[row.key] : localLoad(row.key, null);
        var merged = merge(row.key, local, row.value, localStampOf(row.key) > remoteTs);
        lastSeen[row.key] = json;
        localSave(row.key, merged);
        localStamp(row.key, Math.max(localStampOf(row.key), remoteTs));
        emitRemote(row.key, merged);
        if (canon(merged) !== json) queuePush(row.key, merged);
        else { delete pending[row.key]; if(timers[row.key]) clearTimeout(timers[row.key]); }
        if (!Object.keys(pending).length) setStatus('synced');
      })
      .subscribe(function (state) {
        /* removeChannel() reports CLOSED to the channel being removed. Before
         * this guard, that CLOSED scheduled a fresh setupRealtime, which
         * removed the new channel, which reported CLOSED again: once any
         * reconnect happened, the window rejoined realtime (and, in 3.0.2,
         * polled timestamps) every 5 seconds forever. Only the current
         * channel may drive reconnects. */
        if (ch !== channel) return;
        if (state === 'SUBSCRIBED') {
          // Anything written while the socket was down never reached us, so
          // after a reconnect (not the first connect, which follows a pull)
          // look at the cheap timestamps once.
          if (realtimeEverUp) checkForChanges();
          realtimeUp = realtimeEverUp = true;
          realtimeBackoff = 2500;
        } else {
          realtimeUp = false;
        }
        // A socket that drops stays dropped unless we ask again. Reconnecting
        // matters more than usual here because the poll below is deliberately
        // slow, so realtime is what makes another device feel instant.
        if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') {
          if (realtimeRetry) clearTimeout(realtimeRetry);
          // Back off so a server that keeps refusing (e.g. a restricted
          // project) is not asked again every 5 seconds all day.
          realtimeBackoff = Math.min(realtimeBackoff * 2, 5 * 60 * 1000);
          realtimeRetry = setTimeout(setupRealtime, realtimeBackoff);
        }
      });
  }
  var realtimeRetry = null;
  var realtimeBackoff = 2500;
  var realtimeUp = false;
  var realtimeEverUp = false;

  // ── DAILY DATA CEILING ─────────────────────────────────────────────────────
  /* A last line of defence against the next runaway loop, whatever causes it.
   * Every byte this device downloads from the cloud (pulls, timestamp checks,
   * realtime messages) is tallied per day. Normal use is well under 2 MB a
   * day; past DAILY_BUDGET_BYTES this device stops reading from the cloud until
   * tomorrow and says so in the sync status. Edits keep saving locally and
   * still upload, so nothing is lost; other devices still sync. The free plan
   * allows about 330 MB a day for the whole project. */
  var DAILY_BUDGET_BYTES = 25 * 1024 * 1024;
  var USAGE_KEY = 'ft_sync_usage';

  function dayStamp() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function usageToday() {
    var u = localLoad(USAGE_KEY, null);
    return u && u.day === dayStamp() ? u : { day: dayStamp(), bytes: 0, requests: 0 };
  }

  function countDownload(data, overhead) {
    var u = usageToday();
    var size = 0;
    try { size = data == null ? 0 : JSON.stringify(data).length; } catch (e) {}
    u.bytes += size + (overhead || 0);
    u.requests += 1;
    localSave(USAGE_KEY, u);
  }

  function overBudget() { return usageToday().bytes >= DAILY_BUDGET_BYTES; }

  var budgetWarned = false;
  function budgetExceeded() {
    teardownRealtime();
    setStatus('error', 'Sync paused for today: unusually high data use');
    if (!budgetWarned && typeof console !== 'undefined') {
      budgetWarned = true;
      console.warn('FitTrack sync: downloaded ' + Math.round(usageToday().bytes / 1048576) +
        ' MB today; pausing downloads until tomorrow.');
    }
  }

  // ── STAYING FRESH ──────────────────────────────────────────────────────────
  /* Realtime is the fast path, not the only path.
   *
   * A window left open for hours would otherwise never learn about anything
   * until it was reloaded — which is why a phone, reopened fresh each time,
   * appeared to sync while a desktop window sitting open all day did not. It is
   * also the difference between working and not working at all when the table
   * is missing from the realtime publication, or a laptop wakes to a dead
   * socket. So pull again whenever this window is about to be looked at, and on
   * a slow timer underneath that as a floor. */
  /* Polling used to re-download all five rows every 25 seconds, which for an
   * ever-growing ft_days blob was megabytes an hour per open window. Now a
   * poll asks only for each row's updated_at (a few hundred bytes) and fetches
   * the value of just the rows that actually changed. With realtime connected
   * the timer is only a safety net; without it, it is the sync path. */
  var POLL_REALTIME_MS = 5 * 60 * 1000;
  var POLL_FALLBACK_MS = 30 * 1000;
  var lastPull = 0;
  var checking = null;

  function checkForChanges() {
    if (!client || !session) return Promise.resolve();
    if (overBudget()) { budgetExceeded(); return Promise.resolve(); }
    if (!hydrated) return pullAll();
    if (checking) return checking;

    checking = client
      .from('fittrack_state')
      .select('key,updated_at')
      .eq('user_id', session.user.id)
      .eq('env', ENV)
      .then(function (res) {
        // A failed check changes nothing; the next focus or tick tries again.
        countDownload(res && res.data, 600);
        if (!res || res.error) return;
        var changed = [];
        (res.data || []).forEach(function (r) {
          if (KEYS.indexOf(r.key) === -1) return;
          if (new Date(r.updated_at).getTime() !== lastServerTs[r.key]) changed.push(r.key);
        });
        if (changed.length) return pullAll(changed);
      })
      .catch(function () {})
      .then(function () { checking = null; });
    return checking;
  }

  function refresh(force) {
    if (!client || !session) return;
    var now = Date.now();
    if (!force && now - lastPull < 5000) return; // focus events arrive in bursts
    lastPull = now;
    if (!channel && hydrated && !overBudget()) setupRealtime();
    checkForChanges();
  }

  function teardownRealtime() {
    var old = channel;
    channel = null; // first, so the CLOSED this triggers is ignored
    realtimeUp = false;
    if (realtimeRetry) { clearTimeout(realtimeRetry); realtimeRetry = null; }
    if (old && client) { try { client.removeChannel(old); } catch (e) {} }
  }

  // A pull can finish before React has mounted and registered its handler.
  // Buffer the latest value per key and replay it on registration so a fast
  // network never races the app into showing stale local data.
  var lastEmitted = Object.create(null);

  function emitRemote(key, value) {
    lastEmitted[key] = value;
    remoteHandlers.forEach(function (fn) { try { fn(key, value); } catch (e) {} });
  }

  // ── PUBLIC API ─────────────────────────────────────────────────────────────
  var api = {
    KEYS: KEYS,
    env: ENV,
    isDev: ENV === 'dev',
    urlForEnv: urlForEnv,

    init: init,

    /* Flush pending writes, then navigate to the other environment. */
    switchEnv: function (env) {
      flushAll();
      var url = urlForEnv(env);
      setTimeout(function () { location.href = url; }, 120);
    },

    load: function (key, fallback) { return localLoad(key, fallback); },

    /* The app's single write path: cache locally, stamp it, queue a push. */
    save: function (key, value) {
      if (canon(localLoad(key, null)) === canon(value)) return;
      localSave(key, value);
      localStamp(key, Date.now());
      queuePush(key, value);
    },

    /* Called when a remote change should be pushed into React state. */
    onRemote: function (fn) {
      remoteHandlers.push(fn);
      Object.keys(lastEmitted).forEach(function (k) { try { fn(k, lastEmitted[k]); } catch (e) {} });
      return function () { remoteHandlers = remoteHandlers.filter(function (f) { return f !== fn; }); };
    },

    onChange: function (fn) {
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
    },

    state: function () {
      return {
        env: ENV,
        configured: configured,
        ready: ready,
        status: status,
        detail: statusDetail,
        email: session && session.user ? session.user.email : null,
        signedIn: !!session,
        downloadedToday: usageToday().bytes,
      };
    },

    signIn: function (email, password) {
      if (!client) return Promise.reject(new Error('Cloud sync is not configured'));
      return client.auth.signInWithPassword({ email: email, password: password }).then(function (res) {
        if (res.error) throw res.error;
        return res.data;
      });
    },

    signUp: function (email, password) {
      if (!client) return Promise.reject(new Error('Cloud sync is not configured'));
      return client.auth.signUp({ email: email, password: password }).then(function (res) {
        if (res.error) throw res.error;
        return res.data;
      });
    },

    /* Emails a link for choosing a new password. Resolves the same way whether
     * or not the address has an account. */
    resetPassword: function (email) {
      if (!client) return Promise.reject(new Error('Cloud sync is not configured'));
      return client.auth.resetPassword(email).then(function (res) {
        if (res.error) throw res.error;
      });
    },

    signOut: function () {
      if (!client) return Promise.resolve();
      return client.auth.signOut();
    },

    /* Replace dev's cloud rows with a snapshot of live, for testing against
     * real data. Never runs in the other direction. */
    copyLiveToDev: function () {
      if (!client || !session) return Promise.reject(new Error('Sign in first'));
      if (ENV !== 'dev') return Promise.reject(new Error('Only available in the dev environment'));

      return client
        .from('fittrack_state')
        .select('key,value')
        .eq('user_id', session.user.id)
        .eq('env', 'live')
        .then(function (res) {
          if (res.error) throw res.error;
          var rows = (res.data || []).map(function (r) {
            return {
              user_id: session.user.id, env: 'dev', key: r.key,
              value: r.value, updated_at: new Date().toISOString(),
            };
          });
          if (!rows.length) throw new Error('No live data found to copy');
          return client.from('fittrack_state').upsert(rows, { onConflict: 'user_id,env,key' });
        })
        .then(function (res) {
          if (res && res.error) throw res.error;
          // Drop our cached view of the server so the pull re-reads everything
          // and pushes the copied rows into the running UI.
          // Drop the local dev cache entirely so this is a true replace rather
          // than a union — otherwise stale dev-only days would survive the copy.
          KEYS.forEach(function (k) {
            delete lastSeen[k];
            localStamp(k, 0);
            try { localStorage.removeItem(nsKey(k)); } catch (e) {}
          });
          return pullAll();
        });
    },

    flush: flushAll,
  };

  window.FTSync = api;

  // Don't lose the last few seconds of edits when the window closes.
  window.addEventListener('beforeunload', flushAll);

  /* A minimized window has no one reading it, yet realtime would still send
   * it the whole ft_days row on every save from any device. Drop the socket
   * after two minutes hidden; coming back reconnects and checks timestamps. */
  var HIDDEN_DISCONNECT_MS = 2 * 60 * 1000;
  var hiddenTimer = null;

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      flushAll();
      if (hiddenTimer) clearTimeout(hiddenTimer);
      hiddenTimer = setTimeout(function () {
        hiddenTimer = null;
        if (document.visibilityState === 'hidden') teardownRealtime();
      }, HIDDEN_DISCONNECT_MS);
    } else {
      if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null; }
      refresh(true);
    }
  });

  /* Focus, not just visibility: a desktop window sitting behind another one is
   * still `visible`, so visibilitychange never fires when you click back into
   * it. Focus is the signal that someone is about to read the screen. */
  window.addEventListener('focus', function () { refresh(); });

  // Coming back online is the other moment we are likely to be stale.
  window.addEventListener('online', function () {
    if (!client || !session) return;
    lastPull = Date.now();
    pullAll();
    setupRealtime();
  });

  setInterval(function () {
    if (document.visibilityState === 'hidden') return;
    var floor = realtimeUp ? POLL_REALTIME_MS : POLL_FALLBACK_MS;
    if (Date.now() - lastPull >= floor - 1000) refresh(true);
  }, POLL_FALLBACK_MS);
})();
