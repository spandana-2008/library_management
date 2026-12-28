import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BookOpen,
  Check,
  CreditCard,
  History,
  LayoutDashboard,
  LogOut,
  Printer,
  QrCode,
  Search,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db, formatReadableError, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  buildUpiPaymentUri,
  computeEffectiveIssueStatus,
  computeLiveOverdueFine,
  formatCurrency,
  formatDate,
  formatDateTime,
  getDaysUntil,
} from '../lib/format';
import { getLocalDateKey } from '../lib/autoReminders';
import { DEPARTMENT_SUGGESTIONS, FIELD_LIMITS, validateStudentInput } from '../lib/validation';
import type {
  BookIssueRecord,
  BookRecord,
  LibrarySettingsRecord,
  NotificationRecord,
  PaymentRecord,
  StudentRecord,
} from '../types';
import { BarcodeDisplay } from './BarcodeDisplay';
import { QrCodeDisplay } from './QrCodeDisplay';
import { StatusLabel } from './StatusLabel';
import { ToastBanner, type ToastMessage } from './ToastBanner';

type StudentTab = 'dashboard' | 'books' | 'charges' | 'history' | 'profile';

interface StudentPortalProps {
  student: StudentRecord;
  books: BookRecord[];
  issues: BookIssueRecord[];
  payments: PaymentRecord[];
  notifications: NotificationRecord[];
  settings: LibrarySettingsRecord;
  isAdminViewing?: boolean;
  onSwitchToAdmin?: () => void;
  onStudentUpdated: (updated: StudentRecord) => void;
  onDataRefresh: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function StudentPortal({
  student,
  books,
  issues,
  payments,
  notifications,
  settings,
  isAdminViewing = false,
  onSwitchToAdmin,
  onStudentUpdated,
  onDataRefresh,
  onSignOut,
}: StudentPortalProps) {
  const [activeTab, setActiveTab] = useState<StudentTab>('dashboard');
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Catalog filters
  const [bookSearch, setBookSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [selectedBook, setSelectedBook] = useState<BookRecord | null>(null);

  // History filter
  const [historyFilter, setHistoryFilter] = useState<'all' | 'issued' | 'overdue' | 'returned'>('all');

  // Payment QR modal
  const [payingItem, setPayingItem] = useState<PaymentRecord | null>(null);
  const [paymentRefInput, setPaymentRefInput] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);

  // Profile form state
  const [profileName, setProfileName] = useState(student.studentName);
  const [profileEmail, setProfileEmail] = useState(student.email);
  const [profilePhone, setProfilePhone] = useState(student.phoneNumber);
  const [profileUsn, setProfileUsn] = useState(student.usn);
  const [profileDept, setProfileDept] = useState(student.department);
  const [profileCard, setProfileCard] = useState(student.libraryCardNumber);
  const [savingProfile, setSavingProfile] = useState(false);

  const showToast = (tone: ToastMessage['tone'], text: string) => {
    setToast({ id: String(Date.now()), tone, text });
  };

  // Enriched stats
  const enrichedIssues = useMemo(
    () =>
      issues.map((issue) => {
        const effectiveStatus = computeEffectiveIssueStatus(issue);
        const live = computeLiveOverdueFine(issue, settings.defaultDailyFine);
        return { ...issue, effectiveStatus, overdueDays: live.overdueDays, liveFine: live.fineAmount };
      }),
    [issues, settings.defaultDailyFine]
  );

  const totalBorrowed = enrichedIssues.length;
  const currentlyBorrowed = enrichedIssues.filter((i) => i.effectiveStatus === 'issued' || i.effectiveStatus === 'overdue').length;
  const returnedCount = enrichedIssues.filter((i) => i.effectiveStatus === 'returned').length;
  const pendingOverdueCount = enrichedIssues.filter((i) => i.effectiveStatus === 'overdue').length;
  const availableBooksCount = books.reduce((sum, b) => sum + b.availableQuantity, 0);

  const pendingPayments = payments.filter((p) => p.status !== 'completed');
  const outstandingAmount = pendingPayments.reduce((sum, p) => sum + p.amount, 0);
  const unreadNotifications = notifications.filter((n) => !n.isRead);

  // Live due-soon books (due today, tomorrow, or in 2 days)
  const dueSoonBooks = useMemo(
    () =>
      enrichedIssues
        .filter((i) => i.effectiveStatus === 'issued')
        .map((i) => ({ issue: i, daysLeft: getDaysUntil(i.dueDate) }))
        .filter((item) => item.daysLeft >= 0 && item.daysLeft <= 2)
        .sort((a, b) => a.daysLeft - b.daysLeft),
    [enrichedIssues]
  );

  // Browser desktop notification support & automatic alerts
  const [browserAlertPermission, setBrowserAlertPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return window.Notification.permission;
  });

