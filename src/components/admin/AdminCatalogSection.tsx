import { useMemo, useState } from 'react';
import { Pencil, Plus, ScanLine, Search, Trash2, X } from 'lucide-react';
import { collection, deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db, formatReadableError, handleFirestoreError, OperationType } from '../../lib/firebase';
import { formatCurrency } from '../../lib/format';
import { sanitizeIdSegment, validateBookInput } from '../../lib/validation';
import type { BookRecord, LibrarySettingsRecord } from '../../types';
import { BarcodeDisplay } from '../BarcodeDisplay';
import { CameraScannerModal } from '../CameraScannerModal';
import { StatusLabel } from '../StatusLabel';

interface AdminCatalogSectionProps {
  books: BookRecord[];
  settings: LibrarySettingsRecord;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'error' | 'info', text: string) => void;
}

interface BookFormState {
  bookCode: string;
  barcode: string;
  title: string;
  author: string;
  category: string;
  isbn: string;
  publisher: string;
  shelfLocation: string;
  description: string;
  totalQuantity: string;
  availableQuantity: string;
  borrowingCharge: string;
  dailyFineRate: string;
  loanDurationDays: string;
}

const EMPTY_FORM = (settings: LibrarySettingsRecord): BookFormState => ({
  bookCode: '',
  barcode: '',
  title: '',
  author: '',
  category: 'Computer Science',
  isbn: '',
  publisher: '',
  shelfLocation: '',
  description: '',
  totalQuantity: '1',
  availableQuantity: '1',
  borrowingCharge: '0',
  dailyFineRate: String(settings.defaultDailyFine || 10),
  loanDurationDays: String(settings.defaultLoanDays || 14),
});

