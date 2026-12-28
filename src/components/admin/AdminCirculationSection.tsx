import { useMemo, useState } from 'react';
import { BookCheck, CornerDownLeft, ScanLine, X } from 'lucide-react';
import { collection, doc, serverTimestamp, setDoc, Timestamp, writeBatch } from 'firebase/firestore';
import { db, formatReadableError, handleFirestoreError, OperationType } from '../../lib/firebase';
import {
  computeEffectiveIssueStatus,
  computeLiveOverdueFine,
  formatCurrency,
  formatDate,
  getDaysUntil,
} from '../../lib/format';
import { DEPARTMENT_SUGGESTIONS, FIELD_LIMITS, sanitizeIdSegment } from '../../lib/validation';
import type {
  BookIssueRecord,
  BookRecord,
  LibrarySettingsRecord,
  StudentRecord,
} from '../../types';
import { CameraScannerModal } from '../CameraScannerModal';
import { StatusLabel } from '../StatusLabel';
import { ToastBanner, type ToastMessage } from '../ToastBanner';

const CIRCULATION_DESK_IMAGE = '/src/assets/images/library_card_desk_1798045726255.jpg';

interface AdminCirculationSectionProps {
  adminUid: string;
  students: StudentRecord[];
  books: BookRecord[];
  issues: BookIssueRecord[];
  settings: LibrarySettingsRecord;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'error' | 'info', text: string) => void;
}

