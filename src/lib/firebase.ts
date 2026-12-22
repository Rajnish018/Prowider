import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';

function requiredPublicEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be configured for Firebase Authentication.`);
  return value;
}

const publicConfig = {
  apiKey: requiredPublicEnv('NEXT_PUBLIC_FIREBASE_API_KEY'),
  authDomain: requiredPublicEnv('NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN'),
  projectId: requiredPublicEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID'),
  appId: requiredPublicEnv('NEXT_PUBLIC_FIREBASE_APP_ID'),
};

const app = getApps().length ? getApp() : initializeApp(publicConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const logOut = () => signOut(auth);

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const request = () => fetch(input, { ...init, headers, cache: 'no-store' });
  const response = await request();
  if (response.status !== 401) return response;

  // A Firebase project/configuration change can leave a previous project's ID
  // token in browser storage. Refresh once before treating the session as invalid.
  headers.set('Authorization', `Bearer ${await user.getIdToken(true)}`);
  return request();
}
