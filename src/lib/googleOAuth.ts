import { getApps, initializeApp } from 'firebase/app';
import { GoogleAuthProvider, getAuth, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const GOOGLE_DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive'] as const;

function getFirebaseAuth() {
  const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  return getAuth(app);
}

/**
 * Opens a Google OAuth popup so an Admin can choose any Google account and grant Drive access.
 * Immediately signs out of the temporary client-side Firebase session after capturing the
 * access token so tokens are only handed off to the Vyntra server and never stored in the browser.
 */
export async function requestGoogleDriveToken(loginHint?: string): Promise<{ accessToken: string; expiresInSec: number }> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_DRIVE_SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {
    prompt: 'select_account consent',
  };
  if (loginHint) {
    params.login_hint = loginHint;
  }
  provider.setCustomParameters(params);

  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google did not return a Drive access token. Please try again.');
    }
    return { accessToken: credential.accessToken, expiresInSec: 3500 };
  } finally {
    // Ensure no Google session or token lingers in the browser.
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out cleanup errors
    }
  }
}