export function AdminCirculationSection({
  adminUid,
  students,
  books,
  issues,
  settings,
  onRefresh,
  onNotify,
}: AdminCirculationSectionProps) {
  const [scanMode, setScanMode] = useState<'student' | 'book' | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [studentCardInput, setStudentCardInput] = useState('');
  const [studentNameInput, setStudentNameInput] = useState('');
  const [studentPhoneInput, setStudentPhoneInput] = useState('');
  const [studentEmailInput, setStudentEmailInput] = useState('');
  const [studentDepartmentInput, setStudentDepartmentInput] = useState('');

  const [selectedBookId, setSelectedBookId] = useState('');
  const [bookCodeInput, setBookCodeInput] = useState('');
  const [bookTitleInput, setBookTitleInput] = useState('');
  const [loanDaysOverride, setLoanDaysOverride] = useState('');

  const [issuing, setIssuing] = useState(false);
  const [formFeedback, setFormFeedback] = useState<ToastMessage | null>(null);
  const [issueFilter, setIssueFilter] = useState<'active' | 'overdue' | 'returned' | 'all'>('active');

  // Return modal
  const [returningIssue, setReturningIssue] = useState<BookIssueRecord | null>(null);
  const [conditionNotes, setConditionNotes] = useState('');
  const [processingReturn, setProcessingReturn] = useState(false);

  const selectedStudent = students.find((s) => s.id === selectedStudentId) || null;
  const selectedBook = books.find((b) => b.id === selectedBookId) || null;

  const setIssueFeedback = (tone: ToastMessage['tone'], text: string) => {
    setFormFeedback({ id: String(Date.now()), tone, text });
    onNotify(tone, text);
  };

  const computedDueDate = useMemo(() => {
    const rawDays = Number(loanDaysOverride);
    const days =
      Number.isInteger(rawDays) && rawDays >= 1
        ? Math.min(180, rawDays)
        : selectedBook?.loanDurationDays || settings.defaultLoanDays || 14;
    const d = new Date();
    d.setDate(d.getDate() + Math.max(1, Math.min(180, days)));
    return d;
  }, [loanDaysOverride, selectedBook, settings.defaultLoanDays]);

  const applyStudent = (student: StudentRecord) => {
    setSelectedStudentId(student.id);
    setStudentCardInput(student.libraryCardNumber);
    setStudentNameInput(student.studentName);
    setStudentPhoneInput(student.phoneNumber);
    setStudentEmailInput(student.email);
    setStudentDepartmentInput(student.department);
    setFormFeedback(null);
  };

  const applyBook = (book: BookRecord) => {
    setSelectedBookId(book.id);
    setBookCodeInput(book.bookCode);
    setBookTitleInput(book.title);
    setLoanDaysOverride(String(book.loanDurationDays));
    setFormFeedback(null);
  };

  const handleScanResult = (raw: string) => {
    const cleaned = raw.trim().replace(/^CARD:/i, '');
    if (scanMode === 'student') {
      const match = students.find(
        (s) =>
          s.libraryCardNumber.toLowerCase() === cleaned.toLowerCase() ||
          s.usn.toLowerCase() === cleaned.toLowerCase() ||
          s.uid === cleaned
      );
      if (match) {
        applyStudent(match);
        onNotify('success', `Matched student: ${match.studentName} (${match.libraryCardNumber}).`);
      } else {
        setStudentCardInput(cleaned);
        onNotify('error', `No registered student found matching card "${cleaned}".`);
      }
    } else if (scanMode === 'book') {
      const match = books.find(
        (b) =>
          b.barcode.toLowerCase() === cleaned.toLowerCase() ||
          b.bookCode.toLowerCase() === cleaned.toLowerCase() ||
          b.isbn?.replace(/-/g, '').toLowerCase() === cleaned.replace(/-/g, '').toLowerCase()
      );
      if (match) {
        applyBook(match);
        onNotify('success', `Matched book: ${match.title} (${match.availableQuantity} available).`);
      } else {
        setBookCodeInput(cleaned);
        onNotify('error', `No catalog book found matching barcode "${cleaned}".`);
      }
    }
  };

  const handleIssueBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormFeedback(null);

    const cardCleaned = studentCardInput.trim().toUpperCase();
    const nameCleaned = studentNameInput.trim();
    const phoneCleaned = studentPhoneInput.trim();
    const emailInputCleaned = studentEmailInput.trim();
    const departmentCleaned = studentDepartmentInput.trim();
    const bookCodeCleaned = bookCodeInput.trim();
    const bookTitleCleaned = bookTitleInput.trim();

    if (
      cardCleaned.length < FIELD_LIMITS.libraryCardNumber.min ||
      cardCleaned.length > FIELD_LIMITS.libraryCardNumber.max ||
      !FIELD_LIMITS.libraryCardNumber.pattern.test(cardCleaned)
    ) {
      setIssueFeedback('error', 'Student Library ID must be 3-40 characters (letters, numbers, hyphens, underscores, slashes, or & — e.g. 025AI&DS19).');
      return;
    }
    if (nameCleaned.length < 1 || nameCleaned.length > FIELD_LIMITS.studentName.max) {
      setIssueFeedback('error', 'Please enter the student name (1-120 characters).');
      return;
    }
    if (
      phoneCleaned.length < FIELD_LIMITS.phoneNumber.min ||
      phoneCleaned.length > FIELD_LIMITS.phoneNumber.max ||
      !FIELD_LIMITS.phoneNumber.pattern.test(phoneCleaned)
    ) {
      setIssueFeedback('error', 'Phone number must be 7-24 digits (spaces, +, -, parentheses allowed).');
      return;
    }
    if (emailInputCleaned && !FIELD_LIMITS.email.pattern.test(emailInputCleaned)) {
      setIssueFeedback('error', 'Please enter a valid student email address or leave it blank.');
      return;
    }
    if (
      departmentCleaned &&
      (departmentCleaned.length < FIELD_LIMITS.department.min || departmentCleaned.length > FIELD_LIMITS.department.max)
    ) {
      setIssueFeedback('error', 'Department must be between 2 and 80 characters.');
      return;
    }

    if (books.length === 0) {
      setIssueFeedback('error', 'Your book catalog is empty. Add books or load the sample catalog from Overview first.');
      return;
    }

    const codeLower = bookCodeCleaned.toLowerCase();
    const codeNoHyphen = codeLower.replace(/-/g, '');
    const titleLower = bookTitleCleaned.toLowerCase();

    const book =
      selectedBook ||
      books.find(
        (b) =>
          (codeLower && b.bookCode.toLowerCase() === codeLower) ||
          (codeLower && b.barcode.toLowerCase() === codeLower) ||
          (codeNoHyphen && (b.isbn || '').replace(/-/g, '').toLowerCase() === codeNoHyphen) ||
          (titleLower && b.title.toLowerCase() === titleLower)
      ) ||
      (titleLower ? books.find((b) => b.title.toLowerCase().includes(titleLower)) : undefined);

    if (!book) {
      setIssueFeedback(
        'error',
        `No book in the catalog matched "${bookCodeCleaned || bookTitleCleaned}". Select a book from the dropdown or scan its barcode.`
      );
      return;
    }
    if (book.availableQuantity <= 0) {
      setIssueFeedback('error', `"${book.title}" currently has 0 available copies.`);
      return;
    }

    const rawLoanDays = loanDaysOverride.trim();
    const loanDays = rawLoanDays ? Number(rawLoanDays) : book.loanDurationDays;
    if (!Number.isInteger(loanDays) || loanDays < 1 || loanDays > 180) {
      setIssueFeedback('error', 'Loan period must be a whole number between 1 and 180 days.');
      return;
    }

    let student =
      selectedStudent ||
      students.find(
        (s) =>
          s.libraryCardNumber.toLowerCase() === cardCleaned.toLowerCase() ||
          s.usn.toLowerCase() === cardCleaned.toLowerCase()
      ) ||
      null;

    setIssuing(true);
    try {
      let autoRegistered = false;
      if (!student) {
        const safeCardSlug = sanitizeIdSegment(cardCleaned).toLowerCase() || 'member';
        const newStudentId = `stu-${safeCardSlug}-${Date.now().toString(36)}`;
        const resolvedEmail = emailInputCleaned || `${safeCardSlug}@student.library.local`;
        const resolvedUsn = FIELD_LIMITS.usn.pattern.test(cardCleaned) && cardCleaned.length >= 3 && cardCleaned.length <= 32
          ? cardCleaned
          : `USN-${Date.now().toString(36).toUpperCase().slice(-6)}`;

        const resolvedDepartment = departmentCleaned || 'General';
        const newStudentPayload = {
          uid: newStudentId,
          studentName: nameCleaned,
          email: resolvedEmail,
          phoneNumber: phoneCleaned,
          usn: resolvedUsn,
          department: resolvedDepartment,
          libraryCardNumber: cardCleaned,
          role: 'student' as const,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        // Must commit before writeBatch so exists(/students/{id}) in firestore.rules succeeds
        await setDoc(doc(db, 'students', newStudentId), newStudentPayload);
        student = {
          id: newStudentId,
          uid: newStudentId,
          studentName: nameCleaned,
          email: resolvedEmail,
          phoneNumber: phoneCleaned,
          usn: resolvedUsn,
          department: resolvedDepartment,
          libraryCardNumber: cardCleaned,
          role: 'student',
          createdAt: null,
          updatedAt: null,
        };
        autoRegistered = true;
      }

      const batch = writeBatch(db);
      const issueRef = doc(collection(db, 'bookIssues'));
      const now = new Date();
      const due = new Date(now.getTime());
      due.setDate(due.getDate() + loanDays);

      batch.set(issueRef, {
        studentId: student.id,
        studentName: nameCleaned || student.studentName,
        studentLibraryCardNumber: student.libraryCardNumber,
        studentPhoneNumber: phoneCleaned || student.phoneNumber,
        studentEmail: emailInputCleaned || student.email,
        bookId: book.id,
        bookCode: book.bookCode,
        bookTitle: book.title,
        issueDate: Timestamp.fromDate(now),
        dueDate: Timestamp.fromDate(due),
        returnDate: null,
        status: 'issued',
        borrowingCharge: book.borrowingCharge,
        fineAmount: 0,
        issuedBy: adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'books', book.id), {
        availableQuantity: book.availableQuantity - 1,
        updatedAt: serverTimestamp(),
      });

      if (book.borrowingCharge > 0) {
        const paymentRef = doc(collection(db, 'payments'));
        batch.set(paymentRef, {
          studentId: student.id,
          studentName: nameCleaned || student.studentName,
          studentEmail: emailInputCleaned || student.email,
          bookId: book.id,
          bookTitle: book.title,
          issueId: issueRef.id,
          amount: book.borrowingCharge,
          chargeType: 'borrowing_fee',
          status: 'pending',
          paymentReference: '',
          verificationNotes: '',
          verifiedBy: '',
          paidAt: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();

      // Automatically notify student in their portal inbox about the issued book & due date
      const notifPhone = (phoneCleaned || student.phoneNumber || '').trim();
      const notifEmail = (emailInputCleaned || student.email || '').trim();
      if (notifPhone.length >= 7 && notifPhone.length <= 24 && notifEmail.length >= 3) {
        try {
          const chargeText =
            book.borrowingCharge > 0
              ? ` Borrowing charge: ${book.borrowingCharge}.`
              : '';
          await setDoc(doc(collection(db, 'notifications')), {
            studentId: student.id,
            studentName: nameCleaned || student.studentName,
            studentEmail: notifEmail,
            studentPhoneNumber: notifPhone,
            issueId: issueRef.id,
            bookTitle: book.title,
            reminderType: 'general',
            channel: 'in_app',
            subject: `Book Issued: "${book.title}" due ${formatDate(due)}`.slice(0, 160),
            message: `Hi ${nameCleaned || student.studentName}, "${book.title}" (${book.bookCode}) has been issued to your card on ${formatDate(now)}. Please return or renew it on or before ${formatDate(due)}.${chargeText} You will receive automatic reminders 2 days and 1 day before the due date.`.slice(0, 1000),
            deliveryStatus: 'in_app_delivered',
            isRead: false,
            sentBy: adminUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-blocking: book issue already succeeded
        }
      }

      setIssueFeedback(
        'success',
        autoRegistered
          ? `Registered walk-in student ${student.studentName} (${student.libraryCardNumber}) and issued "${book.title}". Due on ${formatDate(due)}.`
          : `Issued "${book.title}" to ${student.studentName}. Due on ${formatDate(due)}.`
      );
      setSelectedStudentId(student.id);
      setSelectedBookId('');
      setBookCodeInput('');
      setBookTitleInput('');
      setLoanDaysOverride('');
      await onRefresh();
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, 'bookIssues');
      } catch (wrapped) {
        setIssueFeedback('error', formatReadableError(wrapped, 'Could not issue book.'));
      }
    } finally {
      setIssuing(false);
    }
  };

  const handleConfirmReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returningIssue) return;
    const book = books.find((b) => b.id === returningIssue.bookId);
    const fineRate = book?.dailyFineRate ?? settings.defaultDailyFine;
    const live = computeLiveOverdueFine(returningIssue, fineRate);

    setProcessingReturn(true);
    try {
      const batch = writeBatch(db);
      const returnRef = doc(collection(db, 'bookReturns'));
      const now = new Date();

      batch.update(doc(db, 'bookIssues', returningIssue.id), {
        status: 'returned',
        returnDate: Timestamp.fromDate(now),
        fineAmount: live.fineAmount,
        updatedAt: serverTimestamp(),
      });

      batch.set(returnRef, {
        issueId: returningIssue.id,
        studentId: returningIssue.studentId,
        studentName: returningIssue.studentName,
        bookId: returningIssue.bookId,
        bookCode: returningIssue.bookCode,
        bookTitle: returningIssue.bookTitle,
        returnDate: Timestamp.fromDate(now),
        overdueDays: live.overdueDays,
        fineAssessed: live.fineAmount,
        conditionNotes: conditionNotes.trim().slice(0, 400),
        processedBy: adminUid,
        createdAt: serverTimestamp(),
      });

      if (book) {
        batch.update(doc(db, 'books', book.id), {
          availableQuantity: Math.min(book.totalQuantity, book.availableQuantity + 1),
          updatedAt: serverTimestamp(),
        });
      }

      if (live.fineAmount > 0) {
        const payRef = doc(collection(db, 'payments'));
        batch.set(payRef, {
          studentId: returningIssue.studentId,
          studentName: returningIssue.studentName,
          studentEmail: returningIssue.studentEmail,
          bookId: returningIssue.bookId,
          bookTitle: returningIssue.bookTitle,
          issueId: returningIssue.id,
          amount: live.fineAmount,
          chargeType: 'overdue_fine',
          status: 'pending',
          paymentReference: '',
          verificationNotes: `${live.overdueDays} day(s) overdue fine`,
          verifiedBy: '',
          paidAt: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      onNotify(
        'success',
        live.fineAmount > 0
          ? `Returned "${returningIssue.bookTitle}". Pending overdue fine recorded: ${formatCurrency(live.fineAmount, settings.currencyCode)}.`
          : `Returned "${returningIssue.bookTitle}" with no overdue fine.`
      );
      setReturningIssue(null);
      setConditionNotes('');
      await onRefresh();
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, 'bookReturns');
      } catch (wrapped) {
        onNotify('error', formatReadableError(wrapped, 'Could not process return.'));
      }
    } finally {
      setProcessingReturn(false);
    }
  };

  const enrichedIssues = useMemo(
    () =>
      issues.map((issue) => {
        const book = books.find((b) => b.id === issue.bookId);
        const eff = computeEffectiveIssueStatus(issue);
        const live = computeLiveOverdueFine(issue, book?.dailyFineRate ?? settings.defaultDailyFine);
        return { ...issue, effectiveStatus: eff, overdueDays: live.overdueDays, liveFine: live.fineAmount };
      }),
    [issues, books, settings.defaultDailyFine]
  );

  const visibleIssues = useMemo(() => {
    if (issueFilter === 'all') return enrichedIssues;
    if (issueFilter === 'active') return enrichedIssues.filter((i) => i.effectiveStatus !== 'returned');
    return enrichedIssues.filter((i) => i.effectiveStatus === issueFilter);
  }, [enrichedIssues, issueFilter]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Issue &amp; Return Desk</h1>
        <p className="text-sm text-slate-500 mt-1">
          Scan student library cards and book barcodes to issue loans, compute due dates, and process returns.
        </p>
      </div>

      {/* Issue Form + Circulation Desk Photo */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <form
          onSubmit={(e) => void handleIssueBook(e)}
          className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-slate-900">Issue a Book</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setScanMode('student')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5" />
                Scan Card
              </button>
              <button
                type="button"
                onClick={() => setScanMode('book')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5" />
                Scan Book
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="issue-student-select" className="block text-xs font-medium text-slate-700 mb-1">
                Select Registered Student
              </label>
              <select
                id="issue-student-select"
                value={selectedStudentId}
                onChange={(e) => {
                  const s = students.find((x) => x.id === e.target.value);
                  if (s) applyStudent(s);
                  else {
                    setSelectedStudentId('');
                    setStudentCardInput('');
                    setStudentNameInput('');
                    setStudentPhoneInput('');
                    setStudentEmailInput('');
                    setStudentDepartmentInput('');
                  }
                }}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value="">Choose a student or enter details below...</option>
                {students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.studentName} — {s.libraryCardNumber} ({s.usn})
                  </option>
                ))}
              </select>
              {students.length === 0 && (
                <p className="text-xs text-slate-500 mt-1">
                  No students registered yet — type a new student&apos;s Library ID, phone, and name below to register &amp; issue automatically.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="issue-card" className="block text-xs font-medium text-slate-700 mb-1">
                Student Library ID
              </label>
              <input
                id="issue-card"
                type="text"
                required
                value={studentCardInput}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setStudentCardInput(val);
                  if (selectedStudent && selectedStudent.libraryCardNumber.toUpperCase() !== val.trim()) {
                    setSelectedStudentId('');
                  }
                }}
                placeholder="e.g. 025AI&DS19 or LIB-100245"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="issue-phone" className="block text-xs font-medium text-slate-700 mb-1">
                Phone Number
              </label>
              <input
                id="issue-phone"
                type="tel"
                required
                value={studentPhoneInput}
                onChange={(e) => setStudentPhoneInput(e.target.value)}
                placeholder="+91 98765 43210"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="issue-student-name" className="block text-xs font-medium text-slate-700 mb-1">
                Student Name
              </label>
              <input
                id="issue-student-name"
                type="text"
                required
                value={studentNameInput}
                onChange={(e) => setStudentNameInput(e.target.value)}
                placeholder="Full student name"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="issue-student-email" className="block text-xs font-medium text-slate-700 mb-1">
                Student Email (Optional for walk-in)
              </label>
              <input
                id="issue-student-email"
                type="email"
                value={studentEmailInput}
                onChange={(e) => setStudentEmailInput(e.target.value)}
                placeholder="student@university.edu"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="issue-student-dept" className="block text-xs font-medium text-slate-700 mb-1">
                Department (Optional for walk-in)
              </label>
              <input
                id="issue-student-dept"
                type="text"
                list="issue-dept-options"
                maxLength={FIELD_LIMITS.department.max}
                value={studentDepartmentInput}
                onChange={(e) => setStudentDepartmentInput(e.target.value)}
                placeholder="Enter student's department"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <datalist id="issue-dept-options">
                {DEPARTMENT_SUGGESTIONS.map((dept) => (
                  <option key={dept} value={dept} />
                ))}
              </datalist>
            </div>

            <div className="sm:col-span-2 pt-2 border-t border-slate-200">
              <label htmlFor="issue-book-select" className="block text-xs font-medium text-slate-700 mb-1">
                Select Book from Catalog
              </label>
              <select
                id="issue-book-select"
                value={selectedBookId}
                onChange={(e) => {
                  const b = books.find((x) => x.id === e.target.value);
                  if (b) applyBook(b);
                  else {
                    setSelectedBookId('');
                    setBookCodeInput('');
                    setBookTitleInput('');
                  }
                }}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value="">Choose a book or scan book barcode...</option>
                {books.map((b) => (
                  <option key={b.id} value={b.id} disabled={b.availableQuantity <= 0}>
                    {b.title} ({b.bookCode}) — {b.availableQuantity} available
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="issue-book-code" className="block text-xs font-medium text-slate-700 mb-1">
                Book Number / Book ID
              </label>
              <input
                id="issue-book-code"
                type="text"
                required
                value={bookCodeInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setBookCodeInput(val);
                  if (
                    selectedBook &&
                    selectedBook.bookCode.toLowerCase() !== val.trim().toLowerCase() &&
                    selectedBook.barcode.toLowerCase() !== val.trim().toLowerCase()
                  ) {
                    setSelectedBookId('');
                  }
                }}
                placeholder="BK-CS101"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="issue-loan-days" className="block text-xs font-medium text-slate-700 mb-1">
                Loan Period (Days)
              </label>
              <input
                id="issue-loan-days"
                type="number"
                min={1}
                max={180}
                value={loanDaysOverride}
                onChange={(e) => setLoanDaysOverride(e.target.value)}
                placeholder={String(selectedBook?.loanDurationDays ?? settings.defaultLoanDays)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="issue-book-title" className="block text-xs font-medium text-slate-700 mb-1">
                Book Name
              </label>
              <input
                id="issue-book-title"
                type="text"
                required
                value={bookTitleInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setBookTitleInput(val);
                  if (selectedBook && selectedBook.title.toLowerCase() !== val.trim().toLowerCase()) {
                    setSelectedBookId('');
                  }
                }}
                placeholder="Book title"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>

          <ToastBanner toast={formFeedback} onDismiss={() => setFormFeedback(null)} />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 border-t border-slate-200">
            <div className="text-xs text-slate-600 space-y-0.5">
              <p>
                Auto due date: <strong className="font-mono text-slate-900">{formatDate(computedDueDate)}</strong>
              </p>
              {selectedBook && (
                <p>
                  Borrowing charge:{' '}
                  <strong className="font-mono text-slate-900">
                    {formatCurrency(selectedBook.borrowingCharge, settings.currencyCode)}
                  </strong>{' '}
                  · Late fine: {formatCurrency(selectedBook.dailyFineRate, settings.currencyCode)}/day
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={issuing}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <BookCheck className="w-4 h-4" />
              {issuing ? 'Issuing...' : 'Issue Book'}
            </button>
          </div>
        </form>

        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="h-48 lg:h-56 bg-slate-100 overflow-hidden">
            <img
              src={CIRCULATION_DESK_IMAGE}
              alt="Library circulation desk with hardcover books and barcode scanner"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="p-5 flex-1 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Barcode Circulation Workflow</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Issuing a book automatically sets the due date, decreases available stock, records the transaction in the student&apos;s history, and adds any borrowing fee to pending payments.
              </p>
            </div>
            <div className="pt-3 border-t border-slate-200 text-xs text-slate-500 space-y-1">
              <p>Registered students: <span className="font-mono text-slate-900">{students.length}</span></p>
              <p>Active loans: <span className="font-mono text-slate-900">{enrichedIssues.filter((i) => i.effectiveStatus !== 'returned').length}</span></p>
            </div>
          </div>
        </div>
      </div>

      {/* Circulation Log / Returns */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Issued &amp; Returned Records</h2>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['active', 'overdue', 'returned', 'all'] as const).map((filterKey) => (
              <button
                key={filterKey}
                type="button"
                onClick={() => setIssueFilter(filterKey)}
                className={`px-3 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                  issueFilter === filterKey
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {filterKey}
              </button>
            ))}
          </div>
        </div>

        {visibleIssues.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No circulation records match this filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-5">Student</th>
                  <th className="py-3 px-4">Book</th>
                  <th className="py-3 px-4">Issue / Due Date</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Fine</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {visibleIssues.map((issue) => {
                  const daysLeft = getDaysUntil(issue.dueDate);
                  return (
                    <tr key={issue.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-slate-900">{issue.studentName}</p>
                        <p className="text-xs font-mono text-slate-500 mt-0.5">
                          {issue.studentLibraryCardNumber} · {issue.studentPhoneNumber}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-slate-900">{issue.bookTitle}</p>
                        <p className="text-xs font-mono text-slate-500 mt-0.5">{issue.bookCode}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs tabular-nums whitespace-nowrap">
                        <p className="text-slate-600">Issued: {formatDate(issue.issueDate)}</p>
                        <p className="text-slate-900 font-medium mt-0.5">
                          Due: {formatDate(issue.dueDate)}
                          {issue.effectiveStatus !== 'returned' && daysLeft < 0 && (
                            <span className="text-red-700 ml-1">({Math.abs(daysLeft)}d late)</span>
                          )}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <StatusLabel
                          tone={
                            issue.effectiveStatus === 'returned'
                              ? 'green'
                              : issue.effectiveStatus === 'overdue'
                              ? 'red'
                              : 'blue'
                          }
                          label={
                            issue.effectiveStatus === 'returned'
                              ? 'Returned'
                              : issue.effectiveStatus === 'overdue'
                              ? 'Overdue'
                              : 'Issued'
                          }
                        />
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatCurrency(issue.liveFine, settings.currencyCode)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        {issue.effectiveStatus !== 'returned' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReturningIssue(issue);
                              setConditionNotes('');
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <CornerDownLeft className="w-3.5 h-3.5" />
                            Return
                          </button>
                        ) : (
                          <span className="text-xs text-slate-500 tabular-nums">
                            {formatDate(issue.returnDate)}
                          </span>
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

      {/* Return Modal */}
      {returningIssue && (() => {
        const bk = books.find((b) => b.id === returningIssue.bookId);
        const live = computeLiveOverdueFine(returningIssue, bk?.dailyFineRate ?? settings.defaultDailyFine);
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900">Process Book Return</h3>
                <button
                  type="button"
                  onClick={() => setReturningIssue(null)}
                  className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={(e) => void handleConfirmReturn(e)} className="p-5 space-y-4">
                <div className="text-sm space-y-1">
                  <p className="font-semibold text-slate-900">{returningIssue.bookTitle}</p>
                  <p className="text-xs text-slate-600">
                    Borrower: {returningIssue.studentName} ({returningIssue.studentLibraryCardNumber})
                  </p>
                  <p className="text-xs text-slate-600 tabular-nums">
                    Due Date: {formatDate(returningIssue.dueDate)}
                  </p>
                </div>

                <div className={`p-3.5 rounded-lg border text-xs ${live.fineAmount > 0 ? 'bg-red-50 border-red-200 text-red-900' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}`}>
                  {live.fineAmount > 0 ? (
                    <p>
                      Book is <strong>{live.overdueDays} day(s) overdue</strong>. Returning will automatically create a pending overdue fine of{' '}
                      <strong className="font-mono">{formatCurrency(live.fineAmount, settings.currencyCode)}</strong>.
                    </p>
                  ) : (
                    <p>Book is returned on time. No overdue fine will be assessed.</p>
                  )}
                </div>

                <div>
                  <label htmlFor="ret-notes" className="block text-xs font-medium text-slate-700 mb-1">
                    Book Condition Notes (Optional)
                  </label>
                  <textarea
                    id="ret-notes"
                    rows={2}
                    maxLength={400}
                    value={conditionNotes}
                    onChange={(e) => setConditionNotes(e.target.value)}
                    placeholder="Good condition, no torn pages..."
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setReturningIssue(null)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={processingReturn}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
                  >
                    {processingReturn ? 'Processing...' : 'Confirm Return'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      <CameraScannerModal
        open={scanMode !== null}
        title={scanMode === 'student' ? 'Scan Student Library Card' : 'Scan Book Barcode'}
        description={
          scanMode === 'student'
            ? 'Scan the barcode or QR code on the student library card.'
            : 'Scan the barcode printed on the back cover or library label of the book.'
        }
        placeholder={scanMode === 'student' ? 'e.g. 025AI&DS19 or LIB-100245' : 'e.g. 9780262046305'}
        onScan={handleScanResult}
        onClose={() => setScanMode(null)}
      />
    </div>
  );
}
