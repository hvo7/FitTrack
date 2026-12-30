/* FitTrack — cloud backend adapter (Firebase).
 *
 * sync.js owns the interesting part: merging, debouncing, retries, limits. It
 * talks to its backend through a small table-shaped client — select, upsert,
 * realtime channel, auth — and this file provides that client on top of
 * Firebase Auth and Cloud Firestore. Changing provider again means rewriting
 * this file, not the sync logic.
 *
 * Layout in Firestore (see firebase/firestore.rules):
 *
 *   users/{uid}/envs/{env}               { stamps: { <key>: <updated_at> } }
 *   users/{uid}/envs/{env}/state/{key}   { updated_at, parts, json }
 *   users/{uid}/envs/{env}/state/{key}~1 { updated_at, json }   overflow parts
 *
 *   ingest/{token}                       { uid, env }   Apple Health Shortcut
 *   ingest/{token}/inbox/{auto}          { payload }    one per Shortcut run
 *
 * The stamps document is what keeps usage tiny: devices listen to and poll
 * that one small document, and download a blob only when its stamp changed.
 * Blobs are stored as JSON text, split into parts, because a Firestore
 * document cannot exceed 1 MiB and the diary only ever grows.
 */
(function () {
  'use strict';

  // Characters, not bytes: UTF-8 needs at most 3 bytes per UTF-16 unit, so a
  // part stays under 1 MiB whatever is typed into a meal name.
  var PART_CHARS = 300000;

  function splitJson(json) {
    var parts = [];
    for (var i = 0; i < json.length; i += PART_CHARS) parts.push(json.slice(i, i + PART_CHARS));
    return parts;
  }

  // ── APPLE HEALTH PAYLOADS ──────────────────────────────────────────────────
  /* The phone's Shortcut cannot sign in, so it drops one line of text like
   * "2026-11-23:10450,2026-11-24:6214" into an inbox that only its token opens,
   * and a signed-in device files it. The security rules cap the size;
   * everything else is checked here, and an entry that makes no sense is
   * skipped rather than spoiling the rest. */
  var DAY_MS = 24 * 60 * 60 * 1000;

  function readPayload(text, now) {
    var out = Object.create(null);
    var iso = function (ms) { return new Date(ms).toISOString().slice(0, 10); };
    // Generous by a timezone each way, since the phone's zone is unknown. The
    // lower bound also leaves time for a run that waited for the app to open.
    var min = iso(now - 61 * DAY_MS), max = iso(now + 14 * 3600000);
    String(text).split(',').slice(0, 62).forEach(function (entry) {
      var m = /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(entry);
      if (!m || m[1] < min || m[1] > max) return;
      var ms = Date.parse(m[1] + 'T00:00:00Z');
      if (!isFinite(ms) || iso(ms) !== m[1]) return;
      var steps = Math.round(Number(m[2]));
      if (steps > 100000) return;
      out[m[1]] = steps;
    });
    return out;
  }

  /* Several runs can be waiting, in no particular order. A day's total only
   * grows, so the largest is the latest; the result replaces the stored total
   * and is never added to it. */
  function foldPayloads(existing, payloads, now) {
    var best = Object.create(null), out = {}, d;
    payloads.forEach(function (text) {
      var days = readPayload(text, now);
      for (var date in days) if (!(date in best) || days[date] > best[date]) best[date] = days[date];
    });
    for (d in (existing || {})) out[d] = existing[d];
    for (d in best) {
      out[d] = Object.assign({}, out[d], { steps: best[d], source: 'apple-health', importedAt: new Date(now).toISOString() });
    }
    return out;
  }

  var NO_MATCH = 'That email and password don’t match an account. If you haven’t made one yet, choose Create account.';
  var MESSAGES = {
    'auth/invalid-credential': NO_MATCH,
    'auth/wrong-password': NO_MATCH,
    'auth/user-not-found': NO_MATCH,
    'auth/email-already-in-use': 'That email already has an account. Choose “Have an account” to sign in.',
    'auth/weak-password': 'Use a password of at least 6 characters.',
    'auth/invalid-email': 'That doesn’t look like an email address.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
    'auth/network-request-failed': 'Could not reach the sync server. Check your connection.',
    'auth/operation-not-allowed': 'Email sign-in isn’t switched on in the Firebase project.',
    'auth/admin-restricted-operation': 'New accounts are switched off for this project.',
    'resource-exhausted': 'The free daily sync limit was reached. Edits are saved here and will sync tomorrow.',
    'unavailable': 'Could not reach the sync server',
  };

  function friendly(e) {
    var code = e && e.code;
    return { code: code || '', message: MESSAGES[code] || (e && e.message) || String(e) };
  }

  function createClient(sdk, config, env) {
    var app = sdk.initializeApp(config, 'fittrack-' + env);
    var auth = sdk.initializeAuth(app, {
      persistence: [sdk.indexedDBLocalPersistence, sdk.browserLocalPersistence],
    });
    // localStorage is already the offline store; a second one could only disagree.
    var db = sdk.initializeFirestore(app, { localCache: sdk.memoryLocalCache() });

    if (config.emulator) {
      sdk.connectAuthEmulator(auth, config.emulator.auth, { disableWarnings: true });
      sdk.connectFirestoreEmulator(db, config.emulator.host, config.emulator.port);
    }

    var seen = Object.create(null); // env/key -> stamp of the version this device last read or wrote

    function uid() {
      if (!auth.currentUser) throw new Error('Sign in first');
      return auth.currentUser.uid;
    }
    function envRef(e) { return sdk.doc(db, 'users', uid(), 'envs', e); }
    function partRef(e, key, i) { return sdk.doc(db, 'users', uid(), 'envs', e, 'state', i ? key + '~' + i : key); }

    function readStamps(e) {
      return sdk.getDocFromServer(envRef(e)).then(function (snap) {
        return (snap.exists() && snap.data().stamps) || {};
      });
    }

    function readRow(e, key, retried) {
      return sdk.getDocFromServer(partRef(e, key, 0)).then(function (snap) {
        if (!snap.exists()) return null;
        var head = snap.data(), rest = [];
        for (var i = 1; i < head.parts; i++) rest.push(sdk.getDocFromServer(partRef(e, key, i)));
        return Promise.all(rest).then(function (snaps) {
          var whole = snaps.every(function (s) { return s.exists() && s.data().updated_at === head.updated_at; });
          if (!whole) {
            // Another device saved while we were reading. Once more, then give up.
            if (retried) throw new Error('The data changed while it was downloading');
            return readRow(e, key, true);
          }
          var json = head.json + snaps.map(function (s) { return s.data().json; }).join('');
          return { key: key, env: e, value: JSON.parse(json), updated_at: head.updated_at };
        });
      });
    }

    function select(cols, e, onlyKeys) {
      return readStamps(e).then(function (stamps) {
        var keys = Object.keys(stamps).filter(function (k) { return !onlyKeys || onlyKeys.indexOf(k) !== -1; });
        if (!/\bvalue\b/.test(cols)) {
          return keys.map(function (k) { return { key: k, updated_at: stamps[k] }; });
        }
        return Promise.all(keys.map(function (k) { return readRow(e, k); })).then(function (rows) {
          rows = rows.filter(Boolean);
          rows.forEach(function (r) { seen[e + '/' + r.key] = r.updated_at; });
          return rows;
        });
      });
    }

    /* Writes go through a transaction for two reasons. Offline, a transaction
     * fails (and sync.js keeps the edit and re-merges later) where a plain
     * write would sit in a queue and overwrite newer data on reconnect. And it
     * can refuse when another device saved since this one last read, so the
     * retry merges both edits instead of the last writer winning. */
    // One at a time: every write touches the stamps document, so parallel ones
    // from the same device would only collide with each other.
    var writes = Promise.resolve();
    function upsert(row, replace) {
      var run = writes.then(function () { return commit(row, replace); });
      writes = run.catch(function () {});
      return run;
    }

    function commit(row, replace) {
      var id = row.env + '/' + row.key;
      var before = seen[id];
      var parts = splitJson(JSON.stringify(row.value));
      seen[id] = row.updated_at; // so the listener recognises our own write
      return sdk.runTransaction(db, function (tx) {
        return tx.get(envRef(row.env)).then(function (snap) {
          var stamps = (snap.exists() && snap.data().stamps) || {};
          if (!replace && stamps[row.key] && stamps[row.key] !== before) {
            var conflict = new Error('Merging changes from another device');
            conflict.code = 'conflict';
            throw conflict;
          }
          var next = {};
          next[row.key] = row.updated_at;
          tx.set(envRef(row.env), { stamps: next }, { merge: true });
          parts.forEach(function (json, i) {
            var data = { updated_at: row.updated_at, json: json };
            if (!i) data.parts = parts.length;
            tx.set(partRef(row.env, row.key, i), data);
          });
        });
      }).catch(function (e) {
        if (seen[id] === row.updated_at) seen[id] = before;
        throw e;
      });
    }

    // ── Apple Health inbox ──
    var IMPORT_KEY = 'ft_health_import';

    function fileImports(token, docs, deliver) {
      return readRow(env, IMPORT_KEY).then(function (row) {
        var now = Date.now();
        if (row) seen[env + '/' + IMPORT_KEY] = row.updated_at;
        var next = {
          key: IMPORT_KEY, env: env, updated_at: new Date(now).toISOString(),
          value: foldPayloads(row && row.value, docs.map(function (d) { return String(d.data().payload); }), now),
        };
        return upsert(next).then(function () {
          // Saved first, deleted second: a crash between the two files the same
          // totals again, which changes nothing.
          var batch = sdk.writeBatch(db);
          docs.forEach(function (d) { batch.delete(d.ref); });
          batch.set(envRef(env), { ingest: { last_used_at: next.updated_at } }, { merge: true });
          return batch.commit();
        }).then(function () { deliver({ new: next }); });
      });
    }

    var ingest = {
      url: function (token) {
        return (config.emulator ? 'http://' + config.emulator.host + ':' + config.emulator.port : 'https://firestore.googleapis.com') +
          '/v1/projects/' + config.projectId + '/databases/(default)/documents/ingest/' + (token || '<token>') + '/inbox';
      },
      status: function () {
        return sdk.getDocFromServer(envRef(env)).then(function (snap) {
          var i = snap.exists() && snap.data().ingest;
          return i && i.token ? { connected: true, createdAt: i.created_at, lastUsedAt: i.last_used_at || null } : { connected: false };
        });
      },
      /* Registering replaces: the old token's document goes in the same commit. */
      register: function (token) {
        var at = new Date().toISOString();
        return sdk.runTransaction(db, function (tx) {
          return tx.get(envRef(env)).then(function (snap) {
            var old = snap.exists() && snap.data().ingest;
            if (old && old.token) tx.delete(sdk.doc(db, 'ingest', old.token));
            tx.set(sdk.doc(db, 'ingest', token), { uid: uid(), env: env });
            tx.set(envRef(env), { ingest: { token: token, created_at: at, last_used_at: null } }, { merge: true });
          });
        }).then(function () { return { connected: true, createdAt: at, lastUsedAt: null }; });
      },
      revoke: function () {
        return sdk.runTransaction(db, function (tx) {
          return tx.get(envRef(env)).then(function (snap) {
            var old = snap.exists() && snap.data().ingest;
            if (!old || !old.token) return;
            tx.delete(sdk.doc(db, 'ingest', old.token));
            tx.set(envRef(env), { ingest: sdk.deleteField() }, { merge: true });
          });
        }).then(function () { return { connected: false }; });
      },
    };

    function settle(promise) {
      return promise.then(
        function (data) { return { data: data === undefined ? null : data, error: null }; },
        function (e) { return { data: null, error: friendly(e) }; }
      );
    }
    function attempt(fn) { return settle(Promise.resolve().then(fn)); }

    function sessionOf(user) { return user ? { user: { id: user.uid, email: user.email } } : null; }

    function signedIn(cred) {
      var s = sessionOf(cred.user);
      return { user: s.user, session: s };
    }

    return {
      auth: {
        getSession: function () {
          return auth.authStateReady().then(function () { return { data: { session: sessionOf(auth.currentUser) }, error: null }; });
        },
        onAuthStateChange: function (fn) {
          return sdk.onAuthStateChanged(auth, function (user) { fn(user ? 'SIGNED_IN' : 'SIGNED_OUT', sessionOf(user)); });
        },
        signInWithPassword: function (c) {
          return attempt(function () { return sdk.signInWithEmailAndPassword(auth, c.email.trim(), c.password).then(signedIn); });
        },
        signUp: function (c) {
          return attempt(function () { return sdk.createUserWithEmailAndPassword(auth, c.email.trim(), c.password).then(signedIn); });
        },
        resetPassword: function (email) {
          return attempt(function () { return sdk.sendPasswordResetEmail(auth, email.trim()); }).then(function (res) {
            // Whether an account exists is nobody else's business. Firebase
            // normally hides it already; do the same where it does not.
            return res.error && res.error.code === 'auth/user-not-found' ? { data: null, error: null } : res;
          });
        },
        signOut: function () { return attempt(function () { return sdk.signOut(auth); }); },
      },

      from: function () {
        return {
          select: function (cols) {
            var where = { env: env, keys: null };
            var q = {
              // Rows are always the signed-in user's own; the path says so.
              eq: function (col, v) { if (col === 'env') where.env = v; return q; },
              in: function (_col, keys) { where.keys = keys; return q; },
              then: function (ok, bad) {
                return attempt(function () { return select(cols, where.env, where.keys); }).then(ok, bad);
              },
            };
            return q;
          },
          upsert: function (rows) {
            var bulk = Array.isArray(rows);
            return attempt(function () {
              return Promise.all((bulk ? rows : [rows]).map(function (r) { return upsert(r, bulk); })).then(function () {});
            });
          },
        };
      },

      channel: function () {
        var receive = null, stop = null;
        var ch = {
          on: function (_event, _filter, fn) { receive = fn; return ch; },
          subscribe: function (report) {
            var up = false, closed = false, fetching = Object.create(null);
            var inboxToken = null, unlistenInbox = null, filing = false;

            function watchInbox(token) {
              if (token === inboxToken) return;
              if (unlistenInbox) unlistenInbox();
              inboxToken = token;
              unlistenInbox = !token ? null : sdk.onSnapshot(sdk.collection(db, 'ingest', token, 'inbox'), function (snap) {
                if (closed || filing || snap.empty) return;
                filing = true;
                fileImports(token, snap.docs.slice(0, 200), function (p) { if (!closed) receive(p); })
                  .catch(function () { /* still in the inbox; the next change or reconnect retries */ })
                  .then(function () { filing = false; });
              }, function () { inboxToken = null; });
            }

            var unlisten = sdk.onSnapshot(envRef(env), function (snap) {
              if (closed || snap.metadata.fromCache) return;
              if (!up) { up = true; report('SUBSCRIBED'); }
              var data = (snap.exists() && snap.data()) || {};
              var stamps = data.stamps || {};
              watchInbox((data.ingest && data.ingest.token) || null);
              Object.keys(stamps).forEach(function (key) {
                var id = env + '/' + key;
                if (stamps[key] === seen[id] || stamps[key] === fetching[key]) return;
                fetching[key] = stamps[key];
                readRow(env, key).then(function (row) {
                  if (closed || !row || row.updated_at === seen[id]) return;
                  seen[id] = row.updated_at;
                  receive({ new: row });
                }).catch(function () { /* the timestamp poll will notice it */ })
                  .then(function () { if (fetching[key] === stamps[key]) delete fetching[key]; });
              });
            }, function () { if (!closed) report('CHANNEL_ERROR'); });
            stop = function () { closed = true; unlisten(); if (unlistenInbox) unlistenInbox(); };
            return ch;
          },
          close: function () { if (stop) stop(); },
        };
        return ch;
      },
      removeChannel: function (ch) { ch.close(); },
      ingest: ingest,
    };
  }

  window.FTCloud = { createClient: createClient, splitJson: splitJson, foldPayloads: foldPayloads };
})();
