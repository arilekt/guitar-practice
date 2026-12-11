"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import {
  getFirebaseAuth,
  googleProvider,
  isFirebaseConfigured,
} from "@/lib/firebase";

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  firebaseConfigured: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<boolean>;
  signInWithGoogleIdToken: (idToken: string) => Promise<boolean>;
  signOutUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: false,
  firebaseConfigured: false,
  authError: null,
  signInWithGoogle: async () => false,
  signInWithGoogleIdToken: async () => false,
  signOutUser: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const configured = isFirebaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(configured);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const auth = getFirebaseAuth();
    if (!auth) {
      setLoading(false);
      return;
    }
    void getRedirectResult(auth, browserPopupRedirectResolver).catch((err) => {
      console.error("Redirect sign-in result error:", err);
    });
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setLoading(false);
    });
    return () => unsub();
  }, []);

  const signInWithGoogleIdToken = async (idToken: string): Promise<boolean> => {
    const auth = getFirebaseAuth();
    if (!auth) {
      setAuthError("ยังไม่ได้ตั้งค่า Firebase config");
      return false;
    }
    setAuthError(null);
    try {
      const cred = GoogleAuthProvider.credential(idToken);
      const res = await signInWithCredential(auth, cred);
      setUser(res.user);
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "เข้าสู่ระบบไม่สำเร็จ";
      console.error("signInWithCredential failed:", err);
      setAuthError(`เข้าสู่ระบบไม่สำเร็จ: ${msg}`);
      return false;
    }
  };

  const signInWithGoogle = async (): Promise<boolean> => {
    const auth = getFirebaseAuth();
    if (!auth) {
      setAuthError("ยังไม่ได้ตั้งค่า Firebase config");
      return false;
    }
    setAuthError(null);
    try {
      const res = await signInWithPopup(
        auth,
        googleProvider,
        browserPopupRedirectResolver
      );
      setUser(res.user);
      return true;
    } catch (err: unknown) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return false;
      }
      if (code === "auth/unauthorized-domain") {
        setAuthError("โดเมนนี้ยังไม่ได้เพิ่มใน Firebase Auth > Authorized domains");
        return false;
      }
      setAuthError(`เข้าสู่ระบบไม่สำเร็จ (${code || "popup-error"})`);
      return false;
    }
  };

  const signOutUser = async () => {
    const auth = getFirebaseAuth();
    if (!auth) return;
    setAuthError(null);
    await signOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        firebaseConfigured: configured,
        authError,
        signInWithGoogle,
        signInWithGoogleIdToken,
        signOutUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
