import { collection, doc, getDoc, getDocs, limit, query, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';

const SAMPLE_BOOKS = [
  {
    id: 'bk-cs-101',
    bookCode: 'BK-CS101',
    barcode: '9780262046305',
    title: 'Introduction to Algorithms',
    author: 'Thomas H. Cormen, Charles E. Leiserson',
    category: 'Computer Science',
    isbn: '978-0262046305',
    publisher: 'MIT Press',
    shelfLocation: 'Rack A-12',
    description: 'Comprehensive textbook covering data structures, graph algorithms, dynamic programming, and computational complexity.',
    totalQuantity: 8,
    availableQuantity: 8,
    borrowingCharge: 30,
    dailyFineRate: 10,
    loanDurationDays: 14,
  },
  {
    id: 'bk-cs-102',
    bookCode: 'BK-CS102',
    barcode: '9780134685991',
    title: 'Effective Java',
    author: 'Joshua Bloch',
    category: 'Software Engineering',
    isbn: '978-0134685991',
    publisher: 'Addison-Wesley',
    shelfLocation: 'Rack A-15',
    description: 'Practical design patterns, concurrency guidelines, and best practices for modern Java development.',
    totalQuantity: 6,
    availableQuantity: 6,
    borrowingCharge: 25,
    dailyFineRate: 10,
    loanDurationDays: 14,
  },
  {
    id: 'bk-cs-103',
    bookCode: 'BK-CS103',
    barcode: '9781491950357',
    title: 'Designing Data-Intensive Applications',
    author: 'Martin Kleppmann',
    category: 'Computer Science',
    isbn: '978-1491950357',
    publisher: "O'Reilly Media",
    shelfLocation: 'Rack B-04',
    description: 'Core architecture of reliable, scalable, and maintainable distributed systems, replication, and stream processing.',
    totalQuantity: 5,
    availableQuantity: 5,
    borrowingCharge: 35,
    dailyFineRate: 15,
    loanDurationDays: 14,
  },
  {
    id: 'bk-cs-104',
    bookCode: 'BK-CS104',
    barcode: '9780132350884',
    title: 'Clean Code',
    author: 'Robert C. Martin',
    category: 'Software Engineering',
    isbn: '978-0132350884',
    publisher: 'Prentice Hall',
    shelfLocation: 'Rack A-18',
    description: 'Handbook of agile software craftsmanship covering readable naming, modular functions, and refactoring.',
    totalQuantity: 7,
    availableQuantity: 7,
    borrowingCharge: 20,
    dailyFineRate: 10,
    loanDurationDays: 14,
  },
  {
    id: 'bk-ec-201',
    bookCode: 'BK-EC201',
    barcode: '9780132129367',
    title: 'Digital Design and Computer Architecture',
    author: 'David Harris, Sarah Harris',
    category: 'Electronics',
    isbn: '978-0132129367',
    publisher: 'Morgan Kaufmann',
    shelfLocation: 'Rack C-07',
    description: 'Bridges digital logic gates, sequential circuits, and modern RISC processor architecture with HDL examples.',
    totalQuantity: 5,
    availableQuantity: 5,
    borrowingCharge: 25,
    dailyFineRate: 10,
    loanDurationDays: 21,
  },
  {
    id: 'bk-ma-301',
    bookCode: 'BK-MA301',
    barcode: '9780321982384',
    title: 'Linear Algebra and Its Applications',
    author: 'David C. Lay',
    category: 'Mathematics',
    isbn: '978-0321982384',
    publisher: 'Pearson',
    shelfLocation: 'Rack D-02',
    description: 'Clear geometric and computational foundation in matrices, eigenvalues, vector spaces, and orthogonality.',
    totalQuantity: 10,
    availableQuantity: 10,
    borrowingCharge: 15,
    dailyFineRate: 5,
    loanDurationDays: 21,
  },
  {
    id: 'bk-db-401',
    bookCode: 'BK-DB401',
    barcode: '9780078022159',
    title: 'Database System Concepts',
    author: 'Abraham Silberschatz, Henry F. Korth',
    category: 'Information Science',
    isbn: '978-0078022159',
    publisher: 'McGraw-Hill',
    shelfLocation: 'Rack B-09',
    description: 'Standard curriculum reference on relational modeling, SQL, indexing, transactions, and recovery.',
    totalQuantity: 6,
    availableQuantity: 6,
    borrowingCharge: 30,
    dailyFineRate: 10,
    loanDurationDays: 14,
  },
  {
    id: 'bk-ph-501',
    bookCode: 'BK-PH501',
    barcode: '9781118230725',
    title: 'Fundamentals of Physics',
    author: 'David Halliday, Robert Resnick',
    category: 'Physics',
    isbn: '978-1118230725',
    publisher: 'Wiley',
    shelfLocation: 'Rack E-01',
    description: 'Foundational mechanics, thermodynamics, electromagnetism, and optics with worked engineering problems.',
    totalQuantity: 9,
    availableQuantity: 9,
    borrowingCharge: 20,
    dailyFineRate: 5,
    loanDurationDays: 21,
  },
];

export async function seedSampleCatalog(): Promise<{ added: number; skipped: boolean }> {
  try {
    const existingBooks = await getDocs(query(collection(db, 'books'), limit(1)));
    const batch = writeBatch(db);
    let added = 0;

    const settingsRef = doc(db, 'librarySettings', 'config');
    const settingsSnap = await getDoc(settingsRef);
    if (!settingsSnap.exists()) {
      batch.set(settingsRef, {
        libraryName: 'University Central Library',
        paymentReceiverId: 'library.fees@upi',
        paymentPayeeName: 'University Central Library',
        currencyCode: 'INR',
        defaultLoanDays: 14,
        defaultDailyFine: 10,
        updatedAt: serverTimestamp(),
      });
    }

    if (!existingBooks.empty) {
      if (!settingsSnap.exists()) {
        await batch.commit();
      }
      return { added: 0, skipped: true };
    }

    for (const book of SAMPLE_BOOKS) {
      const ref = doc(db, 'books', book.id);
      batch.set(ref, {
        bookCode: book.bookCode,
        barcode: book.barcode,
        title: book.title,
        author: book.author,
        category: book.category,
        isbn: book.isbn,
        publisher: book.publisher,
        shelfLocation: book.shelfLocation,
        description: book.description,
        totalQuantity: book.totalQuantity,
        availableQuantity: book.availableQuantity,
        borrowingCharge: book.borrowingCharge,
        dailyFineRate: book.dailyFineRate,
        loanDurationDays: book.loanDurationDays,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      added += 1;
    }

    await batch.commit();
    return { added, skipped: false };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'books');
  }
}

export async function ensureDefaultSettings(): Promise<void> {
  try {
    const ref = doc(db, 'librarySettings', 'config');
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const batch = writeBatch(db);
      batch.set(ref, {
        libraryName: 'University Central Library',
        paymentReceiverId: 'library.fees@upi',
        paymentPayeeName: 'University Central Library',
        currencyCode: 'INR',
        defaultLoanDays: 14,
        defaultDailyFine: 10,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'librarySettings/config');
  }
}
