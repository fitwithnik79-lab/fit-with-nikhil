/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState, useRef } from 'react';
import { onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, GoogleAuthProvider, signOut, User } from 'firebase/auth';
import { doc, getDoc, getDocFromCache, setDoc, updateDoc, collection, query, where, getDocs, serverTimestamp } from 'firebase/firestore';
import { auth, db } from './lib/firebase';
import { clearAllCaches } from './lib/firestoreCache';
import { UserProfile, UserRole } from './types';
import { handleFirestoreError, isQuotaExceededError, OperationType } from './lib/firestoreErrors';
import { LogOut, Dumbbell, Shield, AlertTriangle, RefreshCcw } from 'lucide-react';
import { motion } from 'motion/react';
import AdminDashboard from './components/AdminDashboard';
import ClientDashboard from './components/ClientDashboard';
import LandingPage from './components/LandingPage';
import MainWelcomePage from './components/MainWelcomePage';
import ErrorBoundary from './components/ErrorBoundary';
import { DynamicKineticLogo } from './components/DynamicKineticLogo';
import { NotificationBanner } from './components/NotificationBanner';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [previewClientId, setPreviewClientId] = useState<string | null>(null);
  const [previewProfile, setPreviewProfile] = useState<UserProfile | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const bloomLayerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onQuotaExceeded = () => setQuotaExceeded(true);
    window.addEventListener('firestore-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('firestore-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    let isMounted = true;

    // Check for redirect result on load
    getRedirectResult(auth)
      .then((result) => {
        if (result?.user) {
          console.log("Logged in via redirect successfully:", result.user.email);
        }
      })
      .catch((error) => {
        console.error("Redirect login error:", error);
      });

    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (!isMounted) return;
      if (currentUser) {
        setUser(currentUser);
        setQuotaExceeded(false);
        try {
          const userDocRef = doc(db, 'users', currentUser.uid);
          let quotaErrorDetected = false;
          const userDoc = await getDoc(userDocRef).catch(async (err) => {
            if (isQuotaExceededError(err)) {
              quotaErrorDetected = true;
              handleFirestoreError(err, OperationType.GET, `users/${currentUser.uid}`);
              return null;
            }
            console.warn(`getDoc failed for users/${currentUser.uid} (possibly offline), attempting cache fallback:`, err);
            try {
              return await getDocFromCache(userDocRef);
            } catch {
              handleFirestoreError(err, OperationType.GET, `users/${currentUser.uid}`);
              return null;
            }
          });
          if (!isMounted) return;
          if (quotaErrorDetected) {
            setQuotaExceeded(true);
            setLoading(false);
            return;
          }

          const isAdminEmail = currentUser.email?.toLowerCase() === 'fitwithnik79@gmail.com';

          if (userDoc && userDoc.exists()) {
            const userData = userDoc.data() as UserProfile;
            const updateFields: Record<string, any> = {};
            const sessionLoginKey = `fwn_login_synced_${currentUser.uid}`;
            const alreadySyncedThisSession = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(sessionLoginKey) === '1';

            if (!alreadySyncedThisSession) {
              updateFields.lastLogin = serverTimestamp();
            }

            if (currentUser.photoURL && !userData.photoURL) {
              updateFields.photoURL = currentUser.photoURL;
              userData.photoURL = currentUser.photoURL;
            }

            if (isAdminEmail && userData.role !== 'admin') {
              updateFields.role = 'admin';
              userData.role = 'admin';
            }

            if (Object.keys(updateFields).length > 0) {
              updateDoc(userDocRef, updateFields)
                .then(() => {
                  if (typeof sessionStorage !== 'undefined') {
                    sessionStorage.setItem(sessionLoginKey, '1');
                  }
                })
                .catch(err => console.error("Error syncing user session metadata:", err));
            }

            setProfile({ ...userData });
          } else if (!userDoc) {
            const fallbackProfile: UserProfile = {
              uid: currentUser.uid,
              email: currentUser.email || '',
              role: isAdminEmail ? 'admin' : 'client',
              displayName: currentUser.displayName || currentUser.email?.split('@')[0] || 'User',
              photoURL: currentUser.photoURL || '',
              createdAt: serverTimestamp(),
              onboardingComplete: true
            };
            setProfile(fallbackProfile);
          } else {
            const urlParams = new URLSearchParams(window.location.search);
            const inviteParam = urlParams.get('invite') || urlParams.get('token');
            const userEmailLower = currentUser.email ? currentUser.email.toLowerCase() : '';

            let matchedDoc: UserProfile | null = null;
            let matchedDocId: string | null = null;

            if (userEmailLower) {
              const emailQuery = query(collection(db, 'users'), where('email', '==', userEmailLower));
              const emailSnap = await getDocs(emailQuery).catch(() => null);
              if (emailSnap && !emailSnap.empty) {
                matchedDocId = emailSnap.docs[0].id;
                matchedDoc = emailSnap.docs[0].data() as UserProfile;
              }
            }

            if (!matchedDoc && inviteParam) {
              const tokenQuery = query(collection(db, 'users'), where('inviteToken', '==', inviteParam));
              const tokenSnap = await getDocs(tokenQuery).catch(() => null);
              if (tokenSnap && !tokenSnap.empty) {
                matchedDocId = tokenSnap.docs[0].id;
                matchedDoc = tokenSnap.docs[0].data() as UserProfile;
              }
            }

            if (!isMounted) return;

            if (matchedDoc && matchedDocId && matchedDocId !== currentUser.uid) {
              const linkedProfile: UserProfile = {
                ...matchedDoc,
                uid: currentUser.uid,
                email: currentUser.email || matchedDoc.email,
                role: isAdminEmail ? 'admin' : (matchedDoc.role || 'client'),
                displayName: currentUser.displayName || matchedDoc.displayName || currentUser.email?.split('@')[0] || 'User',
                photoURL: currentUser.photoURL || matchedDoc.photoURL || '',
                lastLogin: serverTimestamp(),
              };
              await setDoc(userDocRef, linkedProfile).catch(err => handleFirestoreError(err, OperationType.CREATE, `users/${currentUser.uid}`));
              setProfile(linkedProfile);
            } else {
              const newProfile: UserProfile = {
                uid: currentUser.uid,
                email: currentUser.email || '',
                role: isAdminEmail ? 'admin' : 'client',
                displayName: currentUser.displayName || currentUser.email?.split('@')[0] || 'User',
                photoURL: currentUser.photoURL || '',
                createdAt: serverTimestamp(),
                lastLogin: serverTimestamp()
              };
              await setDoc(userDocRef, newProfile).catch(err => handleFirestoreError(err, OperationType.CREATE, `users/${currentUser.uid}`));
              setProfile(newProfile);
            }
          }
        } catch (error) {
          console.error('Error in auth state change:', error);
        }
      } else {
        clearAllCaches();
        setUser(null);
        setProfile(null);
        setPreviewClientId(null);
        setPreviewProfile(null);
      }
      if (isMounted) setLoading(false);
    });
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  const handleLogin = async () => {
    setSigningIn(true);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({
      prompt: 'select_account'
    });

    try {
      await signInWithPopup(auth, provider);
    } catch (error: any) {
      console.warn('Popup login failed or was blocked. Attempting fallback redirect...', error);
      if (error.code === 'auth/unauthorized-domain') {
        alert('This domain is not authorized in Firebase. Please add your domain to Firebase Console -> Authentication -> Settings -> Authorized Domains.');
      } else {
        try {
          await signInWithRedirect(auth, provider);
        } catch (redirectError: any) {
          console.error('Fallback redirect login error:', redirectError);
          if (redirectError?.code === 'auth/unauthorized-domain') {
            alert('This domain is not authorized in Firebase. Please add your domain to Firebase Console -> Authentication -> Settings -> Authorized Domains.');
          }
        }
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogout = () => {
    clearAllCaches();
    if (user?.uid && typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(`fwn_login_synced_${user.uid}`);
    }
    return signOut(auth);
  };

  useEffect(() => {
    let cancelled = false;
    if (previewClientId && user) {
      setLoading(true);
      const docRef = doc(db, 'users', previewClientId);
      getDoc(docRef)
        .catch(async () => {
          try {
            return await getDocFromCache(docRef);
          } catch {
            return null;
          }
        })
        .then((docSnap) => {
          if (cancelled) return;
          if (docSnap && docSnap.exists()) {
            setPreviewProfile({ uid: docSnap.id, ...docSnap.data() } as UserProfile);
          }
          setLoading(false);
        });
    } else {
      setPreviewProfile(null);
    }
    return () => {
      cancelled = true;
    };
  }, [previewClientId, user]);

  // Lightweight CSS-only ambient glow opacity without triggering 60fps React re-renders
  useEffect(() => {
    const updateOpacity = (active: boolean) => {
      if (bloomLayerRef.current) {
        bloomLayerRef.current.style.opacity = active ? '0.65' : '0.4';
      }
    };
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const handleActivity = () => {
      updateOpacity(true);
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(() => updateOpacity(false), 1200);
    };
    window.addEventListener('scroll', handleActivity, { passive: true });
    window.addEventListener('mousemove', handleActivity, { passive: true });
    return () => {
      if (timeout) clearTimeout(timeout);
      window.removeEventListener('scroll', handleActivity);
      window.removeEventListener('mousemove', handleActivity);
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center">
        <motion.div
          animate={{ rotate: 360 }}
          transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}
        >
          <Dumbbell className="w-12 h-12 text-orange-500" />
        </motion.div>
      </div>
    );
  }

  if (quotaExceeded) {
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-zinc-900 border border-zinc-800 rounded-2xl p-8 text-center space-y-6 shadow-2xl">
          <div className="flex justify-center">
            <div className="p-4 bg-orange-500/10 rounded-full">
              <AlertTriangle className="w-12 h-12 text-orange-500" />
            </div>
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl font-bold text-white">Daily Database Quota Reached</h2>
            <p className="text-zinc-400 text-sm leading-relaxed">
              The Firestore free-tier daily read limit has been exceeded for this project. Quota resets automatically the next day, or you can upgrade the database plan in the Firebase Console.
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <button
              onClick={() => window.location.reload()}
              className="w-full flex items-center justify-center gap-2 bg-orange-500 text-white font-bold py-3 rounded-xl hover:bg-orange-600 transition-all shadow-lg shadow-orange-500/20 cursor-pointer"
            >
              <RefreshCcw className="w-4 h-4" />
              Retry Connection
            </button>
            {user && (
              <button
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-2 bg-zinc-800 text-zinc-300 font-semibold py-2.5 rounded-xl hover:bg-zinc-700 transition-all cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!user || !profile) {
    return <MainWelcomePage handleLogin={handleLogin} signingIn={signingIn} />;
  }

  // Bypasses the nested margins/headers for client view or client preview to ensure perfect full screen mobile rendering
  const isClientViewActive = (profile.role === 'client' && profile.onboardingComplete) || (previewClientId && previewProfile);

  if (isClientViewActive) {
    const activeProfile = (previewClientId && previewProfile) ? previewProfile : profile;
    return (
      <div className="min-h-screen bg-black text-white relative">
        <NotificationBanner userId={user?.uid} />
        
        {previewClientId && previewProfile && (
          <div className="fixed bottom-6 left-6 z-[120] flex items-center gap-4 bg-orange-500 text-white border border-orange-400 p-4 rounded-2xl shadow-2xl animate-fadeIn">
            <div className="flex items-center gap-3">
              <div className="p-1.5 bg-white/20 rounded-lg">
                <Shield className="w-4 h-4 text-white" />
              </div>
              <div>
                <p className="text-xs font-black leading-none uppercase tracking-wider">Preview Mode</p>
                <p className="text-[10px] text-orange-100 font-bold uppercase tracking-wider">{previewProfile.displayName}</p>
              </div>
            </div>
            <button
              onClick={() => setPreviewClientId(null)}
              className="px-3 py-1.5 bg-white text-orange-600 rounded-xl text-[10px] font-black uppercase tracking-wider hover:bg-orange-50 transition-all shadow-md cursor-pointer"
            >
              Exit
            </button>
          </div>
        )}

        <ErrorBoundary>
          <ClientDashboard 
            user={user} 
            profile={activeProfile} 
            onLogout={handleLogout} 
          />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-white font-sans relative overflow-x-hidden pb-12">
      {/* Ambient background spatial glow blobs */}
      <div className="fixed -top-40 -left-40 w-96 h-96 bg-orange-500/15 rounded-full blur-[120px] pointer-events-none z-0" />
      <div className="fixed top-1/4 -right-40 w-[500px] h-[500px] bg-orange-600/5 rounded-full blur-[150px] pointer-events-none z-0" />
      <div className="fixed -bottom-40 left-1/4 w-[600px] h-[600px] bg-zinc-500/5 rounded-full blur-[180px] pointer-events-none z-0" />

      {/* Dynamic Secondary Bloom Layer - Lightweight CSS opacity transition */}
      <div
        ref={bloomLayerRef}
        className="fixed inset-0 pointer-events-none z-0 overflow-hidden transition-opacity duration-700"
        style={{ opacity: 0.4 }}
      >
        <div className="absolute -left-24 top-24 w-[600px] h-[600px] rounded-full bg-gradient-to-br from-orange-500/10 to-orange-600/0 blur-[130px]" />
        <div className="absolute right-[-10%] top-[40%] w-[550px] h-[550px] rounded-full bg-gradient-to-bl from-orange-600/5 to-zinc-500/0 blur-[140px]" />
      </div>

      <header className="sticky top-4 z-50 px-4 max-w-7xl mx-auto mt-4">
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 rounded-2xl md:rounded-full px-6 py-3 flex items-center justify-between shadow-[0_12px_40px_rgba(0,0,0,0.5)]">
          <div className="flex items-center gap-2">
            <DynamicKineticLogo size="sm" />
          </div>
          
          <div className="flex items-center gap-4">
            <div className="hidden sm:flex flex-col items-end">
              <span className="text-sm font-semibold tracking-wide">{profile.displayName}</span>
              <span className="text-[10px] text-zinc-500 font-bold uppercase tracking-widest bg-zinc-950/60 border border-white/5 px-2 py-0.5 rounded-full">{profile.role}</span>
            </div>
            <button
              onClick={handleLogout}
              className="p-2 bg-white/5 hover:bg-white/10 border border-white/5 hover:border-white/10 rounded-xl transition-all text-zinc-400 hover:text-white cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-8 relative z-10">
        <NotificationBanner userId={user?.uid} />
        <ErrorBoundary>
          {profile.role === 'admin' ? (
            <AdminDashboard user={user} profile={profile} onEnterPreview={(id) => setPreviewClientId(id)} />
          ) : (
            <LandingPage 
              user={user} 
              profile={profile} 
              onComplete={() => setProfile({ ...profile, onboardingComplete: true })} 
            />
          )}
        </ErrorBoundary>
      </main>
    </div>
  );
}
