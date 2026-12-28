import { useMemo, useState } from 'react';
import { CheckCircle2, QrCode, X, XCircle } from 'lucide-react';
import { doc, serverTimestamp, Timestamp, updateDoc } from 'firebase/firestore';
import { db, formatReadableError, handleFirestoreError, OperationType } from '../../lib/firebase';
import { buildUpiPaymentUri, formatCurrency, formatDateTime } from '../../lib/format';
import type { LibrarySettingsRecord, PaymentRecord } from '../../types';
import { QrCodeDisplay } from '../QrCodeDisplay';
import { StatusLabel } from '../StatusLabel';

interface AdminPaymentsSectionProps {
  adminUid: string;
  payments: PaymentRecord[];
  settings: LibrarySettingsRecord;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'error' | 'info', text: string) => void;
}

export function AdminPaymentsSection({
  adminUid,
  payments,
  settings,
  onRefresh,
  onNotify,
}: AdminPaymentsSectionProps) {
  const [filter, setFilter] = useState<'pending_all' | 'verification_submitted' | 'completed' | 'all'>('pending_all');
  const [qrPayment, setQrPayment] = useState<PaymentRecord | null>(null);
  const [reviewPayment, setReviewPayment] = useState<PaymentRecord | null>(null);
  const [reviewAction, setReviewAction] = useState<'complete' | 'reject'>('complete');
  const [refInput, setRefInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [confirmedReceipt, setConfirmedReceipt] = useState(false);
  const [saving, setSaving] = useState(false);

  const totalPending = useMemo(
    () => payments.filter((p) => p.status !== 'completed').reduce((s, p) => s + p.amount, 0),
    [payments]
  );
  const totalCollected = useMemo(
    () => payments.filter((p) => p.status === 'completed').reduce((s, p) => s + p.amount, 0),
    [payments]
  );
  const awaitingVerificationCount = useMemo(
    () => payments.filter((p) => p.status === 'verification_submitted').length,
    [payments]
  );

  const visiblePayments = useMemo(() => {
    if (filter === 'all') return payments;
    if (filter === 'pending_all') return payments.filter((p) => p.status !== 'completed');
    return payments.filter((p) => p.status === filter);
  }, [payments, filter]);

  const openReview = (payment: PaymentRecord, action: 'complete' | 'reject') => {
    setReviewPayment(payment);
    setReviewAction(action);
    setRefInput(payment.paymentReference || '');
    setNotesInput('');
    setConfirmedReceipt(false);
  };

  const handleConfirmReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewPayment) return;
    if (reviewAction === 'complete') {
      if (!confirmedReceipt) {
        onNotify('error', 'Please confirm you verified the actual payment receipt before marking Completed.');
        return;
      }
      if (refInput.trim().length < 4) {
        onNotify('error', 'Please record the verified transaction / UTR reference number.');
        return;
      }
    }

    setSaving(true);
    try {
      await updateDoc(doc(db, 'payments', reviewPayment.id), {
        status: reviewAction === 'complete' ? 'completed' : 'rejected',
        paymentReference: refInput.trim(),
        verificationNotes:
          notesInput.trim() ||
          (reviewAction === 'complete' ? 'Verified against bank/UPI statement.' : 'Payment receipt could not be verified.'),
        verifiedBy: reviewAction === 'complete' ? adminUid : '',
        paidAt: reviewAction === 'complete' ? Timestamp.fromDate(new Date()) : null,
        updatedAt: serverTimestamp(),
      });
      onNotify(
        'success',
        reviewAction === 'complete'
          ? `Payment of ${formatCurrency(reviewPayment.amount, settings.currencyCode)} verified and marked completed.`
          : 'Payment verification rejected. Student has been asked to resubmit.'
      );
      setReviewPayment(null);
      await onRefresh();
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.UPDATE, `payments/${reviewPayment.id}`);
      } catch (wrapped) {
        onNotify('error', formatReadableError(wrapped, 'Could not update payment status.'));
      }
    } finally {
      setSaving(false);
    }
  };

  const statusMeta = (status: PaymentRecord['status']) => {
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

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Payment Management</h1>
        <p className="text-sm text-slate-500 mt-1">
          Generate payment QR codes, track pending dues, and verify actual receipts before completing payments.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Total Pending Payments</p>
          <p className="text-3xl font-semibold font-mono tabular-nums text-slate-900 mt-2">
            {formatCurrency(totalPending, settings.currencyCode)}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">Unverified or unpaid dues</p>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Awaiting Verification</p>
          <p className="text-3xl font-semibold font-mono tabular-nums text-blue-700 mt-2">
            {awaitingVerificationCount}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">Submitted UTR references</p>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Verified &amp; Collected</p>
          <p className="text-3xl font-semibold font-mono tabular-nums text-emerald-700 mt-2">
            {formatCurrency(totalCollected, settings.currencyCode)}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">Confirmed transactions</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-8 bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">Payment Records</h2>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {[
                { key: 'pending_all', label: 'Pending' },
                { key: 'verification_submitted', label: 'In Review' },
                { key: 'completed', label: 'Completed' },
                { key: 'all', label: 'All' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key as typeof filter)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    filter === tab.key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {visiblePayments.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500">
              No payment records match this filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                    <th className="py-3 px-5">Student &amp; Book</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Reference</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {visiblePayments.map((payment) => {
                    const meta = statusMeta(payment.status);
                    return (
                      <tr key={payment.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-5">
                          <p className="font-medium text-slate-900">{payment.studentName}</p>
                          <p className="text-xs text-slate-500 mt-0.5">{payment.bookTitle}</p>
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatCurrency(payment.amount, settings.currencyCode)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <StatusLabel tone={meta.tone} label={meta.label} />
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-600">
                          {payment.paymentReference || '—'}
                          {payment.paidAt && (
                            <p className="font-sans text-xs text-slate-400 mt-0.5">
                              {formatDateTime(payment.paidAt)}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {payment.status !== 'completed' ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setQrPayment(payment)}
                                  title="Show Payment QR"
                                  className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg"
                                >
                                  <QrCode className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openReview(payment, 'complete')}
                                  title="Verify & Complete"
                                  className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-lg"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openReview(payment, 'reject')}
                                  title="Reject Receipt"
                                  className="p-1.5 text-red-700 hover:bg-red-50 rounded-lg"
                                >
                                  <XCircle className="w-4 h-4" />
                                </button>
                              </>
                            ) : (
                              <span className="text-xs text-emerald-700">Verified</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Desk Payment QR Card */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {qrPayment ? 'Selected Due QR Code' : 'Library Payment QR Code'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {qrPayment
                ? `${qrPayment.studentName} · ${qrPayment.bookTitle}`
                : 'General counter QR configured in Settings.'}
            </p>
          </div>
          <div className="flex flex-col items-center gap-3 p-4 bg-slate-50 border border-slate-200 rounded-xl">
            <QrCodeDisplay
              value={buildUpiPaymentUri(
                settings.paymentReceiverId,
                settings.paymentPayeeName,
                qrPayment ? qrPayment.amount : 10,
                qrPayment ? `LIB-${qrPayment.id.slice(0, 8)}` : 'LIBRARY-FEE',
                settings.currencyCode
              )}
              size={180}
              alt="Library fee payment QR"
            />
            {qrPayment ? (
              <p className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                {formatCurrency(qrPayment.amount, settings.currencyCode)}
              </p>
            ) : (
              <p className="text-xs font-mono text-slate-600">{settings.paymentReceiverId}</p>
            )}
          </div>
          {qrPayment && (
            <button
              type="button"
              onClick={() => setQrPayment(null)}
              className="w-full py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
            >
              Reset to General QR
            </button>
          )}
          <p className="text-xs text-slate-500 leading-relaxed">
            Scanning this QR collects payment to your configured payee ID. Never mark a payment completed until funds are confirmed in your account statement.
          </p>
        </aside>
      </div>

      {/* Explicit Verification Modal */}
      {reviewPayment && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {reviewAction === 'complete' ? 'Verify Payment Receipt' : 'Reject Payment Verification'}
              </h3>
              <button
                type="button"
                onClick={() => setReviewPayment(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleConfirmReview(e)} className="p-5 space-y-4">
              <div className="text-sm space-y-1">
                <p className="font-semibold text-slate-900">{reviewPayment.studentName}</p>
                <p className="text-xs text-slate-600">{reviewPayment.bookTitle}</p>
                <p className="text-base font-semibold font-mono tabular-nums text-slate-900 pt-1">
                  {formatCurrency(reviewPayment.amount, settings.currencyCode)}
                </p>
              </div>

              <div>
                <label htmlFor="verify-ref" className="block text-xs font-medium text-slate-700 mb-1">
                  Transaction / UTR Reference
                </label>
                <input
                  id="verify-ref"
                  type="text"
                  value={refInput}
                  onChange={(e) => setRefInput(e.target.value)}
                  required={reviewAction === 'complete'}
                  placeholder="Enter verified bank/UPI reference"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div>
                <label htmlFor="verify-notes" className="block text-xs font-medium text-slate-700 mb-1">
                  Verification Notes
                </label>
                <textarea
                  id="verify-notes"
                  rows={2}
                  maxLength={300}
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder="e.g. Matched bank statement credit timestamp"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              {reviewAction === 'complete' && (
                <label className="flex items-start gap-2.5 p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmedReceipt}
                    onChange={(e) => setConfirmedReceipt(e.target.checked)}
                    className="mt-0.5 rounded border-blue-400 text-blue-700"
                  />
                  <span>
                    I confirm that actual payment of{' '}
                    <strong className="font-mono">{formatCurrency(reviewPayment.amount, settings.currencyCode)}</strong>{' '}
                    has been received and verified.
                  </span>
                </label>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReviewPayment(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className={`px-4 py-2 text-sm font-medium text-white rounded-lg disabled:opacity-60 whitespace-nowrap ${
                    reviewAction === 'complete'
                      ? 'bg-emerald-700 hover:bg-emerald-800'
                      : 'bg-red-700 hover:bg-red-800'
                  }`}
                >
                  {saving
                    ? 'Saving...'
                    : reviewAction === 'complete'
                    ? 'Confirm Completed'
                    : 'Reject Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
