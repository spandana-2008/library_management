import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  BookOpen,
  ChevronRight,
  Database,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  Repeat,
  Search,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, formatReadableError, handleFirestoreError, OperationType } from '../lib/firebase';
import { computeEffectiveIssueStatus, formatCurrency, formatDate } from '../lib/format';
import { runAutoReminderCycle } from '../lib/autoReminders';
import { seedSampleCatalog } from '../lib/seedData';
import type {
  BookIssueRecord,
  BookRecord,
  BookReturnRecord,
  LibrarySettingsRecord,
  NotificationRecord,
  PaymentRecord,
  StudentRecord,
} from '../types';
import { AdminCatalogSection } from './admin/AdminCatalogSection';
import { AdminCirculationSection } from './admin/AdminCirculationSection';
import { AdminPaymentsSection } from './admin/AdminPaymentsSection';
import { AdminRemindersSection } from './admin/AdminRemindersSection';
import { BarcodeDisplay } from './BarcodeDisplay';
import { StatusLabel } from './StatusLabel';
import { ToastBanner, type ToastMessage } from './ToastBanner';

type AdminSection =
  | 'overview'
  | 'catalog'
  | 'circulation'
  | 'students'
  | 'payments'
  | 'reminders'
  | 'settings';

interface AdminPortalProps {
  adminUid: string;
  adminEmail: string;
  students: StudentRecord[];
  books: BookRecord[];
  issues: BookIssueRecord[];
  returns: BookReturnRecord[];
  payments: PaymentRecord[];
  notifications: NotificationRecord[];
  settings: LibrarySettingsRecord;
  onRefresh: () => Promise<void>;
  onSettingsUpdated: (settings: LibrarySettingsRecord) => void;
  onOpenStudentPreview?: () => void;
  onSignOut: () => Promise<void>;
}

const SECTION_LABELS: Record<AdminSection, string> = {
  overview: 'Overview',
  catalog: 'Book Catalog',
  circulation: 'Issue & Return',
  students: 'Students',
  payments: 'Payments',
  reminders: 'Reminders',
  settings: 'Settings',
};

