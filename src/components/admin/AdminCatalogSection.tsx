import { useMemo, useState } from 'react';
import { Loader2, Pencil, Plus, ScanLine, Search, Trash2, X } from 'lucide-react';
import { collection, deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db, formatReadableError, handleFirestoreError, OperationType } from '../../lib/firebase';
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

interface LookupNotice {
  tone: 'loading' | 'success' | 'info' | 'warning';
  text: string;
  canIncrementCopy?: boolean;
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

function extractIsbnDigits(raw: string): string {
  return raw.replace(/[^0-9Xx]/g, '').toUpperCase();
}

function isLikelyIsbn(raw: string): boolean {
  const digits = extractIsbnDigits(raw);
  return /^[0-9]{9}[0-9X]$|^[0-9]{13}$/.test(digits);
}

function suggestBookCode(scannedBarcode: string, existingBooks: BookRecord[]): string {
  const clean = scannedBarcode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const suffix = clean.length >= 6 ? clean.slice(-6) : clean || Date.now().toString(36).toUpperCase().slice(-5);
  let candidate = `BK-${suffix}`;
  const used = new Set(existingBooks.map((b) => b.bookCode.toUpperCase()));
  let counter = 2;
  while (used.has(candidate.toUpperCase())) {
    candidate = `BK-${suffix}-${counter}`;
    counter += 1;
  }
  return candidate.slice(0, 40);
}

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
  const [scannerTarget, setScannerTarget] = useState<'search' | 'barcode' | 'quick_add' | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<BookRecord | null>(null);
  const [lookupNotice, setLookupNotice] = useState<LookupNotice | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const filteredBooks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.bookCode.toLowerCase().includes(q) ||
        b.barcode.toLowerCase().includes(q) ||
        b.category.toLowerCase().includes(q) ||
        (b.isbn || '').toLowerCase().includes(q)
    );
  }, [books, search]);

  const openAddModal = () => {
    setEditingBook(null);
    setLookupNotice(null);
    setForm(EMPTY_FORM(settings));
    setModalOpen(true);
  };

  const openEditModal = (book: BookRecord, notice: LookupNotice | null = null) => {
    setEditingBook(book);
    setLookupNotice(notice);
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

  const lookupBookByIsbn = async (rawCode: string, overwriteFilled = false) => {
    const isbn = extractIsbnDigits(rawCode);
    if (!isLikelyIsbn(isbn)) {
      setLookupNotice({
        tone: 'warning',
        text: 'Scanned barcode is not a 10- or 13-digit ISBN. Please enter the book details manually.',
      });
      return;
    }

    setLookingUp(true);
    setLookupNotice({
      tone: 'loading',
      text: `Looking up book details for ISBN ${isbn}...`,
    });

    try {
      const user = auth.currentUser;
      const token = user ? await user.getIdToken() : '';
      const resp = await fetch(`/api/books/lookup-isbn/${encodeURIComponent(isbn)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        setLookupNotice({
          tone: 'warning',
          text: 'Could not reach the book lookup service right now. Enter details manually and save.',
        });
        return;
      }
      const data = (await resp.json()) as {
        found?: boolean;
        source?: string;
        book?: {
          isbn?: string;
          title?: string;
          author?: string;
          publisher?: string;
          category?: string;
          description?: string;
        } | null;
      };
      if (data.found && data.book) {
        const fetched = data.book;
        setForm((f) => ({
          ...f,
          isbn: fetched.isbn || f.isbn || isbn,
          title: overwriteFilled || !f.title.trim() ? fetched.title || f.title : f.title,
          author: overwriteFilled || !f.author.trim() ? fetched.author || f.author : f.author,
          publisher: overwriteFilled || !f.publisher.trim() ? fetched.publisher || f.publisher : f.publisher,
          category:
            (overwriteFilled || !f.category.trim() || f.category === 'Computer Science') && fetched.category
              ? fetched.category
              : f.category,
          description: overwriteFilled || !f.description.trim() ? fetched.description || f.description : f.description,
        }));
        const sourceLabel = data.source === 'google_books' ? 'Google Books' : 'Open Library';
        setLookupNotice({
          tone: 'success',
          text: `Loaded details from ${sourceLabel}. Review fields, set quantity & shelf location, then save.`,
        });
      } else {
        setLookupNotice({
          tone: 'info',
          text: `No online match found for ISBN ${isbn}. Enter the book details manually and save.`,
        });
      }
    } catch {
      setLookupNotice({
        tone: 'warning',
        text: 'Online book lookup failed. Enter the book details manually and save.',
      });
    } finally {
      setLookingUp(false);
    }
  };

  const handleQuickAddBarcodeScan = (rawScanned: string) => {
    const cleanedBarcode = sanitizeIdSegment(rawScanned);
    const displayBarcode = cleanedBarcode || rawScanned.trim();
    const scannedDigits = extractIsbnDigits(rawScanned);

    const existing = books.find((b) => {
      if (b.barcode.trim().toLowerCase() === displayBarcode.toLowerCase()) return true;
      if (b.bookCode.trim().toLowerCase() === displayBarcode.toLowerCase()) return true;
      if (scannedDigits && scannedDigits.length >= 10) {
        const bookIsbnDigits = extractIsbnDigits(b.isbn || '');
        const bookBarcodeDigits = extractIsbnDigits(b.barcode || '');
        if (bookIsbnDigits === scannedDigits || bookBarcodeDigits === scannedDigits) return true;
      }
      return false;
    });

    if (existing) {
      openEditModal(existing, {
        tone: 'info',
        text: `This barcode already exists in the catalog (${existing.bookCode}). Click +1 Copy to add stock, or edit details below.`,
        canIncrementCopy: true,
      });
      return;
    }

    const base = EMPTY_FORM(settings);
    const isbnValue = isLikelyIsbn(rawScanned) ? scannedDigits : '';
    setEditingBook(null);
    setLookupNotice(null);
    setForm({
      ...base,
      bookCode: suggestBookCode(displayBarcode, books),
      barcode: displayBarcode,
      isbn: isbnValue,
    });
    setModalOpen(true);

    if (isbnValue) {
      void lookupBookByIsbn(isbnValue, true);
    } else {
      setLookupNotice({
        tone: 'info',
        text: `Barcode "${displayBarcode}" captured. Enter the book title, author, and quantity to add it.`,
      });
    }
  };

  const handleModalBarcodeScan = (rawScanned: string) => {
    const cleanedBarcode = sanitizeIdSegment(rawScanned) || rawScanned.trim();
    const isbnValue = isLikelyIsbn(rawScanned) ? extractIsbnDigits(rawScanned) : '';

    setForm((f) => ({
      ...f,
      barcode: cleanedBarcode,
      isbn: isbnValue || f.isbn,
      bookCode: !editingBook && !f.bookCode.trim() ? suggestBookCode(cleanedBarcode, books) : f.bookCode,
    }));

    if (!editingBook && isbnValue) {
      void lookupBookByIsbn(isbnValue, false);
    }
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
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setScannerTarget('quick_add')}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ScanLine className="w-4 h-4" />
            Scan to Add Book
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add New Book
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search book title, author, ID, or barcode..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
        </div>
        <button
          type="button"
          onClick={() => setScannerTarget('search')}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-xl transition-colors whitespace-nowrap shrink-0"
        >
          <ScanLine className="w-4 h-4" />
          Find by Barcode
        </button>
      </div>

      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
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
              {lookupNotice && (
                <div
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border text-xs ${
                    lookupNotice.tone === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : lookupNotice.tone === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-blue-50 border-blue-200 text-blue-800'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {lookupNotice.tone === 'loading' && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    )}
                    <span>{lookupNotice.text}</span>
                  </div>
                  {lookupNotice.canIncrementCopy && editingBook && (
                    <button
                      type="button"
                      onClick={() => {
                        setForm((f) => ({
                          ...f,
                          totalQuantity: String((Number(f.totalQuantity) || 0) + 1),
                          availableQuantity: String((Number(f.availableQuantity) || 0) + 1),
                        }));
                        setLookupNotice({
                          tone: 'success',
                          text: 'Added +1 copy to Total and Available quantity. Click Save Changes to update stock.',
                        });
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
                    >
                      +1 Copy
                    </button>
                  )}
                </div>
              )}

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
                  <div className="flex gap-2">
                    <input
                      id="bk-isbn"
                      type="text"
                      value={form.isbn}
                      onChange={(e) => setForm((f) => ({ ...f, isbn: e.target.value }))}
                      placeholder="978-0-13-110362-7"
                      className="flex-1 min-w-0 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      disabled={lookingUp || !(form.isbn.trim() || form.barcode.trim())}
                      onClick={() => void lookupBookByIsbn(form.isbn.trim() || form.barcode.trim(), true)}
                      className="px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                    >
                      {lookingUp ? 'Looking up...' : 'Auto-fill'}
                    </button>
                  </div>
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
        scanMode="barcode"
        title={
          scannerTarget === 'quick_add'
            ? 'Scan Book Barcode to Add'
            : scannerTarget === 'barcode'
            ? 'Scan Book Barcode'
            : 'Find Book by Barcode'
        }
        description={
          scannerTarget === 'quick_add'
            ? 'Hold the book ISBN barcode flat inside the frame to auto-fill its details.'
            : "Point your camera at the book's ISBN or library barcode label."
        }
        placeholder="e.g. 9780262046305"
        onScan={(code) => {
          if (scannerTarget === 'quick_add') {
            handleQuickAddBarcodeScan(code);
          } else if (scannerTarget === 'barcode') {
            handleModalBarcodeScan(code);
          } else {
            setSearch(code);
          }
        }}
        onClose={() => setScannerTarget(null)}
      />
    </div>
  );
}