  const handleEnableBrowserAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const result = await window.Notification.requestPermission();
      setBrowserAlertPermission(result);
      if (result === 'granted') {
        showToast('success', 'Browser alerts enabled. You will be notified automatically about due dates and new messages.');
      } else if (result === 'denied') {
        showToast('info', 'Browser alerts were blocked. You can still view all automatic reminders inside Charges & Alerts.');
      }
    } catch {
      showToast('error', 'Could not request browser notification permission.');
    }
  };

  useEffect(() => {
    if (browserAlertPermission !== 'granted') return;
    if (typeof window === 'undefined' || !('Notification' in window)) return;

    const storageKey = `smartlib_notified_${student.id}`;
    let seen: string[] = [];
    try {
      seen = JSON.parse(localStorage.getItem(storageKey) || '[]') as string[];
      if (!Array.isArray(seen)) seen = [];
    } catch {
      seen = [];
    }
    const seenSet = new Set(seen);
    let updated = false;
    const todayKey = getLocalDateKey();

    // 1. Trigger for unread Firestore notifications
    for (const notif of unreadNotifications.slice(0, 3)) {
      const key = `notif:${notif.id}`;
      if (seenSet.has(key)) continue;
      seenSet.add(key);
      updated = true;
      try {
        new window.Notification(notif.subject, {
          body: notif.message.slice(0, 140),
        });
      } catch {
        // Ignore platform restrictions
      }
    }

    // 2. Trigger live due-soon / overdue check even if admin hasn't opened dashboard yet
    for (const item of dueSoonBooks.slice(0, 2)) {
      const key = `due:${item.issue.id}:${item.daysLeft}:${todayKey}`;
      if (seenSet.has(key)) continue;
      seenSet.add(key);
      updated = true;
      const when =
        item.daysLeft === 0 ? 'today' : item.daysLeft === 1 ? 'tomorrow' : 'in 2 days';
      try {
        new window.Notification(`Library Book Due ${when}`, {
          body: `"${item.issue.bookTitle}" is due on ${formatDate(item.issue.dueDate)}.`,
        });
      } catch {
        // Ignore
      }
    }

    if (updated) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(Array.from(seenSet).slice(-100)));
      } catch {
        // Ignore storage quota errors
      }
    }
  }, [browserAlertPermission, dueSoonBooks, student.id, unreadNotifications]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    books.forEach((b) => set.add(b.category));
    return Array.from(set);
  }, [books]);

  const filteredBooks = useMemo(() => {
    const q = bookSearch.trim().toLowerCase();
    return books.filter((b) => {
      if (selectedCategory !== 'All' && b.category !== selectedCategory) return false;
      if (onlyAvailable && b.availableQuantity <= 0) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.bookCode.toLowerCase().includes(q) ||
        b.barcode.toLowerCase().includes(q) ||
        b.category.toLowerCase().includes(q)
      );
    });
  }, [books, bookSearch, selectedCategory, onlyAvailable]);

  const filteredHistory = useMemo(() => {
    if (historyFilter === 'all') return enrichedIssues;
    return enrichedIssues.filter((i) => i.effectiveStatus === historyFilter);
  }, [enrichedIssues, historyFilter]);

  const handleMarkNotificationRead = async (notif: NotificationRecord) => {
    try {
      await updateDoc(doc(db, 'notifications', notif.id), {
        isRead: true,
        updatedAt: serverTimestamp(),
      });
      await onDataRefresh();
    } catch (error) {
      showToast('error', formatReadableError(error, 'Could not mark reminder as read.'));
    }
  };

  const handleSubmitPaymentReference = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingItem) return;
    const ref = paymentRefInput.trim();
    if (ref.length < 6 || ref.length > 120) {
      showToast('error', 'Please enter a valid transaction / UTR reference (6-120 characters).');
      return;
    }
    setSubmittingPayment(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        showToast('error', 'Please sign in again to submit your payment reference.');
        return;
      }

      const verifyRes = await fetch('/api/payments/verify-reference', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          paymentId: payingItem.id,
          amount: payingItem.amount,
          reference: ref,
        }),
      });
      const verifyBody = (await verifyRes.json()) as { verified?: boolean; message?: string; error?: string };
      if (!verifyRes.ok) {
        showToast('error', verifyBody.error || verifyBody.message || 'Could not validate payment reference.');
        return;
      }

      // Never allow student client to mark payment completed — always submit for admin verification
      await updateDoc(doc(db, 'payments', payingItem.id), {
        status: 'verification_submitted',
        paymentReference: ref,
        updatedAt: serverTimestamp(),
      });

      showToast(
        'success',
        'Payment reference submitted. Status stays Pending Verification until an administrator confirms receipt.'
      );
      setPayingItem(null);
      setPaymentRefInput('');
      await onDataRefresh();
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.UPDATE, `payments/${payingItem.id}`);
      } catch (wrapped) {
        showToast('error', formatReadableError(wrapped, 'Could not submit payment reference.'));
      }
    } finally {
      setSubmittingPayment(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationErr = validateStudentInput({
      studentName: profileName,
      email: profileEmail,
      phoneNumber: profilePhone,
      usn: profileUsn,
      department: profileDept,
      libraryCardNumber: profileCard,
    });
    if (validationErr) {
      showToast('error', validationErr);
      return;
    }

    setSavingProfile(true);
    try {
      const updatedFields = {
        studentName: profileName.trim(),
        email: profileEmail.trim(),
        phoneNumber: profilePhone.trim(),
        usn: profileUsn.trim().toUpperCase(),
        department: profileDept.trim(),
        libraryCardNumber: profileCard.trim().toUpperCase(),
        updatedAt: serverTimestamp(),
      };
      await updateDoc(doc(db, 'students', student.id), updatedFields);
      onStudentUpdated({
        ...student,
        studentName: updatedFields.studentName,
        email: updatedFields.email,
        phoneNumber: updatedFields.phoneNumber,
        usn: updatedFields.usn,
        department: updatedFields.department,
        libraryCardNumber: updatedFields.libraryCardNumber,
      });
      showToast('success', 'Student profile updated successfully.');
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.UPDATE, `students/${student.id}`);
      } catch (wrapped) {
        showToast('error', formatReadableError(wrapped, 'Could not update profile.'));
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const navItems: Array<{ key: StudentTab; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { key: 'books', label: 'Books', icon: BookOpen },
    { key: 'charges', label: 'Charges', icon: QrCode },
    { key: 'history', label: 'History', icon: History },
    { key: 'profile', label: 'Profile', icon: User },
  ];

  const paymentStatusTone = (status: PaymentRecord['status']) => {
    switch (status) {
      case 'completed':
        return { tone: 'green' as const, label: 'Completed' };
      case 'verification_submitted':
        return { tone: 'blue' as const, label: 'Awaiting Verification' };
      case 'rejected':
        return { tone: 'red' as const, label: 'Rejected' };
      default:
        return { tone: 'amber' as const, label: 'Pending' };
    }
  };

  const issueStatusTone = (status: 'issued' | 'returned' | 'overdue') => {
    switch (status) {
      case 'returned':
        return { tone: 'green' as const, label: 'Returned' };
      case 'overdue':
        return { tone: 'red' as const, label: 'Overdue' };
      default:
        return { tone: 'blue' as const, label: 'Issued' };
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8FC] flex flex-col">
      {/* Top Bar Contract: single row, clean typography */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200/80 no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <div className="w-8 h-8 rounded-lg bg-[#0F2557] text-white flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <span className="text-base sm:text-lg font-semibold tracking-tight text-slate-900">
              Smart Library
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {navItems.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`py-5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.key
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
                {item.key === 'charges' && (pendingPayments.length > 0 || unreadNotifications.length > 0) && (
                  <span className="ml-1.5 font-mono text-xs text-amber-700">
                    ({pendingPayments.length + unreadNotifications.length})
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {isAdminViewing && onSwitchToAdmin && (
              <button
                type="button"
                onClick={onSwitchToAdmin}
                className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Admin Portal
              </button>
            )}
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>

        {/* Compact mobile navigation row */}
        <div className="md:hidden border-t border-slate-200 px-2 overflow-x-auto flex items-center gap-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 whitespace-nowrap shrink-0 ${
                  activeTab === item.key
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

        {/* Outstanding Charges / Overdue Alert Banner */}
        {(outstandingAmount > 0 || pendingOverdueCount > 0) && activeTab !== 'charges' && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 bg-amber-50 border border-amber-200 rounded-xl no-print">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-amber-950">
                  {outstandingAmount > 0
                    ? `Outstanding library charges: ${formatCurrency(outstandingAmount, settings.currencyCode)}`
                    : `${pendingOverdueCount} overdue book${pendingOverdueCount > 1 ? 's' : ''} require return`}
                </p>
                <p className="text-xs text-amber-800 mt-0.5">
                  {pendingOverdueCount > 0
                    ? `Please return overdue book${pendingOverdueCount > 1 ? 's' : ''} promptly to avoid additional daily fines.`
                    : 'Scan the payment QR code and submit your transaction reference for admin verification.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('charges')}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              View Charges
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Live Automatic Due-Soon & Unread Alert Banner */}
        {(dueSoonBooks.length > 0 || unreadNotifications.length > 0) && activeTab !== 'charges' && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-3.5 bg-blue-50/90 border border-blue-200/80 rounded-xl no-print">
            <div className="flex items-start gap-3">
              <Bell className="w-5 h-5 text-[#0F2557] mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {dueSoonBooks.length > 0
                    ? `${dueSoonBooks.length} borrowed book${dueSoonBooks.length === 1 ? '' : 's'} due soon`
                    : `${unreadNotifications.length} new library notification${unreadNotifications.length === 1 ? '' : 's'}`}
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  {dueSoonBooks.length > 0
                    ? `"${dueSoonBooks[0].issue.bookTitle}" is due ${
                        dueSoonBooks[0].daysLeft === 0
                          ? 'today'
                          : dueSoonBooks[0].daysLeft === 1
                          ? 'tomorrow'
                          : 'in 2 days'
                      } (${formatDate(dueSoonBooks[0].issue.dueDate)}).`
                    : unreadNotifications[0]?.subject}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {browserAlertPermission === 'default' && (
                <button
                  type="button"
                  onClick={() => void handleEnableBrowserAlerts()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F2557] bg-white border border-blue-200 hover:bg-blue-100/60 rounded-lg transition-colors whitespace-nowrap"
                >
                  Enable Alerts
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('charges')}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F2557] hover:bg-[#193575] rounded-lg transition-colors whitespace-nowrap"
              >
                View Alerts
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* TAB: DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-slate-500">
                  {student.department} · Card <span className="font-mono text-slate-700">{student.libraryCardNumber}</span>
                </p>
                <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 mt-1">
                  Welcome back, {student.studentName}
                </h1>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('books')}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-xl transition-colors whitespace-nowrap shrink-0"
              >
                <Search className="w-4 h-4" />
                Browse Books
              </button>
            </section>

            {/* Balanced 3x2 KPI Grid */}
            <section className="grid grid-cols-2 md:grid-cols-3 gap-4">
              {[
                { label: 'Total Borrowed', value: totalBorrowed, note: 'All-time loans', tone: 'text-slate-900' },
                { label: 'Currently Borrowed', value: currentlyBorrowed, note: 'Active books with you', tone: 'text-blue-700' },
                { label: 'Returned Books', value: returnedCount, note: 'Completed returns', tone: 'text-emerald-700' },
                {
                  label: 'Overdue Books',
                  value: pendingOverdueCount,
                  note: pendingOverdueCount > 0 ? 'Past due date' : 'All loans on time',
                  tone: pendingOverdueCount > 0 ? 'text-red-700' : 'text-slate-900',
                },
                {
                  label: 'Outstanding Fines',
                  value: formatCurrency(outstandingAmount, settings.currencyCode),
                  note: `${pendingPayments.length} pending charge${pendingPayments.length === 1 ? '' : 's'}`,
                  tone: outstandingAmount > 0 ? 'text-amber-700' : 'text-slate-900',
                },
                {
                  label: 'Available Books',
                  value: availableBooksCount,
                  note: `${books.length} title${books.length === 1 ? '' : 's'} in catalog`,
                  tone: 'text-slate-900',
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between"
                >
                  <span className="text-xs font-medium text-slate-500">{stat.label}</span>
                  <span className={`text-3xl font-semibold font-mono tabular-nums mt-2.5 truncate ${stat.tone}`}>
                    {stat.value}
                  </span>
                  <span className="text-xs text-slate-500 mt-1.5">{stat.note}</span>
                </div>
              ))}
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Active Loans */}
              <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                  <h2 className="text-base font-semibold text-slate-900">Active &amp; Recent Loans</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('history')}
                    className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                  >
                    Full history
                  </button>
                </div>

                {enrichedIssues.length === 0 ? (
                  <div className="px-6 py-12 text-center">
                    <BookOpen className="w-8 h-8 text-slate-300 mx-auto mb-3" />
                    <p className="text-sm font-medium text-slate-900">No books borrowed yet</p>
                    <p className="text-xs text-slate-500 mt-1 mb-4">
                      Visit the circulation desk with your library card barcode to issue books.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('books')}
                      className="px-4 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
                    >
                      Explore Catalog
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                          <th className="py-2.5 px-5">Book</th>
                          <th className="py-2.5 px-4">Due Date</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-5 text-right">Charges / Fine</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-sm">
                        {enrichedIssues.slice(0, 6).map((issue) => {
                          const daysLeft = getDaysUntil(issue.dueDate);
                          const badge = issueStatusTone(issue.effectiveStatus);
                          return (
                            <tr key={issue.id} className="hover:bg-slate-50/70">
                              <td className="py-3 px-5">
                                <p className="font-medium text-slate-900">{issue.bookTitle}</p>
                                <p className="text-xs font-mono text-slate-500 mt-0.5">{issue.bookCode}</p>
                              </td>
                              <td className="py-3 px-4 tabular-nums">
                                <p className="text-slate-900">{formatDate(issue.dueDate)}</p>
                                {issue.effectiveStatus !== 'returned' && (
                                  <p
                                    className={`text-xs mt-0.5 ${
                                      daysLeft < 0
                                        ? 'text-red-700 font-medium'
                                        : daysLeft <= 2
                                        ? 'text-amber-700 font-medium'
                                        : 'text-slate-500'
                                    }`}
                                  >
                                    {daysLeft < 0
                                      ? `${Math.abs(daysLeft)} day${Math.abs(daysLeft) > 1 ? 's' : ''} overdue`
                                      : daysLeft === 0
                                      ? 'Due today'
                                      : `Due in ${daysLeft} day${daysLeft > 1 ? 's' : ''}`}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-4">
                                <StatusLabel tone={badge.tone} label={badge.label} />
                              </td>
                              <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-900">
                                {formatCurrency(issue.borrowingCharge + issue.liveFine, settings.currencyCode)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Right Column: Digital Library Card + Reminders */}
              <div className="lg:col-span-4 space-y-6">
                <section className="bg-[#0F2557] text-white rounded-2xl p-5 space-y-4 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-blue-200">{settings.libraryName}</span>
                    <button
                      type="button"
                      onClick={() => setActiveTab('profile')}
                      className="text-xs font-medium text-white/90 hover:text-white underline-offset-2 hover:underline whitespace-nowrap"
                    >
                      Full card
                    </button>
                  </div>
                  <div className="space-y-1">
                    <p className="text-lg font-semibold tracking-tight truncate">{student.studentName}</p>
                    <p className="text-xs font-mono text-blue-100">USN · {student.usn}</p>
                    <p className="text-xs text-blue-200 truncate">{student.department}</p>
                  </div>
                  <div className="bg-white rounded-xl p-3 flex justify-center">
                    <BarcodeDisplay value={student.libraryCardNumber} height={42} width={1.45} />
                  </div>
                </section>

                <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Recent Reminders ({unreadNotifications.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('charges')}
                      className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                    >
                      All alerts
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <div className="px-5 py-8 text-center text-xs text-slate-500">
                      No due-date reminders right now.
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-200">
                      {notifications.slice(0, 4).map((notif) => (
                        <li key={notif.id} className={`px-5 py-3.5 text-xs ${notif.isRead ? 'bg-white' : 'bg-blue-50/40'}`}>
                          <div className="flex items-start justify-between gap-2">
                            <p className="font-medium text-slate-900">{notif.subject}</p>
                            {!notif.isRead && (
                              <button
                                type="button"
                                onClick={() => void handleMarkNotificationRead(notif)}
                                className="text-blue-700 hover:underline whitespace-nowrap shrink-0"
                              >
                                Mark read
                              </button>
                            )}
                          </div>
                          <p className="text-slate-600 mt-1 leading-relaxed">{notif.message}</p>
                          <p className="text-slate-400 mt-1.5 font-mono tabular-nums">{formatDateTime(notif.createdAt)}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          </div>
        )}

        {/* TAB: AVAILABLE BOOKS */}
        {activeTab === 'books' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Available Books</h1>
                <p className="text-sm text-slate-500 mt-1">
                  Search by title, author, book ID, or barcode and check real-time availability and borrowing charges.
                </p>
              </div>
              <p className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                {filteredBooks.length} of {books.length} titles
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={bookSearch}
                  onChange={(e) => setBookSearch(e.target.value)}
                  placeholder="Search title, author, book ID, or barcode..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by category"
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-2 px-3 py-2 text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={onlyAvailable}
                    onChange={(e) => setOnlyAvailable(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  In stock only
                </label>
              </div>
            </div>

            {filteredBooks.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl px-6 py-14 text-center">
                <BookOpen className="w-8 h-8 text-slate-300 mx-auto mb-3" />
                <p className="text-sm font-medium text-slate-900">No matching books found</p>
                <p className="text-xs text-slate-500 mt-1">
                  Try clearing your search term or selecting another category.
                </p>
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                        <th className="py-3 px-5">Book Title &amp; Author</th>
                        <th className="py-3 px-4">Book ID</th>
                        <th className="py-3 px-4">Category</th>
                        <th className="py-3 px-4">Availability</th>
                        <th className="py-3 px-4 text-right">Borrow Fee</th>
                        <th className="py-3 px-4 text-right">Fine / Day</th>
                        <th className="py-3 px-5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredBooks.map((book) => (
                        <tr key={book.id} className="hover:bg-slate-50/70">
                          <td className="py-3.5 px-5">
                            <p className="font-medium text-slate-900">{book.title}</p>
                            <p className="text-xs text-slate-500 mt-0.5">{book.author}</p>
                          </td>
                          <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                            {book.bookCode}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                            {book.category}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <StatusLabel
                              tone={book.availableQuantity > 0 ? 'green' : 'red'}
                              label={
                                book.availableQuantity > 0
                                  ? `${book.availableQuantity} of ${book.totalQuantity} available`
                                  : 'Out of stock'
                              }
                            />
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {book.borrowingCharge > 0
                              ? formatCurrency(book.borrowingCharge, settings.currencyCode)
                              : 'Free'}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatCurrency(book.dailyFineRate, settings.currencyCode)}
                          </td>
                          <td className="py-3.5 px-5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setSelectedBook(book)}
                              className="text-xs font-medium text-blue-700 hover:underline"
                            >
                              View Details
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: CHARGES & NOTIFICATIONS */}
        {activeTab === 'charges' && (
          <div className="space-y-6">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Charges &amp; Notifications</h1>
              <p className="text-sm text-slate-500 mt-1">
                Review borrowing fees and overdue fines. Payments are marked completed only after administrator verification.
              </p>
            </div>

            {outstandingAmount > 0 && (
              <div className="flex items-start gap-3 px-5 py-4 bg-red-50 border border-red-200 rounded-xl">
                <ShieldAlert className="w-5 h-5 text-red-700 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-red-900">
                    Total Pending Charges: <span className="font-mono tabular-nums">{formatCurrency(outstandingAmount, settings.currencyCode)}</span>
                  </p>
                  <p className="text-xs text-red-800 mt-0.5">
                    Select &ldquo;Pay with QR&rdquo; on any pending charge, complete your transfer, and enter the transaction / UTR reference.
                  </p>
                </div>
              </div>
            )}

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="text-base font-semibold text-slate-900">Book Charges &amp; Payments</h2>
              </div>
              {payments.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <CreditCard className="w-8 h-8 text-slate-300 mx-auto mb-3" />
                  <p className="text-sm font-medium text-slate-900">No charges recorded</p>
                  <p className="text-xs text-slate-500 mt-1">
                    You have no borrowing fees or overdue fines on your account.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                        <th className="py-3 px-5">Book</th>
                        <th className="py-3 px-4">Type</th>
                        <th className="py-3 px-4 text-right">Amount</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Reference</th>
                        <th className="py-3 px-5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {payments.map((p) => {
                        const statusMeta = paymentStatusTone(p.status);
                        const chargeLabel =
                          p.chargeType === 'borrowing_fee'
                            ? 'Borrowing Fee'
                            : p.chargeType === 'overdue_fine'
                            ? 'Overdue Fine'
                            : 'Damage Fee';
                        return (
                          <tr key={p.id} className="hover:bg-slate-50/70">
                            <td className="py-3.5 px-5 font-medium text-slate-900">{p.bookTitle}</td>
                            <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">{chargeLabel}</td>
                            <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                              {formatCurrency(p.amount, settings.currencyCode)}
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <StatusLabel tone={statusMeta.tone} label={statusMeta.label} />
                            </td>
                            <td className="py-3.5 px-4 font-mono text-xs text-slate-600">
                              {p.paymentReference || '—'}
                              {p.verificationNotes && (
                                <p className="font-sans text-xs text-slate-500 mt-0.5">{p.verificationNotes}</p>
                              )}
                            </td>
                            <td className="py-3.5 px-5 text-right whitespace-nowrap">
                              {p.status === 'pending' || p.status === 'rejected' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPayingItem(p);
                                    setPaymentRefInput(p.paymentReference || '');
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
                                >
                                  <QrCode className="w-3.5 h-3.5" />
                                  Pay with QR
                                </button>
                              ) : p.status === 'verification_submitted' ? (
                                <span className="text-xs text-blue-700">In review</span>
                              ) : (
                                <span className="text-xs text-emerald-700">Verified</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-slate-900">Due-Date Reminders &amp; Alerts</h2>
                <div className="flex items-center gap-3">
                  {browserAlertPermission === 'default' && (
                    <button
                      type="button"
                      onClick={() => void handleEnableBrowserAlerts()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F2557] bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      Enable Desktop Alerts
                    </button>
                  )}
                  <span className="text-xs font-mono text-slate-500">{unreadNotifications.length} unread</span>
                </div>
              </div>
              {notifications.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <Bell className="w-8 h-8 text-slate-300 mx-auto mb-3" />
                  <p className="text-sm font-medium text-slate-900">No notifications yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Automatic 2-day and 1-day due-date reminders will appear here.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-slate-200">
                  {notifications.map((n) => (
                    <li
                      key={n.id}
                      className={`px-5 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                        n.isRead ? 'bg-white' : 'bg-blue-50/35'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">{n.subject}</span>
                          <span className="text-xs text-slate-500">
                            · {n.channel === 'email' ? 'Email' : n.channel === 'sms' ? 'SMS' : n.channel === 'whatsapp' ? 'WhatsApp' : 'In-app'} · {formatDateTime(n.createdAt)}
                          </span>
                        </div>
                        <p className="text-sm text-slate-600 leading-relaxed">{n.message}</p>
                      </div>
                      {!n.isRead ? (
                        <button
                          type="button"
                          onClick={() => void handleMarkNotificationRead(n)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Mark Read
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">Read</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {/* TAB: BOOK HISTORY */}
        {activeTab === 'history' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Borrowing History</h1>
                <p className="text-sm text-slate-500 mt-1">
                  Complete log of issued, returned, and overdue books with fine records.
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                {(['all', 'issued', 'overdue', 'returned'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setHistoryFilter(status)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                      historyFilter === status
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              {filteredHistory.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <History className="w-8 h-8 text-slate-300 mx-auto mb-3" />
                  <p className="text-sm font-medium text-slate-900">No records for this filter</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Switch filters or check back after borrowing a book.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                        <th className="py-3 px-5">Book Name</th>
                        <th className="py-3 px-4">Book ID</th>
                        <th className="py-3 px-4">Issue Date</th>
                        <th className="py-3 px-4">Due Date</th>
                        <th className="py-3 px-4">Return Date</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-5 text-right">Fine Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredHistory.map((item) => {
                        const meta = issueStatusTone(item.effectiveStatus);
                        return (
                          <tr key={item.id} className="hover:bg-slate-50/70">
                            <td className="py-3.5 px-5 font-medium text-slate-900">{item.bookTitle}</td>
                            <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                              {item.bookCode}
                            </td>
                            <td className="py-3.5 px-4 tabular-nums text-slate-600 whitespace-nowrap">
                              {formatDate(item.issueDate)}
                            </td>
                            <td className="py-3.5 px-4 tabular-nums text-slate-900 whitespace-nowrap">
                              {formatDate(item.dueDate)}
                            </td>
                            <td className="py-3.5 px-4 tabular-nums text-slate-600 whitespace-nowrap">
                              {formatDate(item.returnDate)}
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <StatusLabel tone={meta.tone} label={meta.label} />
                            </td>
                            <td className="py-3.5 px-5 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                              {formatCurrency(item.liveFine, settings.currencyCode)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: PROFILE */}
        {activeTab === 'profile' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 no-print">
              <h1 className="text-xl font-semibold text-slate-900">Student Profile</h1>
              <p className="text-sm text-slate-500 mt-1 mb-6">
                Keep your USN, contact details, department, and library card number accurate for reminders and checkouts.
              </p>

              <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="prof-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Student Name
                    </label>
                    <input
                      id="prof-name"
                      type="text"
                      required
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="prof-usn" className="block text-xs font-medium text-slate-700 mb-1.5">
                      USN
                    </label>
                    <input
                      id="prof-usn"
                      type="text"
                      required
                      value={profileUsn}
                      onChange={(e) => setProfileUsn(e.target.value.toUpperCase())}
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="prof-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Email Address
                    </label>
                    <input
                      id="prof-email"
                      type="email"
                      required
                      value={profileEmail}
                      onChange={(e) => setProfileEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="prof-phone" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Phone Number
                    </label>
                    <input
                      id="prof-phone"
                      type="tel"
                      required
                      value={profilePhone}
                      onChange={(e) => setProfilePhone(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="prof-dept" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Department
                    </label>
                    <input
                      id="prof-dept"
                      type="text"
                      required
                      list="prof-dept-options"
                      minLength={FIELD_LIMITS.department.min}
                      maxLength={FIELD_LIMITS.department.max}
                      value={profileDept}
                      onChange={(e) => setProfileDept(e.target.value)}
                      placeholder="Enter your department"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <datalist id="prof-dept-options">
                      {DEPARTMENT_SUGGESTIONS.map((d) => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label htmlFor="prof-card" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Library Card Number
                    </label>
                    <input
                      id="prof-card"
                      type="text"
                      required
                      value={profileCard}
                      onChange={(e) => setProfileCard(e.target.value.toUpperCase())}
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {savingProfile ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            </section>

            <section className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl p-6 space-y-5 shadow-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Digital Library Card</h2>
                  <p className="text-xs text-slate-500 mt-0.5">{settings.libraryName}</p>
                </div>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors no-print whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
              </div>

              <div className="rounded-2xl p-5 bg-[#0F2557] text-white space-y-5 shadow-xs">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-medium text-blue-200">Student Member</p>
                    <p className="text-lg font-semibold truncate">{profileName || student.studentName}</p>
                    <p className="text-xs font-mono text-blue-100">USN: {profileUsn || student.usn}</p>
                    <p className="text-xs text-blue-200 truncate">{profileDept || student.department}</p>
                    <p className="text-xs font-mono text-blue-200">{profilePhone || student.phoneNumber}</p>
                  </div>
                  <div className="bg-white p-1.5 rounded-xl shrink-0">
                    <QrCodeDisplay
                      value={`CARD:${profileCard || student.libraryCardNumber}`}
                      size={76}
                      alt={`QR code for card ${profileCard || student.libraryCardNumber}`}
                    />
                  </div>
                </div>
                <div className="bg-white rounded-xl p-3 flex justify-center">
                  <BarcodeDisplay value={profileCard || student.libraryCardNumber} height={44} width={1.45} />
                </div>
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Book Details Modal */}
      {selectedBook && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500">
                  {selectedBook.category} · <span className="font-mono">{selectedBook.bookCode}</span>
                </p>
                <h3 className="text-lg font-semibold text-slate-900 mt-0.5">{selectedBook.title}</h3>
                <p className="text-sm text-slate-600">{selectedBook.author}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBook(null)}
                aria-label="Close details"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              {selectedBook.description && (
                <p className="text-sm text-slate-600 leading-relaxed">{selectedBook.description}</p>
              )}
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm pt-2 border-t border-slate-200">
                <div>
                  <dt className="text-xs text-slate-500">Availability</dt>
                  <dd className="font-medium text-slate-900 mt-0.5">
                    {selectedBook.availableQuantity} of {selectedBook.totalQuantity} copies
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Shelf Location</dt>
                  <dd className="font-medium text-slate-900 mt-0.5">{selectedBook.shelfLocation || 'Main Stack'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Borrowing Charge</dt>
                  <dd className="font-mono tabular-nums text-slate-900 mt-0.5">
                    {selectedBook.borrowingCharge > 0
                      ? formatCurrency(selectedBook.borrowingCharge, settings.currencyCode)
                      : 'Free'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Overdue Fine</dt>
                  <dd className="font-mono tabular-nums text-slate-900 mt-0.5">
                    {formatCurrency(selectedBook.dailyFineRate, settings.currencyCode)} / day
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Loan Period</dt>
                  <dd className="font-mono tabular-nums text-slate-900 mt-0.5">
                    {selectedBook.loanDurationDays} days
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">ISBN</dt>
                  <dd className="font-mono text-slate-900 mt-0.5">{selectedBook.isbn || '—'}</dd>
                </div>
              </dl>
              <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
                <BarcodeDisplay value={selectedBook.barcode} height={36} width={1.4} />
                <button
                  type="button"
                  onClick={() => setSelectedBook(null)}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* QR Payment Modal */}
      {payingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Scan QR to Pay Dues</h3>
                <p className="text-xs text-slate-500 mt-0.5">{payingItem.bookTitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setPayingItem(null)}
                aria-label="Close payment modal"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSubmitPaymentReference(e)} className="p-5 space-y-4">
              <div className="flex flex-col items-center gap-3 p-4 bg-slate-50 border border-slate-200 rounded-xl">
                <QrCodeDisplay
                  value={buildUpiPaymentUri(
                    settings.paymentReceiverId,
                    settings.paymentPayeeName,
                    payingItem.amount,
                    `LIB-${payingItem.id.slice(0, 8)}`,
                    settings.currencyCode
                  )}
                  size={180}
                  alt="Library fee payment QR code"
                />
                <div className="text-center">
                  <p className="text-xl font-semibold font-mono tabular-nums text-slate-900">
                    {formatCurrency(payingItem.amount, settings.currencyCode)}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Payee: {settings.paymentPayeeName} · <span className="font-mono">{settings.paymentReceiverId}</span>
                  </p>
                </div>
              </div>

              <div>
                <label htmlFor="utr-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Transaction / UTR Reference Number
                </label>
                <input
                  id="utr-input"
                  type="text"
                  required
                  minLength={6}
                  maxLength={120}
                  value={paymentRefInput}
                  onChange={(e) => setPaymentRefInput(e.target.value)}
                  placeholder="Enter 12-digit UTR or receipt ID"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                  Submitting a reference sends it for administrator verification. Your balance updates to Completed only after receipt is confirmed.
                </p>
              </div>

              <div className="flex gap-2 justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setPayingItem(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingPayment}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
                >
                  {submittingPayment ? 'Submitting...' : 'Submit for Verification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