export function AdminCatalogSection({
  books,
  settings,
  onRefresh,
  onNotify,
}: AdminCatalogSectionProps) {
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<BookRecord | null>(null);
  const [form, setForm] = useState<BookFormState>(() => EMPTY_FORM(settings));
  const [saving, setSaving] = useState(false);
  const [scannerTarget, setScannerTarget] = useState<'search' | 'barcode' | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<BookRecord | null>(null);

  const filteredBooks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.bookCode.toLowerCase().includes(q) ||
        b.barcode.toLowerCase().includes(q) ||
        b.category.toLowerCase().includes(q)
    );
  }, [books, search]);

  const openAddModal = () => {
    setEditingBook(null);
    setForm(EMPTY_FORM(settings));
    setModalOpen(true);
  };

  const openEditModal = (book: BookRecord) => {
    setEditingBook(book);
    setForm({
      bookCode: book.bookCode,
      barcode: book.barcode,
      title: book.title,
      author: book.author,
      category: book.category,
      isbn: book.isbn || '',
      publisher: book.publisher || '',
      shelfLocation: book.shelfLocation || '',
      description: book.description || '',
      totalQuantity: String(book.totalQuantity),
      availableQuantity: String(book.availableQuantity),
      borrowingCharge: String(book.borrowingCharge),
      dailyFineRate: String(book.dailyFineRate),
      loanDurationDays: String(book.loanDurationDays),
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const totalQuantity = Number(form.totalQuantity);
    const availableQuantity = Number(form.availableQuantity);
    const borrowingCharge = Number(form.borrowingCharge);
    const dailyFineRate = Number(form.dailyFineRate);
    const loanDurationDays = Number(form.loanDurationDays);

    const err = validateBookInput({
      bookCode: form.bookCode,
      barcode: form.barcode,
      title: form.title,
      author: form.author,
      category: form.category,
      totalQuantity,
      availableQuantity,
      borrowingCharge,
      dailyFineRate,
      loanDurationDays,
    });
    if (err) {
      onNotify('error', err);
      return;
    }

    setSaving(true);
    try {
      const payload = {
        bookCode: form.bookCode.trim().toUpperCase(),
        barcode: form.barcode.trim(),
        title: form.title.trim(),
        author: form.author.trim(),
        category: form.category.trim(),
        isbn: form.isbn.trim(),
        publisher: form.publisher.trim(),
        shelfLocation: form.shelfLocation.trim(),
        description: form.description.trim(),
        totalQuantity,
        availableQuantity,
        borrowingCharge,
        dailyFineRate,
        loanDurationDays,
        updatedAt: serverTimestamp(),
      };

      if (editingBook) {
        await updateDoc(doc(db, 'books', editingBook.id), payload);
        onNotify('success', `Updated "${payload.title}".`);
      } else {
        const cleanId = `bk-${sanitizeIdSegment(payload.bookCode).toLowerCase()}-${Date.now().toString(36)}`;
        await setDoc(doc(collection(db, 'books'), cleanId), {
          ...payload,
          createdAt: serverTimestamp(),
        });
        onNotify('success', `Added "${payload.title}" to the catalog.`);
      }
      setModalOpen(false);
      await onRefresh();
    } catch (error) {
      try {
        handleFirestoreError(
          error,
          editingBook ? OperationType.UPDATE : OperationType.CREATE,
          editingBook ? `books/${editingBook.id}` : 'books'
        );
      } catch (wrapped) {
        onNotify('error', formatReadableError(wrapped, 'Could not save book.'));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteCandidate) return;
    try {
      await deleteDoc(doc(db, 'books', deleteCandidate.id));
      onNotify('success', `Deleted "${deleteCandidate.title}" from the catalog.`);
      setDeleteCandidate(null);
      await onRefresh();
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.DELETE, `books/${deleteCandidate.id}`);
      } catch (wrapped) {
        onNotify('error', formatReadableError(wrapped, 'Could not delete book.'));
      }
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Book Catalog</h1>
          <p className="text-sm text-slate-500 mt-1">
            Add, edit, delete, and manage quantities, barcodes, borrowing fees, and fine rates.
          </p>
        </div>
        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Add New Book
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search book title, author, ID, or barcode..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
        </div>
        <button
          type="button"
          onClick={() => setScannerTarget('search')}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <ScanLine className="w-4 h-4" />
          Find by Barcode
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredBooks.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-900">No books in catalog</p>
            <p className="text-xs text-slate-500 mt-1 mb-4">
              Add your first book or load the sample catalog from the Overview tab.
            </p>
            <button
              type="button"
              onClick={openAddModal}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
            >
              Add Book
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-5">Book</th>
                  <th className="py-3 px-4">ID &amp; Barcode</th>
                  <th className="py-3 px-4">Stock</th>
                  <th className="py-3 px-4 text-right">Fee</th>
                  <th className="py-3 px-4 text-right">Fine / Day</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredBooks.map((book) => {
                  const issuedCopies = Math.max(0, book.totalQuantity - book.availableQuantity);
                  return (
                    <tr key={book.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-slate-900">{book.title}</p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {book.author} · {book.category}
                          {book.shelfLocation ? ` · ${book.shelfLocation}` : ''}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                        <p>{book.bookCode}</p>
                        <p className="text-slate-500 mt-0.5">{book.barcode}</p>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <StatusLabel
                          tone={book.availableQuantity > 0 ? 'green' : 'red'}
                          label={`${book.availableQuantity} avail · ${issuedCopies} issued`}
                        />
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatCurrency(book.borrowingCharge, settings.currencyCode)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatCurrency(book.dailyFineRate, settings.currencyCode)}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditModal(book)}
                            aria-label={`Edit ${book.title}`}
                            className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteCandidate(book)}
                            aria-label={`Delete ${book.title}`}
                            className="p-1.5 text-slate-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Book Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-w-2xl w-full bg-white border border-slate-200 rounded-xl overflow-hidden my-8">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                {editingBook ? 'Edit Book Details' : 'Add New Book'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSave(e)} className="p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="bk-code" className="block text-xs font-medium text-slate-700 mb-1">
                    Book ID / Number
                  </label>
                  <input
                    id="bk-code"
                    type="text"
                    required
                    value={form.bookCode}
                    onChange={(e) => setForm((f) => ({ ...f, bookCode: e.target.value.toUpperCase() }))}
                    placeholder="BK-CS105"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-barcode" className="block text-xs font-medium text-slate-700 mb-1">
                    Barcode Value
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="bk-barcode"
                      type="text"
                      required
                      value={form.barcode}
                      onChange={(e) => setForm((f) => ({ ...f, barcode: e.target.value }))}
                      placeholder="9780131103627"
                      className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setScannerTarget('barcode')}
                      className="px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                    >
                      Scan
                    </button>
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="bk-title" className="block text-xs font-medium text-slate-700 mb-1">
                    Book Title
                  </label>
                  <input
                    id="bk-title"
                    type="text"
                    required
                    value={form.title}
                    onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                    placeholder="Enter book title"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-author" className="block text-xs font-medium text-slate-700 mb-1">
                    Author
                  </label>
                  <input
                    id="bk-author"
                    type="text"
                    required
                    value={form.author}
                    onChange={(e) => setForm((f) => ({ ...f, author: e.target.value }))}
                    placeholder="Author name"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-cat" className="block text-xs font-medium text-slate-700 mb-1">
                    Category
                  </label>
                  <input
                    id="bk-cat"
                    type="text"
                    required
                    value={form.category}
                    onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                    placeholder="Computer Science"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-total" className="block text-xs font-medium text-slate-700 mb-1">
                    Total Quantity
                  </label>
                  <input
                    id="bk-total"
                    type="number"
                    min={0}
                    max={10000}
                    required
                    value={form.totalQuantity}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((f) => ({
                        ...f,
                        totalQuantity: val,
                        availableQuantity: editingBook ? f.availableQuantity : val,
                      }));
                    }}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-avail" className="block text-xs font-medium text-slate-700 mb-1">
                    Available Quantity
                  </label>
                  <input
                    id="bk-avail"
                    type="number"
                    min={0}
                    max={Number(form.totalQuantity || 10000)}
                    required
                    value={form.availableQuantity}
                    onChange={(e) => setForm((f) => ({ ...f, availableQuantity: e.target.value }))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-fee" className="block text-xs font-medium text-slate-700 mb-1">
                    Borrowing Charge ({settings.currencyCode})
                  </label>
                  <input
                    id="bk-fee"
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={form.borrowingCharge}
                    onChange={(e) => setForm((f) => ({ ...f, borrowingCharge: e.target.value }))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-fine" className="block text-xs font-medium text-slate-700 mb-1">
                    Daily Overdue Fine ({settings.currencyCode})
                  </label>
                  <input
                    id="bk-fine"
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={form.dailyFineRate}
                    onChange={(e) => setForm((f) => ({ ...f, dailyFineRate: e.target.value }))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-days" className="block text-xs font-medium text-slate-700 mb-1">
                    Loan Duration (Days)
                  </label>
                  <input
                    id="bk-days"
                    type="number"
                    min={1}
                    max={180}
                    required
                    value={form.loanDurationDays}
                    onChange={(e) => setForm((f) => ({ ...f, loanDurationDays: e.target.value }))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-shelf" className="block text-xs font-medium text-slate-700 mb-1">
                    Shelf Location
                  </label>
                  <input
                    id="bk-shelf"
                    type="text"
                    value={form.shelfLocation}
                    onChange={(e) => setForm((f) => ({ ...f, shelfLocation: e.target.value }))}
                    placeholder="Rack A-12"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-isbn" className="block text-xs font-medium text-slate-700 mb-1">
                    ISBN
                  </label>
                  <input
                    id="bk-isbn"
                    type="text"
                    value={form.isbn}
                    onChange={(e) => setForm((f) => ({ ...f, isbn: e.target.value }))}
                    placeholder="978-0-13-110362-7"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="bk-pub" className="block text-xs font-medium text-slate-700 mb-1">
                    Publisher
                  </label>
                  <input
                    id="bk-pub"
                    type="text"
                    value={form.publisher}
                    onChange={(e) => setForm((f) => ({ ...f, publisher: e.target.value }))}
                    placeholder="Publisher name"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="bk-desc" className="block text-xs font-medium text-slate-700 mb-1">
                    Description
                  </label>
                  <textarea
                    id="bk-desc"
                    rows={2}
                    maxLength={800}
                    value={form.description}
                    onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                    placeholder="Short book summary or edition notes..."
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </div>

              {form.barcode.trim().length >= 2 && (
                <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-4">
                  <span className="text-xs text-slate-500">Generated barcode label preview</span>
                  <BarcodeDisplay value={form.barcode} height={36} width={1.4} />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap"
                >
                  {saving ? 'Saving...' : editingBook ? 'Save Changes' : 'Add Book'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteCandidate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-w-sm w-full bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Delete book?</h3>
            <p className="text-sm text-slate-600">
              Remove <strong>{deleteCandidate.title}</strong> ({deleteCandidate.bookCode}) from the catalog? Existing issue history records will be preserved.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteCandidate(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                className="px-4 py-2 text-sm font-medium text-white bg-red-700 hover:bg-red-800 rounded-lg"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      <CameraScannerModal
        open={scannerTarget !== null}
        title={scannerTarget === 'barcode' ? 'Scan Book Barcode' : 'Find Book by Barcode'}
        description="Point your camera at the book's ISBN or library barcode label."
        placeholder="e.g. 9780262046305"
        onScan={(code) => {
          if (scannerTarget === 'barcode') {
            setForm((f) => ({ ...f, barcode: code }));
          } else {
            setSearch(code);
          }
        }}
        onClose={() => setScannerTarget(null)}
      />
    </div>
  );
}
