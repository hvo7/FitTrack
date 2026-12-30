/* The slice of the Firebase SDK that cloud.js uses. `npm run vendor` bundles
 * this into lib/firebase.min.js, which exposes it as window.FTFirebase. */
export { initializeApp } from 'firebase/app';
export {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence,
  onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, sendPasswordResetEmail, connectAuthEmulator,
} from 'firebase/auth';
export {
  initializeFirestore, memoryLocalCache, doc, getDocFromServer, onSnapshot,
  runTransaction, connectFirestoreEmulator, collection, writeBatch,
  deleteField,
} from 'firebase/firestore';
