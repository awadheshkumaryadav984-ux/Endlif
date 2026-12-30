import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { User, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  testFirestoreConnection,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import { SecureStorage } from '../utils/security';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<User | null>;
  signOutUser: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  user: null,
  authReady: false,
  isSigningIn: false,
  authError: null,
  signInWithGoogle: async () => null,
  signOutUser: async () => {},
  getIdToken: async () => null,
});

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    testFirestoreConnection();

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (firebaseUser && firebaseUser.emailVerified) {
        const displayName = (firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'ENDLIF Guardian').slice(0, 120);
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
      const msg = err?.code === 'auth/popup-closed-by-user'
        ? 'Sign-in popup was closed before completing.'
        : err?.message || 'Google sign-in failed.';
      setAuthError(msg);
      return null;
    } finally {
      setIsSigningIn(false);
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
        signInWithGoogle,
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
