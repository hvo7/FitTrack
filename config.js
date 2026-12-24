/* FitTrack — cloud configuration.
 *
 * The FIREBASE values are SAFE TO COMMIT to a public repo. A Firebase web
 * config only says which project to talk to; it grants nothing on its own. All
 * access is gated by the security rules in firebase/firestore.rules, which
 * restrict every document to the signed-in user who owns it.
 *
 * Never put a service account key here — that bypasses the rules.
 *
 * Copy them from: Firebase console -> Project settings -> Your apps.
 *
 * Leave them blank and FitTrack still works — it just runs local-only,
 * with no sign-in and no sync.
 */
window.FT_CONFIG = {
  FIREBASE: {
    apiKey: 'AIzaSyAAR6JlO7sHwcsS1x2TA2jp66mi_sCJWDo',
    authDomain: 'fittrack-2a9ce.firebaseapp.com',
    projectId: 'fittrack-2a9ce',
    appId: '1:631424251847:web:04ccffa95c18b8eae1cbe2',
  },

  /* Where the app is deployed, with no trailing slash — e.g.
   * 'https://hvo7.github.io/FitTrack'.
   *
   * Setting this makes the Electron desktop app load the deployed build
   * instead of its bundled copy, so pushing to GitHub updates your desktop
   * app too, with no reinstall. Leave blank to always run the bundled copy.
   */
  APP_URL: 'https://hvo7.github.io/FitTrack',
};