export function AdminPortal({
  adminUid,
  adminEmail,
  students,
  books,
  issues,
  returns,
  payments,
  notifications,
  settings,
  onRefresh,
  onSettingsUpdated,
  onOpenStudentPreview,
  onSignOut,
}: AdminPortalProps) {
  const [section, setSection] = useState<AdminSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [studentSearch, setStudentSearch] = useState('');

  // Settings state
  const [libName, setLibName] = useState(settings.libraryName);
  const [payeeId, setPayeeId] = useState(settings.paymentReceiverId);
  const [payeeName, setPayeeName] = useState(settings.paymentPayeeName);
  const [currencyCode, setCurrencyCode] = useState<'INR' | 'USD'>(settings.currencyCode);
  const [defaultLoanDays, setDefaultLoanDays] = useState(String(settings.defaultLoanDays));
  const [defaultDailyFine, setDefaultDailyFine] = useState(String(settings.defaultDailyFine));
  const [savingSettings, setSavingSettings] = useState(false);

  const notify = (tone: ToastMessage['tone'], text: string) => {
    setToast({ id: String(Date.now()), tone, text });
  };

  // Automatic due-date reminder dispatcher (2 days before, 1 day before, daily overdue)
  const autoRunningRef = useRef(false);
  const sessionSentKeysRef = useRef<Set<string>>(new Set());
  const issuesRef = useRef(issues);
  const notificationsRef = useRef(notifications);
  const settingsRef = useRef(settings);

  issuesRef.current = issues;
  notificationsRef.current = notifications;
  settingsRef.current = settings;

  useEffect(() => {
    let cancelled = false;
    const executeAutoCheck = async () => {
      if (autoRunningRef.current || issuesRef.current.length === 0) return;
      autoRunningRef.current = true;
      try {
        const result = await runAutoReminderCycle({
          adminUid,
          issues: issuesRef.current,
          notifications: notificationsRef.current,
          settings: settingsRef.current,
          sessionSentKeys: sessionSentKeysRef.current,
        });
        if (!cancelled && result.sentCount > 0) {
          await onRefresh();
          notify(
            'success',
            `Automatically sent ${result.sentCount} due-date reminder${result.sentCount === 1 ? '' : 's'} to students.`
          );
        }
      } finally {
        autoRunningRef.current = false;
      }
    };

    const initialTimer = window.setTimeout(() => {
      void executeAutoCheck();
    }, 1500);
    const intervalId = window.setInterval(() => {
      void executeAutoCheck();
    }, 15 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
    // Trigger once per admin session and on scheduled interval
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminUid]);

  // KPI metrics required by the prompt
  const totalCopies = useMemo(() => books.reduce((sum, b) => sum + b.totalQuantity, 0), [books]);
  const availableCopies = useMemo(() => books.reduce((sum, b) => sum + b.availableQuantity, 0), [books]);
  const issuedCount = useMemo(
    () => issues.filter((i) => computeEffectiveIssueStatus(i) !== 'returned').length,
    [issues]
  );
  const overdueCount = useMemo(
    () => issues.filter((i) => computeEffectiveIssueStatus(i) === 'overdue').length,
    [issues]
  );
  const returnedCount = useMemo(
    () => Math.max(returns.length, issues.filter((i) => i.status === 'returned').length),
    [returns, issues]
  );
  const totalPendingPayments = useMemo(
    () => payments.filter((p) => p.status !== 'completed').reduce((sum, p) => sum + p.amount, 0),
    [payments]
  );

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.studentName.toLowerCase().includes(q) ||
        s.usn.toLowerCase().includes(q) ||
        s.libraryCardNumber.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.department.toLowerCase().includes(q)
    );
  }, [students, studentSearch]);

  const handleLoadSampleCatalog = async () => {
    setSeeding(true);
    try {
      const res = await seedSampleCatalog();
      if (res.skipped) {
        notify('info', 'Catalog already contains books. Default settings were checked.');
      } else {
        notify('success', `Loaded ${res.added} sample textbooks and default library settings.`);
      }
      await onRefresh();
    } catch (error) {
      notify('error', formatReadableError(error, 'Could not load sample catalog.'));
    } finally {
      setSeeding(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const loanDays = Number(defaultLoanDays);
    const fineRate = Number(defaultDailyFine);
    if (!Number.isInteger(loanDays) || loanDays < 1 || loanDays > 180) {
      notify('error', 'Default loan period must be a whole number between 1 and 180 days.');
      return;
    }
    if (!Number.isFinite(fineRate) || fineRate < 0 || fineRate > 1000) {
      notify('error', 'Default daily fine must be between 0 and 1,000.');
      return;
    }

    setSavingSettings(true);
    try {
      const nextSettings: LibrarySettingsRecord = {
        libraryName: libName.trim(),
        paymentReceiverId: payeeId.trim(),
        paymentPayeeName: payeeName.trim(),
        currencyCode,
        defaultLoanDays: loanDays,
        defaultDailyFine: fineRate,
        updatedAt: null,
      };
      await setDoc(doc(db, 'librarySettings', 'config'), {
        libraryName: nextSettings.libraryName,
        paymentReceiverId: nextSettings.paymentReceiverId,
        paymentPayeeName: nextSettings.paymentPayeeName,
        currencyCode: nextSettings.currencyCode,
        defaultLoanDays: nextSettings.defaultLoanDays,
        defaultDailyFine: nextSettings.defaultDailyFine,
        updatedAt: serverTimestamp(),
      });
      onSettingsUpdated(nextSettings);
      notify('success', 'Library settings saved successfully.');
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, 'librarySettings/config');
      } catch (wrapped) {
        notify('error', formatReadableError(wrapped, 'Could not save settings.'));
      }
    } finally {
      setSavingSettings(false);
    }
  };

  const navItems: Array<{ key: AdminSection; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'overview', label: 'Overview', icon: LayoutDashboard },
    { key: 'catalog', label: 'Book Catalog', icon: BookOpen },
    { key: 'circulation', label: 'Issue & Return', icon: Repeat },
    { key: 'students', label: 'Students', icon: Users },
    { key: 'payments', label: 'Payments', icon: QrCode },
    { key: 'reminders', label: 'Reminders', icon: BellRing },
    { key: 'settings', label: 'Settings', icon: Settings },
  ];

  const selectSection = (key: AdminSection) => {
    setSection(key);
    setMobileMenuOpen(false);
  };

  const adminInitials = (adminEmail.split('@')[0] || 'AD').slice(0, 2).toUpperCase();

  return (
    <div className="min-h-screen bg-[#F6F8FC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-r border-slate-200/80 sticky top-0 h-screen">
        <div className="h-16 px-5 border-b border-slate-200/80 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#0F2557] text-white flex items-center justify-center shrink-0">
            <BookOpen className="w-4 h-4" />
          </div>
          <span className="text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap">
            Smart Library
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            const pendingReviews = payments.filter((p) => p.status === 'verification_submitted').length;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectSection(item.key)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-xl transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                {item.label}
                {item.key === 'payments' && pendingReviews > 0 && (
                  <span className="ml-auto font-mono text-xs font-semibold text-blue-700 tabular-nums">
                    {pendingReviews}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-slate-200/80 space-y-2">
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <div className="w-8 h-8 rounded-lg bg-[#0F2557] text-white text-xs font-semibold flex items-center justify-center shrink-0">
              {adminInitials}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 truncate">Administrator</p>
              <p className="text-xs text-slate-500 truncate">{adminEmail}</p>
            </div>
          </div>
          {onOpenStudentPreview && (
            <button
              type="button"
              onClick={onOpenStudentPreview}
              className="w-full px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100/80 hover:bg-slate-200/70 rounded-lg transition-colors text-left"
            >
              View Student Portal
            </button>
          )}
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100/70 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[80vw] bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-4 border-b border-slate-200/80 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#0F2557] text-white flex items-center justify-center shrink-0">
                  <BookOpen className="w-4 h-4" />
                </div>
                <span className="text-base font-semibold text-slate-900">Smart Library</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => selectSection(item.key)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      section === item.key
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-lg"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur-sm border-b border-slate-200/80 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-slate-500 truncate">
              Admin Portal <span aria-hidden="true">/</span>{' '}
              <span className="font-medium text-slate-900">{SECTION_LABELS[section]}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => selectSection('circulation')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Repeat className="w-3.5 h-3.5" />
            Issue / Return
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
          {toast && (
            <div className="fixed bottom-5 right-5 z-50 w-[min(92vw,420px)] shadow-lg rounded-lg">
              <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
            </div>
          )}

          {/* OVERVIEW */}
          {section === 'overview' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900">
                    {settings.libraryName}
                  </h1>
                  <p className="text-sm text-slate-500 mt-1">
                    Live overview of registered students, catalog stock, active loans, overdue books, and pending payments.
                  </p>
                </div>
                {books.length === 0 && (
                  <button
                    type="button"
                    disabled={seeding}
                    onClick={() => void handleLoadSampleCatalog()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Database className="w-4 h-4" />
                    {seeding ? 'Loading...' : 'Load Sample Catalog'}
                  </button>
                )}
              </div>

              {/* Primary 4-column circulation & catalog KPIs */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    label: 'Total Books',
                    value: totalCopies,
                    note: `${books.length} unique title${books.length === 1 ? '' : 's'}`,
                    tone: 'text-slate-900',
                  },
                  {
                    label: 'Available Books',
                    value: availableCopies,
                    note: 'Ready to issue',
                    tone: 'text-emerald-700',
                  },
                  {
                    label: 'Issued Books',
                    value: issuedCount,
                    note: 'Currently borrowed',
                    tone: 'text-blue-700',
                  },
                  {
                    label: 'Overdue Books',
                    value: overdueCount,
                    note: overdueCount > 0 ? 'Needs follow-up' : 'All loans on time',
                    tone: overdueCount > 0 ? 'text-red-700' : 'text-slate-900',
                  },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs"
                  >
                    <p className="text-xs font-medium text-slate-500">{metric.label}</p>
                    <p className={`text-3xl font-semibold font-mono tabular-nums mt-2.5 ${metric.tone}`}>
                      {metric.value}
                    </p>
                    <p className="text-xs text-slate-500 mt-1.5">{metric.note}</p>
                  </div>
                ))}
              </div>

              {/* Secondary 3-column summary strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                  {
                    label: 'Registered Students',
                    value: students.length,
                    note: 'Active library card holders',
                  },
                  {
                    label: 'Returned Books',
                    value: returnedCount,
                    note: 'Completed check-ins',
                  },
                  {
                    label: 'Pending Payments',
                    value: formatCurrency(totalPendingPayments, settings.currencyCode),
                    note: `${payments.filter((p) => p.status !== 'completed').length} open charge${
                      payments.filter((p) => p.status !== 'completed').length === 1 ? '' : 's'
                    }`,
                  },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="bg-white border border-slate-200/90 rounded-2xl px-5 py-4 flex items-center justify-between gap-4 shadow-xs"
                  >
                    <div>
                      <p className="text-xs font-medium text-slate-500">{metric.label}</p>
                      <p className="text-xs text-slate-400 mt-0.5">{metric.note}</p>
                    </div>
                    <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 shrink-0">
                      {metric.value}
                    </p>
                  </div>
                ))}
              </div>

              {books.length === 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Your book catalog is empty</h2>
                    <p className="text-sm text-slate-600 mt-1">
                      Populate 8 classic academic textbooks (with barcodes, shelf locations, and fees) in one click, or add books manually.
                    </p>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={seeding}
                      onClick={() => void handleLoadSampleCatalog()}
                      className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
                    >
                      {seeding ? 'Loading...' : 'Load Sample Data'}
                    </button>
                    <button
                      type="button"
                      onClick={() => selectSection('catalog')}
                      className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                    >
                      Add Manually
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-7 bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-base font-semibold text-slate-900">Recent Circulation Activity</h2>
                    <button
                      type="button"
                      onClick={() => selectSection('circulation')}
                      className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                    >
                      Manage desk
                    </button>
                  </div>
                  {issues.length === 0 ? (
                    <div className="px-6 py-10 text-center text-sm text-slate-500">
                      No books have been issued yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                            <th className="py-2.5 px-5">Student &amp; Book</th>
                            <th className="py-2.5 px-4">Due Date</th>
                            <th className="py-2.5 px-5 text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 text-sm">
                          {issues.slice(0, 6).map((issue) => {
                            const eff = computeEffectiveIssueStatus(issue);
                            return (
                              <tr key={issue.id}>
                                <td className="py-3 px-5">
                                  <p className="font-medium text-slate-900">{issue.bookTitle}</p>
                                  <p className="text-xs text-slate-500 mt-0.5">{issue.studentName}</p>
                                </td>
                                <td className="py-3 px-4 tabular-nums text-xs text-slate-600 whitespace-nowrap">
                                  {formatDate(issue.dueDate)}
                                </td>
                                <td className="py-3 px-5 text-right whitespace-nowrap">
                                  <StatusLabel
                                    tone={eff === 'returned' ? 'green' : eff === 'overdue' ? 'red' : 'blue'}
                                    label={eff === 'returned' ? 'Returned' : eff === 'overdue' ? 'Overdue' : 'Issued'}
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
                  <div className="px-5 py-4 border-b border-slate-200/80">
                    <h2 className="text-base font-semibold text-slate-900">Quick Operations</h2>
                    <p className="text-xs text-slate-500 mt-0.5">Common daily library tasks</p>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {[
                      {
                        label: 'Scan Card & Issue Book',
                        sub: 'Open circulation desk',
                        meta: 'Issue / Return',
                        target: 'circulation' as const,
                      },
                      {
                        label: 'Add or Scan Catalog Books',
                        sub: 'Barcode ISBN auto-fill supported',
                        meta: `${books.length} titles`,
                        target: 'catalog' as const,
                      },
                      {
                        label: 'Verify Pending Payments',
                        sub: 'Review student UTR receipts',
                        meta: `${payments.filter((p) => p.status === 'verification_submitted').length} in review`,
                        target: 'payments' as const,
                      },
                      {
                        label: 'Send Due-Date Reminders',
                        sub: '2-day, 1-day & overdue alerts',
                        meta: `${overdueCount} overdue`,
                        target: 'reminders' as const,
                      },
                    ].map((action) => (
                      <button
                        key={action.label}
                        type="button"
                        onClick={() => selectSection(action.target)}
                        className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-blue-50/40 transition-colors group"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 group-hover:text-blue-800 transition-colors">
                            {action.label}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {action.sub} · <span className="font-mono">{action.meta}</span>
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-blue-700 shrink-0 transition-colors" />
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* CATALOG */}
          {section === 'catalog' && (
            <AdminCatalogSection
              books={books}
              settings={settings}
              onRefresh={onRefresh}
              onNotify={notify}
            />
          )}

          {/* CIRCULATION */}
          {section === 'circulation' && (
            <AdminCirculationSection
              adminUid={adminUid}
              students={students}
              books={books}
              issues={issues}
              settings={settings}
              onRefresh={onRefresh}
              onNotify={notify}
            />
          )}

          {/* STUDENTS DIRECTORY */}
          {section === 'students' && (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Registered Students</h1>
                <p className="text-sm text-slate-500 mt-1">
                  Search registered student records, USNs, phone numbers, and scannable library cards.
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="relative max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Search name, USN, card number, or department..."
                    className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
                {filteredStudents.length === 0 ? (
                  <div className="px-6 py-12 text-center text-sm text-slate-500">
                    No registered students found. Students appear here after signing in and completing registration.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                          <th className="py-3 px-5">Student Name &amp; Contact</th>
                          <th className="py-3 px-4">USN &amp; Department</th>
                          <th className="py-3 px-4">Library Card</th>
                          <th className="py-3 px-5 text-right">Active Loans</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-sm">
                        {filteredStudents.map((s) => {
                          const activeLoans = issues.filter(
                            (i) => i.studentId === s.id && computeEffectiveIssueStatus(i) !== 'returned'
                          ).length;
                          return (
                            <tr key={s.id} className="hover:bg-slate-50/70 transition-colors">
                              <td className="py-3.5 px-5">
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-700 text-xs font-semibold flex items-center justify-center shrink-0">
                                    {s.studentName.slice(0, 2).toUpperCase()}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="font-medium text-slate-900 truncate">{s.studentName}</p>
                                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                                      {s.email} · <span className="font-mono">{s.phoneNumber}</span>
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3.5 px-4">
                                <p className="font-mono text-xs text-slate-900">{s.usn}</p>
                                <p className="text-xs text-slate-500 mt-0.5">{s.department}</p>
                              </td>
                              <td className="py-3.5 px-4">
                                <BarcodeDisplay value={s.libraryCardNumber} height={28} width={1.2} />
                              </td>
                              <td className="py-3.5 px-5 text-right font-mono tabular-nums font-medium text-slate-900">
                                {activeLoans}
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

          {/* PAYMENTS */}
          {section === 'payments' && (
            <AdminPaymentsSection
              adminUid={adminUid}
              payments={payments}
              settings={settings}
              onRefresh={onRefresh}
              onNotify={notify}
            />
          )}

          {/* REMINDERS */}
          {section === 'reminders' && (
            <AdminRemindersSection
              adminUid={adminUid}
              issues={issues}
              payments={payments}
              notifications={notifications}
              settings={settings}
              onRefresh={onRefresh}
              onNotify={notify}
            />
          )}

          {/* SETTINGS */}
          {section === 'settings' && (
            <div className="max-w-2xl space-y-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Library Settings</h1>
                <p className="text-sm text-slate-500 mt-1">
                  Configure your library name, payment QR receiver ID, default loan duration, and daily fine rate.
                </p>
              </div>

              <form
                onSubmit={(e) => void handleSaveSettings(e)}
                className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 space-y-5 shadow-xs"
              >
                <div>
                  <label htmlFor="set-lib-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Library Name
                  </label>
                  <input
                    id="set-lib-name"
                    type="text"
                    required
                    value={libName}
                    onChange={(e) => setLibName(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="set-upi" className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Receiver ID / UPI ID
                    </label>
                    <input
                      id="set-upi"
                      type="text"
                      required
                      value={payeeId}
                      onChange={(e) => setPayeeId(e.target.value)}
                      placeholder="library.fees@upi"
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-payee" className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Payee Name
                    </label>
                    <input
                      id="set-payee"
                      type="text"
                      required
                      value={payeeName}
                      onChange={(e) => setPayeeName(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-currency" className="block text-xs font-medium text-slate-700 mb-1">
                      Currency
                    </label>
                    <select
                      id="set-currency"
                      value={currencyCode}
                      onChange={(e) => setCurrencyCode(e.target.value as 'INR' | 'USD')}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    >
                      <option value="INR">INR (₹)</option>
                      <option value="USD">USD ($)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="set-days" className="block text-xs font-medium text-slate-700 mb-1">
                      Default Loan Period (Days)
                    </label>
                    <input
                      id="set-days"
                      type="number"
                      min={1}
                      max={180}
                      required
                      value={defaultLoanDays}
                      onChange={(e) => setDefaultLoanDays(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-fine" className="block text-xs font-medium text-slate-700 mb-1">
                      Default Daily Fine ({currencyCode})
                    </label>
                    <input
                      id="set-fine"
                      type="number"
                      min={0}
                      step="0.5"
                      required
                      value={defaultDailyFine}
                      onChange={(e) => setDefaultDailyFine(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                </div>
                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
                  >
                    {savingSettings ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
