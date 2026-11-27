import { initializeApp } from 'firebase/app';
import { getAuth, setPersistence, browserLocalPersistence } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Single Firestore instance bound to the project's configured database ID
const dbId = (firebaseConfig as any).firestoreDatabaseId;
export const db = getFirestore(app, dbId);

export const storage = getStorage(app);

// Set persistence to local
setPersistence(auth, browserLocalPersistence).catch(err => console.error("Firebase persistence error:", err));

let connectionChecked = false;
export async function testFirestoreConnection(): Promise<void> {
  if (connectionChecked) return;
  connectionChecked = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration (client appears offline).");
    }
  }
}

testFirestoreConnection();

export default app;
