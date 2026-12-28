import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  RecaptchaVerifier,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut,
  type ConfirmationResult,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { AdminPortal } from './components/AdminPortal';
import { AuthPortalView } from './components/AuthPortalView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { StudentPortal } from './components/StudentPortal';
import type { ToastMessage } from './components/ToastBanner';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  formatReadableError,
  googleProvider,
  handleFirestoreError,
  normalizePhoneToE164,
  OperationType,
  testConnection,
} from './lib/firebase';
import { ensureDefaultSettings } from './lib/seedData';
import { validateStudentInput } from './lib/validation';
import type {
  BookIssueRecord,
  BookRecord,
  BookReturnRecord,
  LibrarySettingsRecord,
  NotificationRecord,
  PaymentRecord,
  StudentRecord,
} from './types';

const DEFAULT_SETTINGS: LibrarySettingsRecord = {
  libraryName: 'University Central Library',
  paymentReceiverId: 'library.fees@upi',
  paymentPayeeName: 'University Central Library',
  currencyCode: 'INR',
  defaultLoanDays: 14,
  defaultDailyFine: 10,
  updatedAt: null,
};

function mapDocs<T extends { id: string }>(
  snapshot: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }
): T[] {
  return snapshot.docs.map((d) => ({
    id: d.id,
    ...d.data(),
  })) as T[];
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [portalIntent, setPortalIntent] = useState<'student' | 'admin'>(() => {
    try {
      return sessionStorage.getItem('smart_library_portal') === 'admin' ? 'admin' : 'student';
    } catch {
      return 'student';
    }
  });
  const updatePortalIntent = useCallback((portal: 'student' | 'admin') => {
    setPortalIntent(portal);
    try {
      sessionStorage.setItem('smart_library_portal', portal);
    } catch {
      // Ignore storage errors
    }
  }, []);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [studentProfile, setStudentProfile] = useState<StudentRecord | null>(null);
  const [loadingRole, setLoadingRole] = useState(false);
  const [busyAuth, setBusyAuth] = useState(false);
  const [authToast, setAuthToast] = useState<ToastMessage | null>(null);
  const [scannedCardPrefill, setScannedCardPrefill] = useState('');
  const [phoneOtpSentTo, setPhoneOtpSentTo] = useState('');
  const confirmationRef = useRef<ConfirmationResult | null>(null);
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);

  // Shared domain data loaded after auth + role verification
  const [settings, setSettings] = useState<LibrarySettingsRecord>(DEFAULT_SETTINGS);
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [issues, setIssues] = useState<BookIssueRecord[]>([]);
  const [returns, setReturns] = useState<BookReturnRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);

  const showAuthToast = (tone: ToastMessage['tone'], text: string) => {
    setAuthToast({ id: String(Date.now()), tone, text });
  };

  useEffect(() => {
    void testConnection();
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const loadRoleAndData = useCallback(async (activeUser: User, targetPortal: 'student' | 'admin') => {
    setLoadingRole(true);
    try {
      const uid = activeUser.uid;
      const email = (activeUser.email || '').toLowerCase();
      const verifiedBootstrapped = Boolean(activeUser.emailVerified && email === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase());

      let adminFlag = verifiedBootstrapped;
      if (!adminFlag && activeUser.emailVerified) {
        try {
          const adminSnap = await getDoc(doc(db, 'admins', uid));
          adminFlag = adminSnap.exists();
        } catch {
          adminFlag = false;
        }
      }
      setIsAdminUser(adminFlag);

      // Load public library settings
      try {
        const setSnap = await getDoc(doc(db, 'librarySettings', 'config'));
        if (setSnap.exists()) {
          setSettings(setSnap.data() as LibrarySettingsRecord);
        } else if (adminFlag) {
          await ensureDefaultSettings();
        }
      } catch {
        // Keep defaults
      }

      // Load student record for this uid (verified email OR verified phone number)
      const isStudentVerified = Boolean(activeUser.emailVerified || activeUser.phoneNumber);
      let currentStudent: StudentRecord | null = null;
      if (isStudentVerified) {
        try {
          const stuSnap = await getDoc(doc(db, 'students', uid));
          if (stuSnap.exists()) {
            currentStudent = { id: stuSnap.id, ...stuSnap.data() } as StudentRecord;
          }
        } catch {
          currentStudent = null;
        }
      }
      setStudentProfile(currentStudent);

      // Always fetch bounded books catalog for signed-in users
      const booksSnap = await getDocs(query(collection(db, 'books'), orderBy('title'), limit(200)));
      setBooks(mapDocs<BookRecord>(booksSnap));

      const effectivePortal: 'student' | 'admin' =
        adminFlag && !currentStudent ? 'admin' : targetPortal;

      if (effectivePortal !== targetPortal) {
        updatePortalIntent(effectivePortal);
      }

      if (adminFlag && effectivePortal === 'admin') {
        const [stuList, issList, retList, payList, notifList] = await Promise.all([
          getDocs(query(collection(db, 'students'), limit(200))),
          getDocs(query(collection(db, 'bookIssues'), orderBy('createdAt', 'desc'), limit(250))),
          getDocs(query(collection(db, 'bookReturns'), orderBy('createdAt', 'desc'), limit(200))),
          getDocs(query(collection(db, 'payments'), orderBy('createdAt', 'desc'), limit(250))),
          getDocs(query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(200))),
        ]);
        setStudents(mapDocs<StudentRecord>(stuList));
        setIssues(mapDocs<BookIssueRecord>(issList));
        setReturns(mapDocs<BookReturnRecord>(retList));
        setPayments(mapDocs<PaymentRecord>(payList));
        setNotifications(mapDocs<NotificationRecord>(notifList));
      } else if (currentStudent && (activeUser.emailVerified || activeUser.phoneNumber)) {
        const [issList, payList, notifList] = await Promise.all([
          getDocs(query(collection(db, 'bookIssues'), where('studentId', '==', uid), limit(150))),
          getDocs(query(collection(db, 'payments'), where('studentId', '==', uid), limit(150))),
          getDocs(query(collection(db, 'notifications'), where('studentId', '==', uid), limit(100))),
        ]);
        const sortedIssues = mapDocs<BookIssueRecord>(issList).sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() ?? 0;
          const tb = b.createdAt?.toMillis?.() ?? 0;
          return tb - ta;
        });
        const sortedPayments = mapDocs<PaymentRecord>(payList).sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() ?? 0;
          const tb = b.createdAt?.toMillis?.() ?? 0;
          return tb - ta;
        });
        const sortedNotifs = mapDocs<NotificationRecord>(notifList).sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() ?? 0;
          const tb = b.createdAt?.toMillis?.() ?? 0;
          return tb - ta;
        });
        setIssues(sortedIssues);
        setPayments(sortedPayments);
        setNotifications(sortedNotifs);
      }
    } catch (error) {
      showAuthToast('error', formatReadableError(error, 'Failed to load library data.'));
    } finally {
      setLoadingRole(false);
    }
  }, [updatePortalIntent]);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setIsAdminUser(false);
      setStudentProfile(null);
      setBooks([]);
      setStudents([]);
      setIssues([]);
      setReturns([]);
      setPayments([]);
      setNotifications([]);
      return;
    }
    void loadRoleAndData(user, portalIntent);
  }, [authReady, user, portalIntent, loadRoleAndData]);

  const handleRefresh = useCallback(async () => {
    if (!user) return;
    await loadRoleAndData(user, portalIntent);
  }, [user, portalIntent, loadRoleAndData]);

  const handleGoogleSignIn = async (portal: 'student' | 'admin') => {
    updatePortalIntent(portal);
    setBusyAuth(true);
    setAuthToast(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      showAuthToast('error', formatReadableError(error, 'Google Sign-In failed.'));
    } finally {
      setBusyAuth(false);
    }
  };

  const resetRecaptcha = () => {
    if (recaptchaRef.current) {
      try {
        recaptchaRef.current.clear();
      } catch {
        // Ignore cleanup errors
      }
      recaptchaRef.current = null;
    }
  };

  const handleSendPhoneOtp = async (rawPhone: string) => {
    const e164 = normalizePhoneToE164(rawPhone);
    if (!/^\+[1-9]\d{6,14}$/.test(e164)) {
      showAuthToast('error', 'Please enter a valid mobile number (e.g. 9876543210 or +91 98765 43210).');
      return;
    }
    updatePortalIntent('student');
    setBusyAuth(true);
    setAuthToast(null);
    try {
      resetRecaptcha();
      const verifier = new RecaptchaVerifier(auth, 'recaptcha-container', {
        size: 'invisible',
      });
      recaptchaRef.current = verifier;
      const result = await signInWithPhoneNumber(auth, e164, verifier);
      confirmationRef.current = result;
      setPhoneOtpSentTo(e164);
      showAuthToast('success', `OTP sent to ${e164}. Enter the 6-digit verification code below.`);
    } catch (error) {
      resetRecaptcha();
      showAuthToast('error', formatReadableError(error, 'Could not send OTP to this phone number.'));
    } finally {
      setBusyAuth(false);
    }
  };

  const handleVerifyPhoneOtp = async (otpCode: string) => {
    const code = otpCode.trim().replace(/\D/g, '');
    if (code.length !== 6) {
      showAuthToast('error', 'Please enter the 6-digit OTP code sent to your phone.');
      return;
    }
    if (!confirmationRef.current) {
      showAuthToast('error', 'Please request an OTP first.');
      return;
    }
    setBusyAuth(true);
    setAuthToast(null);
    try {
      await confirmationRef.current.confirm(code);
      confirmationRef.current = null;
      setPhoneOtpSentTo('');
      resetRecaptcha();
    } catch (error) {
      showAuthToast('error', formatReadableError(error, 'Invalid or expired OTP code.'));
    } finally {
      setBusyAuth(false);
    }
  };

  const handleResetPhoneOtp = () => {
    confirmationRef.current = null;
    setPhoneOtpSentTo('');
    resetRecaptcha();
    setAuthToast(null);
  };

  const handleEmailSignIn = async (
    portal: 'student' | 'admin',
    email: string,
    password: string,
    phoneNumber?: string
  ) => {
    updatePortalIntent(portal);
    setBusyAuth(true);
    setAuthToast(null);
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (portal === 'admin' && phoneNumber && cred.user.emailVerified) {
        try {
          const admSnap = await getDoc(doc(db, 'admins', cred.user.uid));
          if (admSnap.exists()) {
            const savedPhone = String(admSnap.data().phoneNumber || '').replace(/\D/g, '');
            const inputPhone = phoneNumber.replace(/\D/g, '');
            if (savedPhone && inputPhone && savedPhone !== inputPhone) {
              await signOut(auth);
              showAuthToast('error', 'Admin phone number does not match our authorized record.');
            }
          }
        } catch {
          // Verified by RBAC rules on load
        }
      }
    } catch (error) {
      showAuthToast('error', formatReadableError(error, 'Sign-in failed.'));
    } finally {
      setBusyAuth(false);
    }
  };

  const handleStudentEmailRegister = async (payload: {
    studentName: string;
    email: string;
    password: string;
    phoneNumber: string;
    usn: string;
    department: string;
    libraryCardNumber: string;
  }) => {
    const err = validateStudentInput(payload);
    if (err) {
      showAuthToast('error', err);
      return;
    }
    updatePortalIntent('student');
    setBusyAuth(true);
    setAuthToast(null);
    try {
      const cred = await createUserWithEmailAndPassword(auth, payload.email.trim(), payload.password);
      await setDoc(doc(db, 'students', cred.user.uid), {
        uid: cred.user.uid,
        studentName: payload.studentName.trim(),
        email: payload.email.trim(),
        phoneNumber: payload.phoneNumber.trim(),
        usn: payload.usn.trim().toUpperCase(),
        department: payload.department.trim(),
        libraryCardNumber: payload.libraryCardNumber.trim().toUpperCase(),
        role: 'student',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await loadRoleAndData(cred.user, 'student');
    } catch (error) {
      showAuthToast('error', formatReadableError(error, 'Could not complete registration.'));
    } finally {
      setBusyAuth(false);
    }
  };

  const handleCompleteStudentProfile = async (payload: {
    studentName: string;
    email: string;
    phoneNumber: string;
    usn: string;
    department: string;
    libraryCardNumber: string;
  }) => {
    if (!user) return;
    const err = validateStudentInput(payload);
    if (err) {
      showAuthToast('error', err);
      return;
    }
    setBusyAuth(true);
    setAuthToast(null);
    try {
      const newRecord = {
        uid: user.uid,
        studentName: payload.studentName.trim(),
        email: payload.email.trim(),
        phoneNumber: payload.phoneNumber.trim(),
        usn: payload.usn.trim().toUpperCase(),
        department: payload.department.trim(),
        libraryCardNumber: payload.libraryCardNumber.trim().toUpperCase(),
        role: 'student' as const,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'students', user.uid), newRecord);
      await loadRoleAndData(user, 'student');
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.CREATE, `students/${user.uid}`);
      } catch (wrapped) {
        showAuthToast('error', formatReadableError(wrapped, 'Could not save student profile.'));
      }
    } finally {
      setBusyAuth(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAuthToast(null);
  };

  if (!authReady || (user && loadingRole && !studentProfile && !isAdminUser)) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 rounded-full border-2 border-slate-200 border-t-blue-700 animate-spin" />
          <p className="text-sm text-slate-600">Loading Smart Library...</p>
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      {!user ? (
        <AuthPortalView
          mode="auth"
          initialPortal={portalIntent}
          userEmail=""
          userPhone=""
          userDisplayName=""
          scannedCardPrefill={scannedCardPrefill}
          busy={busyAuth}
          toast={authToast}
          phoneOtpSentTo={phoneOtpSentTo}
          onDismissToast={() => setAuthToast(null)}
          onPortalChange={(portal) => {
            updatePortalIntent(portal);
            setAuthToast(null);
          }}
          onScannedCardPrefill={setScannedCardPrefill}
          onGoogleSignIn={handleGoogleSignIn}
          onSendPhoneOtp={handleSendPhoneOtp}
          onVerifyPhoneOtp={handleVerifyPhoneOtp}
          onResetPhoneOtp={handleResetPhoneOtp}
          onEmailSignIn={handleEmailSignIn}
          onStudentEmailRegister={handleStudentEmailRegister}
          onCompleteStudentProfile={handleCompleteStudentProfile}
          onSignOut={handleSignOut}
        />
      ) : portalIntent === 'admin' ? (
        isAdminUser ? (
          <AdminPortal
            adminUid={user.uid}
            adminEmail={user.email || ''}
            students={students}
            books={books}
            issues={issues}
            returns={returns}
            payments={payments}
            notifications={notifications}
            settings={settings}
            onRefresh={handleRefresh}
            onSettingsUpdated={setSettings}
            onOpenStudentPreview={() => updatePortalIntent('student')}
            onSignOut={handleSignOut}
          />
        ) : (
          <AuthPortalView
            mode="admin_denied"
            initialPortal="admin"
            userEmail={user.email || user.phoneNumber || ''}
            userPhone={user.phoneNumber || ''}
            userDisplayName={user.displayName || ''}
            scannedCardPrefill={scannedCardPrefill}
            busy={busyAuth}
            toast={authToast}
            phoneOtpSentTo=""
            onDismissToast={() => setAuthToast(null)}
            onPortalChange={(portal) => updatePortalIntent(portal)}
            onScannedCardPrefill={setScannedCardPrefill}
            onGoogleSignIn={handleGoogleSignIn}
            onSendPhoneOtp={handleSendPhoneOtp}
            onVerifyPhoneOtp={handleVerifyPhoneOtp}
            onResetPhoneOtp={handleResetPhoneOtp}
            onEmailSignIn={handleEmailSignIn}
            onStudentEmailRegister={handleStudentEmailRegister}
            onCompleteStudentProfile={handleCompleteStudentProfile}
            onSignOut={handleSignOut}
          />
        )
      ) : !studentProfile ? (
        <AuthPortalView
          mode="complete_student_profile"
          initialPortal="student"
          userEmail={user.email || ''}
          userPhone={user.phoneNumber || ''}
          userDisplayName={user.displayName || ''}
          scannedCardPrefill={scannedCardPrefill}
          busy={busyAuth}
          toast={authToast}
          phoneOtpSentTo=""
          onDismissToast={() => setAuthToast(null)}
          onPortalChange={(portal) => updatePortalIntent(portal)}
          onScannedCardPrefill={setScannedCardPrefill}
          onGoogleSignIn={handleGoogleSignIn}
          onSendPhoneOtp={handleSendPhoneOtp}
          onVerifyPhoneOtp={handleVerifyPhoneOtp}
          onResetPhoneOtp={handleResetPhoneOtp}
          onEmailSignIn={handleEmailSignIn}
          onStudentEmailRegister={handleStudentEmailRegister}
          onCompleteStudentProfile={handleCompleteStudentProfile}
          onSignOut={handleSignOut}
          isAdminUser={isAdminUser}
        />
      ) : (
        <StudentPortal
          student={studentProfile}
          books={books}
          issues={issues}
          payments={payments}
          notifications={notifications}
          settings={settings}
          isAdminViewing={isAdminUser}
          onSwitchToAdmin={isAdminUser ? () => updatePortalIntent('admin') : undefined}
          onStudentUpdated={setStudentProfile}
          onDataRefresh={handleRefresh}
          onSignOut={handleSignOut}
        />
      )}
    </ErrorBoundary>
  );
}
