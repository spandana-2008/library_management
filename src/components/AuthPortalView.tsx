import { useState } from 'react';
import {
  BookOpen,
  CreditCard,
  LogOut,
  Phone,
  ScanLine,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { CameraScannerModal } from './CameraScannerModal';
import { ToastBanner, type ToastMessage } from './ToastBanner';
import { BarcodeDisplay } from './BarcodeDisplay';
import { DEPARTMENT_SUGGESTIONS, FIELD_LIMITS } from '../lib/validation';

const HERO_IMAGE_PATH = '/src/assets/images/library_hero_login_1798045724797.jpg';

interface AuthPortalViewProps {
  mode: 'auth' | 'complete_student_profile' | 'admin_denied';
  initialPortal: 'student' | 'admin';
  userEmail: string;
  userPhone?: string;
  userDisplayName: string;
  scannedCardPrefill: string;
  busy: boolean;
  toast: ToastMessage | null;
  phoneOtpSentTo?: string;
  onDismissToast: () => void;
  onPortalChange: (portal: 'student' | 'admin') => void;
  onScannedCardPrefill: (card: string) => void;
  onGoogleSignIn: (portal: 'student' | 'admin') => Promise<void>;
  onSendPhoneOtp: (phoneNumber: string) => Promise<void>;
  onVerifyPhoneOtp: (otpCode: string) => Promise<void>;
  onResetPhoneOtp: () => void;
  onEmailSignIn: (portal: 'student' | 'admin', email: string, password: string, phoneNumber?: string) => Promise<void>;
  onStudentEmailRegister: (payload: {
    studentName: string;
    email: string;
    password: string;
    phoneNumber: string;
    usn: string;
    department: string;
    libraryCardNumber: string;
  }) => Promise<void>;
  onCompleteStudentProfile: (payload: {
    studentName: string;
    email: string;
    phoneNumber: string;
    usn: string;
    department: string;
    libraryCardNumber: string;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
  isAdminUser?: boolean;
}

export function AuthPortalView({
  mode,
  initialPortal,
  userEmail,
  userPhone = '',
  userDisplayName,
  scannedCardPrefill,
  busy,
  toast,
  phoneOtpSentTo = '',
  onDismissToast,
  onPortalChange,
  onScannedCardPrefill,
  onGoogleSignIn,
  onSendPhoneOtp,
  onVerifyPhoneOtp,
  onResetPhoneOtp,
  onEmailSignIn,
  onStudentEmailRegister,
  onCompleteStudentProfile,
  onSignOut,
  isAdminUser = false,
}: AuthPortalViewProps) {
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Student Phone Number OTP fields
  const [loginPhone, setLoginPhone] = useState('');
  const [otpInput, setOtpInput] = useState('');

  // Student / Admin Login fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [adminPhone, setAdminPhone] = useState('');

  // Student Registration / Complete Profile fields
  const [studentName, setStudentName] = useState(userDisplayName || '');
  const [studentEmail, setStudentEmail] = useState(userEmail || '');
  const [studentPassword, setStudentPassword] = useState('');
  const [phoneNumber, setPhoneNumber] = useState(userPhone || '');
  const [usn, setUsn] = useState('');
  const [department, setDepartment] = useState('');
  const [libraryCardNumber, setLibraryCardNumber] = useState(
    scannedCardPrefill || `LIB-${Math.floor(100000 + Math.random() * 900000)}`
  );

  const handleCardScanned = (code: string) => {
    const cleaned = code.trim().replace(/^CARD:/i, '');
    setLibraryCardNumber(cleaned);
    onScannedCardPrefill(cleaned);
  };

  if (mode === 'admin_denied') {
    return (
      <div className="min-h-screen bg-[#F6F8FC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200/90 rounded-2xl p-8 text-center shadow-xs">
          <div className="w-12 h-12 rounded-xl bg-red-50 text-red-700 flex items-center justify-center mx-auto mb-5">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-semibold text-slate-900 mb-2">Admin access restricted</h1>
          <p className="text-sm text-slate-600 mb-6 leading-relaxed">
            The signed-in account <span className="font-mono text-slate-900">{userEmail}</span> is not registered as an authorized library administrator.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => onPortalChange('student')}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              Open Student Portal
            </button>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'complete_student_profile') {
    return (
      <div className="min-h-screen bg-[#F6F8FC] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-2xl w-full bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-6 sm:px-8 py-6 border-b border-slate-200/80 flex items-start justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold text-slate-900">Complete your student registration</h1>
              <p className="text-sm text-slate-500 mt-1">
                Link your USN, department, phone number, and library card to activate your borrowing account.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {isAdminUser && (
                <button
                  type="button"
                  onClick={() => onPortalChange('admin')}
                  className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Open Admin Portal
                </button>
              )}
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="text-sm font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                Sign out
              </button>
            </div>
          </div>

          <form
            className="p-6 space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void onCompleteStudentProfile({
                studentName: studentName || userDisplayName,
                email: studentEmail || userEmail,
                phoneNumber,
                usn,
                department,
                libraryCardNumber,
              });
            }}
          >
            <ToastBanner toast={toast} onDismiss={onDismissToast} />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="complete-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Student Name
                </label>
                <input
                  id="complete-name"
                  type="text"
                  required
                  value={studentName || userDisplayName}
                  onChange={(e) => setStudentName(e.target.value)}
                  placeholder="Enter full name"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="complete-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Email Address
                </label>
                <input
                  id="complete-email"
                  type="email"
                  required
                  value={studentEmail || userEmail}
                  onChange={(e) => setStudentEmail(e.target.value)}
                  placeholder="student@university.edu"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="complete-usn" className="block text-xs font-medium text-slate-700 mb-1.5">
                  USN (University Seat Number)
                </label>
                <input
                  id="complete-usn"
                  type="text"
                  required
                  value={usn}
                  onChange={(e) => setUsn(e.target.value.toUpperCase())}
                  placeholder="e.g. 025AI&DS19"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="complete-phone" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Phone Number
                </label>
                <input
                  id="complete-phone"
                  type="tel"
                  required
                  value={phoneNumber || userPhone}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="complete-dept" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Department
                </label>
                <input
                  id="complete-dept"
                  type="text"
                  required
                  list="complete-dept-options"
                  minLength={FIELD_LIMITS.department.min}
                  maxLength={FIELD_LIMITS.department.max}
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  placeholder="Enter your department"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <datalist id="complete-dept-options">
                  {DEPARTMENT_SUGGESTIONS.map((dept) => (
                    <option key={dept} value={dept} />
                  ))}
                </datalist>
              </div>
              <div>
                <label htmlFor="complete-card" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Library Card Number
                </label>
                <div className="flex gap-2">
                  <input
                    id="complete-card"
                    type="text"
                    required
                    value={libraryCardNumber}
                    onChange={(e) => setLibraryCardNumber(e.target.value.toUpperCase())}
                    placeholder="e.g. 025AI&DS19 or LIB-100245"
                    className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <ScanLine className="w-4 h-4" />
                    Scan
                  </button>
                </div>
              </div>
            </div>

            {libraryCardNumber.trim().length >= 3 && (
              <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-slate-700">Your digital card barcode</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Admins can scan this barcode during book issue and return.
                  </p>
                </div>
                <BarcodeDisplay value={libraryCardNumber.toUpperCase()} height={36} width={1.4} />
              </div>
            )}

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                {busy ? 'Creating Account...' : 'Activate Student Portal'}
              </button>
            </div>
          </form>
        </div>

        <CameraScannerModal
          open={scannerOpen}
          title="Scan Student Library Card"
          description="Point your device camera at the barcode or QR code on your library card."
          placeholder="e.g. LIB-100245"
          onScan={handleCardScanned}
          onClose={() => setScannerOpen(false)}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F8FC] flex flex-col">
      <header className="w-full bg-white/95 backdrop-blur-sm border-b border-slate-200/80 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <div className="w-8 h-8 rounded-lg bg-[#0F2557] text-white flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <span className="text-lg font-semibold tracking-tight text-slate-900">
              Smart Library
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => onPortalChange('student')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                initialPortal === 'student'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Student Portal
            </button>
            <button
              type="button"
              onClick={() => onPortalChange('admin')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                initialPortal === 'admin'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Admin Portal
            </button>
          </nav>

          <button
            type="button"
            onClick={() => setScannerOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ScanLine className="w-3.5 h-3.5" />
            Scan Card
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 lg:py-12 flex items-center">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch w-full">
          {/* Left editorial hero column */}
          <div className="lg:col-span-7 flex flex-col bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
            <div className="relative h-64 sm:h-80 lg:h-[340px] w-full bg-[#0F2557] overflow-hidden">
              <img
                src={HERO_IMAGE_PATH}
                alt="Modern university library reading hall with blue shelving and natural daylight"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0F2557]/90 via-[#0F2557]/35 to-transparent" />
              <div className="absolute bottom-6 left-6 right-6 sm:left-8 sm:right-8 text-white">
                <p className="text-xs font-medium text-blue-100 mb-1.5">
                  Campus Circulation &amp; Catalog Platform
                </p>
                <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight leading-tight text-balance">
                  Smart Library Management System
                </h1>
              </div>
            </div>

            <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between gap-8">
              <p className="text-[15px] text-slate-600 leading-relaxed max-w-prose">
                A calm, modern workspace for live book availability, camera barcode checkouts, verified QR fee receipts, and timely due-date reminders.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6 pt-6 border-t border-slate-200/80">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Student Portal</p>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Browse books, inspect charges, track due dates, and carry your digital card.
                  </p>
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">Admin Portal</p>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Scan book barcodes to add stock, run issue &amp; return desks, and verify payments.
                  </p>
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">Barcode &amp; QR Scanning</p>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Fast camera scanning with seamless USB reader and manual entry fallback.
                  </p>
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">Verified Payments</p>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Pending dues are marked completed only after administrator confirmation.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right auth card column */}
          <div className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 flex flex-col justify-center shadow-xs">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl mb-7">
              <button
                type="button"
                onClick={() => onPortalChange('student')}
                className={`flex-1 py-2.5 px-3 text-sm font-medium rounded-lg transition-all whitespace-nowrap ${
                  initialPortal === 'student'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Student Portal
              </button>
              <button
                type="button"
                onClick={() => onPortalChange('admin')}
                className={`flex-1 py-2.5 px-3 text-sm font-medium rounded-lg transition-all whitespace-nowrap ${
                  initialPortal === 'admin'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Admin Portal
              </button>
            </div>

            <div className="mb-6">
              <h2 className="text-2xl font-semibold text-slate-900">
                {initialPortal === 'student'
                  ? authTab === 'login'
                    ? 'Student sign in'
                    : 'Create student account'
                  : 'Administrator sign in'}
              </h2>
              <p className="text-sm text-slate-500 mt-1.5 leading-relaxed">
                {initialPortal === 'student'
                  ? 'Sign in with Google or verify your mobile number with a one-time code.'
                  : 'Access is reserved for authorized library administrators.'}
              </p>
            </div>

            <div className="space-y-4">
              <ToastBanner toast={toast} onDismiss={onDismissToast} />

              {scannedCardPrefill && initialPortal === 'student' && (
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">
                  <div className="flex items-center gap-2 min-w-0">
                    <CreditCard className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      Library card detected: <strong className="font-mono">{scannedCardPrefill}</strong>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onScannedCardPrefill('')}
                    className="font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
                  >
                    Clear
                  </button>
                </div>
              )}

              {/* Primary Google Sign-In (works immediately) */}
              <button
                type="button"
                disabled={busy}
                onClick={() => void onGoogleSignIn(initialPortal)}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  />
                </svg>
                {busy
                  ? 'Signing in...'
                  : initialPortal === 'student'
                  ? 'Continue with Google (Student)'
                  : 'Continue with Google (Admin)'}
              </button>

              {/* Student Phone Number OTP Sign-In */}
              {initialPortal === 'student' && (
                <div className="space-y-3">
                  <div className="relative py-1">
                    <div className="absolute inset-0 flex items-center" aria-hidden="true">
                      <div className="w-full border-t border-slate-200" />
                    </div>
                    <div className="relative flex justify-center text-xs">
                      <span className="px-2.5 bg-white text-slate-400">or sign in with mobile OTP</span>
                    </div>
                  </div>
                  <div id="recaptcha-container" />
                  {!phoneOtpSentTo ? (
                    <form
                      className="space-y-2.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void onSendPhoneOtp(loginPhone);
                      }}
                    >
                      <label htmlFor="student-phone-login" className="block text-xs font-medium text-slate-700">
                        Student Mobile Number
                      </label>
                      <div className="flex items-stretch gap-2">
                        <div className="relative flex-1 min-w-0">
                          <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            id="student-phone-login"
                            type="tel"
                            required
                            value={loginPhone}
                            onChange={(e) => setLoginPhone(e.target.value)}
                            placeholder="+91 98765 43210"
                            className="w-full pl-9 pr-3 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={busy || !loginPhone.trim()}
                          className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0"
                        >
                          {busy ? 'Sending...' : 'Send OTP'}
                        </button>
                      </div>
                      <p className="text-xs text-slate-500">
                        Enter your 10-digit number (defaults to +91) or include your country code.
                      </p>
                    </form>
                  ) : (
                    <form
                      className="space-y-2.5 p-4 bg-blue-50/60 border border-blue-200 rounded-xl"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void onVerifyPhoneOtp(otpInput);
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="student-otp-code" className="text-xs font-medium text-blue-950">
                          Enter 6-digit OTP sent to <span className="font-mono">{phoneOtpSentTo}</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setOtpInput('');
                            onResetPhoneOtp();
                          }}
                          className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
                        >
                          Change
                        </button>
                      </div>
                      <div className="flex items-stretch gap-2">
                        <input
                          id="student-otp-code"
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          required
                          autoFocus
                          value={otpInput}
                          onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="123456"
                          className="flex-1 min-w-0 px-3 py-2.5 text-base font-mono tracking-[0.25em] text-center bg-white border border-blue-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        />
                        <button
                          type="submit"
                          disabled={busy || otpInput.length !== 6}
                          className="px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0"
                        >
                          {busy ? 'Verifying...' : 'Verify & Login'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              <div className="relative py-1">
                <div className="absolute inset-0 flex items-center" aria-hidden="true">
                  <div className="w-full border-t border-slate-200" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <button
                    type="button"
                    onClick={() => setShowEmailForm((prev) => !prev)}
                    className="px-2.5 py-0.5 bg-white text-slate-600 hover:text-blue-700 font-medium transition-colors"
                  >
                    {showEmailForm ? 'Hide email & password form' : 'Use email & password instead'}
                  </button>
                </div>
              </div>

              {!showEmailForm && (
                <p className="text-xs text-center text-slate-500 leading-relaxed">
                  {initialPortal === 'admin'
                    ? 'Sign in with your authorized Google account to open the Admin Portal immediately.'
                    : 'Sign in with Google to access available books, your library card, borrowing history, and charges.'}
                </p>
              )}

              {showEmailForm && initialPortal === 'student' && (
                <div className="flex gap-4 border-b border-slate-200 text-sm">
                  <button
                    type="button"
                    onClick={() => setAuthTab('login')}
                    className={`pb-2 font-medium border-b-2 transition-colors whitespace-nowrap ${
                      authTab === 'login'
                        ? 'border-blue-700 text-blue-700'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthTab('register')}
                    className={`pb-2 font-medium border-b-2 transition-colors whitespace-nowrap ${
                      authTab === 'register'
                        ? 'border-blue-700 text-blue-700'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    New Student Registration
                  </button>
                </div>
              )}

              {showEmailForm && (initialPortal === 'admin' ? (
                <form
                  className="space-y-3.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void onEmailSignIn('admin', loginEmail, loginPassword, adminPhone);
                  }}
                >
                  <div>
                    <label htmlFor="admin-email" className="block text-xs font-medium text-slate-700 mb-1">
                      Admin Email
                    </label>
                    <input
                      id="admin-email"
                      type="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder="admin@university.edu"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="admin-password" className="block text-xs font-medium text-slate-700 mb-1">
                        Password
                      </label>
                      <input
                        id="admin-password"
                        type="password"
                        required
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Enter password"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="admin-phone" className="block text-xs font-medium text-slate-700 mb-1">
                        Phone Number
                      </label>
                      <input
                        id="admin-phone"
                        type="tel"
                        required
                        value={adminPhone}
                        onChange={(e) => setAdminPhone(e.target.value)}
                        placeholder="+91 98765 00000"
                        className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    Sign In to Admin Portal
                  </button>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Google Sign-In is ready immediately for authorized admins. Email &amp; password sign-in requires enabling the Email/Password provider in Firebase Console.
                  </p>
                </form>
              ) : authTab === 'login' ? (
                <form
                  className="space-y-3.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void onEmailSignIn('student', loginEmail, loginPassword);
                  }}
                >
                  <div>
                    <label htmlFor="student-login-email" className="block text-xs font-medium text-slate-700 mb-1">
                      Email Address
                    </label>
                    <input
                      id="student-login-email"
                      type="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder="student@university.edu"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="student-login-password" className="block text-xs font-medium text-slate-700 mb-1">
                      Password
                    </label>
                    <input
                      id="student-login-password"
                      type="password"
                      required
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter password"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="flex-1 py-2.5 px-4 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => setScannerOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <ScanLine className="w-4 h-4" />
                      Scan Card
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Google Sign-In works immediately. To use email/password login, enable Email/Password in Firebase Authentication.
                  </p>
                </form>
              ) : (
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void onStudentEmailRegister({
                      studentName,
                      email: studentEmail,
                      password: studentPassword,
                      phoneNumber,
                      usn,
                      department,
                      libraryCardNumber,
                    });
                  }}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="reg-name" className="block text-xs font-medium text-slate-700 mb-1">
                        Student Name
                      </label>
                      <input
                        id="reg-name"
                        type="text"
                        required
                        value={studentName}
                        onChange={(e) => setStudentName(e.target.value)}
                        placeholder="Full name"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-usn" className="block text-xs font-medium text-slate-700 mb-1">
                        USN
                      </label>
                      <input
                        id="reg-usn"
                        type="text"
                        required
                        value={usn}
                        onChange={(e) => setUsn(e.target.value.toUpperCase())}
                        placeholder="e.g. 025AI&DS19"
                        className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-email" className="block text-xs font-medium text-slate-700 mb-1">
                        Email Address
                      </label>
                      <input
                        id="reg-email"
                        type="email"
                        required
                        value={studentEmail}
                        onChange={(e) => setStudentEmail(e.target.value)}
                        placeholder="student@university.edu"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-password" className="block text-xs font-medium text-slate-700 mb-1">
                        Password
                      </label>
                      <input
                        id="reg-password"
                        type="password"
                        required
                        minLength={6}
                        value={studentPassword}
                        onChange={(e) => setStudentPassword(e.target.value)}
                        placeholder="Min 6 characters"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-phone" className="block text-xs font-medium text-slate-700 mb-1">
                        Phone Number
                      </label>
                      <input
                        id="reg-phone"
                        type="tel"
                        required
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="+91 98765 43210"
                        className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-dept" className="block text-xs font-medium text-slate-700 mb-1">
                        Department
                      </label>
                      <input
                        id="reg-dept"
                        type="text"
                        required
                        list="reg-dept-options"
                        minLength={FIELD_LIMITS.department.min}
                        maxLength={FIELD_LIMITS.department.max}
                        value={department}
                        onChange={(e) => setDepartment(e.target.value)}
                        placeholder="Enter your department"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                      <datalist id="reg-dept-options">
                        {DEPARTMENT_SUGGESTIONS.map((dept) => (
                          <option key={dept} value={dept} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reg-card" className="block text-xs font-medium text-slate-700 mb-1">
                      Library Card Number
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="reg-card"
                        type="text"
                        required
                        value={libraryCardNumber}
                        onChange={(e) => setLibraryCardNumber(e.target.value.toUpperCase())}
                        placeholder="e.g. 025AI&DS19 or LIB-100245"
                        className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => setScannerOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <ScanLine className="w-4 h-4" />
                        Scan
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    Register Student Account
                  </button>
                </form>
              ))}
            </div>
          </div>
        </div>
      </main>

      <CameraScannerModal
        open={scannerOpen}
        title="Scan Student Library Card"
        description="Scan the QR code or barcode printed on your library card to pre-fill your card number."
        placeholder="e.g. LIB-100245"
        onScan={handleCardScanned}
        onClose={() => setScannerOpen(false)}
      />
    </div>
  );
}
