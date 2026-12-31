import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithPopup,
  signInAnonymously,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendEmailVerification,
  deleteUser,
  signOut,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  testFirestoreConnection,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import { SecureStorage } from '../utils/security';
import { apiUrl } from '../utils/api';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<User | null>;
  signInAsGuest: (displayName?: string) => Promise<User | null>;
  signInWithEmail: (email: string, password: string) => Promise<User | null>;
  signUpWithEmail: (email: string, password: string, displayName: string) => Promise<User | null>;
  sendVerificationEmail: () => Promise<{ success: boolean; error?: string }>;
  deleteAccountAndData: () => Promise<{ success: boolean; error?: string }>;
  signOutUser: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  user: null,
  authReady: false,
  isSigningIn: false,
  authError: null,
  clearAuthError: () => {},
  signInWithGoogle: async () => null,
  signInAsGuest: async () => null,
  signInWithEmail: async () => null,
  signUpWithEmail: async () => null,
  sendVerificationEmail: async () => ({ success: false }),
  deleteAccountAndData: async () => ({ success: false }),
  signOutUser: async () => {},
  getIdToken: async () => null,
});

function formatAuthError(err: any): string {
  const code = err?.code || '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in popup was closed before completing.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled yet in Firebase Authentication. You can still use the app locally or try another sign-in option.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password.';
    case 'auth/email-already-in-use':
      return 'An account already exists with this email. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password should be at least 6 characters.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/requires-recent-login':
      return 'For security, please sign out and sign in again before deleting your account.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for sign-in yet. Add it under Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/network-request-failed':
      return 'Network unavailable. Check your connection and try again.';
    default:
      return err?.message || 'Sign-in failed. Please try again.';
  }
}

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  useEffect(() => {
    testFirestoreConnection();

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (firebaseUser) {
        const storedProfileRaw = SecureStorage.getItem('endlif_user_profile');
        let storedName = '';
        if (storedProfileRaw) {
          try {
            const parsed = JSON.parse(storedProfileRaw);
            if (typeof parsed?.name === 'string') storedName = parsed.name.trim();
          } catch {
            // Ignore malformed cache
          }
        }

        const displayName = (
          firebaseUser.displayName ||
          storedName ||
          firebaseUser.email?.split('@')[0] ||
          (firebaseUser.isAnonymous ? 'Guest User' : 'ENDLIF User')
        ).slice(0, 120);
        const photoUrl = (firebaseUser.photoURL || '').slice(0, 1000);
        const userPath = `users/${firebaseUser.uid}`;

        try {
          const userRef = doc(db, 'users', firebaseUser.uid);
          const existingSnap = await getDoc(userRef);

          if (!existingSnap.exists()) {
            await setDoc(userRef, {
              uid: firebaseUser.uid,
              displayName,
              photoUrl,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            await updateDoc(userRef, {
              displayName,
              photoUrl,
              updatedAt: serverTimestamp(),
            });
          }
        } catch (err) {
          try {
            handleFirestoreError(err, OperationType.WRITE, userPath);
          } catch {
            // Logged by handleFirestoreError
          }
        }

        if (firebaseUser.email) {
          const privatePath = `users/${firebaseUser.uid}/private/profile`;
          try {
            const privateRef = doc(db, 'users', firebaseUser.uid, 'private', 'profile');
            const privateSnap = await getDoc(privateRef);
            const email = firebaseUser.email.toLowerCase().slice(0, 254);

            if (!privateSnap.exists()) {
              await setDoc(privateRef, {
                ownerUid: firebaseUser.uid,
                email,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            } else {
              await updateDoc(privateRef, {
                email,
                updatedAt: serverTimestamp(),
              });
            }
          } catch (err) {
            try {
              handleFirestoreError(err, OperationType.WRITE, privatePath);
            } catch {
              // Logged by handleFirestoreError
            }
          }
        }
      }
    });

    return () => unsubscribe();
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      return result.user;
    } catch (err: any) {
      setAuthError(formatAuthError(err));
      return null;
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signInAsGuest = useCallback(async (displayName?: string): Promise<User | null> => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const result = await signInAnonymously(auth);
      if (displayName?.trim()) {
        await updateProfile(result.user, { displayName: displayName.trim().slice(0, 120) }).catch(() => {});
      }
      return result.user;
    } catch (err: any) {
      setAuthError(formatAuthError(err));
      return null;
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string): Promise<User | null> => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const result = await signInWithEmailAndPassword(auth, email.trim(), password);
      return result.user;
    } catch (err: any) {
      setAuthError(formatAuthError(err));
      return null;
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signUpWithEmail = useCallback(
    async (email: string, password: string, displayName: string): Promise<User | null> => {
      setIsSigningIn(true);
      setAuthError(null);
      try {
        const result = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (displayName.trim()) {
          await updateProfile(result.user, { displayName: displayName.trim().slice(0, 120) }).catch(() => {});
        }
        // Send verification email silently so users aren't blocked from opening the app;
        // email verification unlocks email-based guardian matching.
        sendEmailVerification(result.user).catch(() => {});
        return result.user;
      } catch (err: any) {
        setAuthError(formatAuthError(err));
        return null;
      } finally {
        setIsSigningIn(false);
      }
    },
    []
  );

  const sendVerificationEmail = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    if (!auth.currentUser || auth.currentUser.isAnonymous || !auth.currentUser.email) {
      return { success: false, error: 'Add an email account first to verify your email.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: formatAuthError(err) };
    }
  }, []);

  const deleteAccountAndData = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      SecureStorage.clearSensitiveSessionData();
      localStorage.removeItem('endlif_onboarding_complete');
      return { success: true };
    }

    try {
      const idToken = await currentUser.getIdToken().catch(() => null);
      if (idToken) {
        await fetch(apiUrl('/api/account'), {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${idToken}` },
        }).catch(() => {});
      }

      // Remove owner private profile best-effort before deleting auth identity
      await deleteDoc(doc(db, 'users', currentUser.uid, 'private', 'profile')).catch(() => {});

      await deleteUser(currentUser);
      SecureStorage.clearSensitiveSessionData();
      localStorage.removeItem('endlif_onboarding_complete');
      return { success: true };
    } catch (err: any) {
      const msg = formatAuthError(err);
      setAuthError(msg);
      return { success: false, error: msg };
    }
  }, []);

  const signOutUser = useCallback(async (): Promise<void> => {
    SecureStorage.clearSensitiveSessionData();
    await signOut(auth);
  }, []);

  const getIdToken = useCallback(async (): Promise<string | null> => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }, []);

  return (
    <FirebaseContext.Provider
      value={{
        user,
        authReady,
        isSigningIn,
        authError,
        clearAuthError,
        signInWithGoogle,
        signInAsGuest,
        signInWithEmail,
        signUpWithEmail,
        sendVerificationEmail,
        deleteAccountAndData,
        signOutUser,
        getIdToken,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebaseAuth() {
  return useContext(FirebaseContext);
}
