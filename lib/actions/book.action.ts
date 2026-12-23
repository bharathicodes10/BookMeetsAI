'use server';
import { connectToDatabase } from "@/database/mongoose";
import { CreateBook, TextSegment } from "@/types";
import { escapeRegex, generateSlug, serializeData } from "../utils";
import Book from "@/database/models/book.model";
import BookSegment from "@/database/models/bookSegment.model";
import Chat from "@/database/models/Chat";
import  mongoose  from "mongoose";
import { auth } from "@clerk/nextjs/server";
import { del } from "@vercel/blob";
import { revalidatePath } from "next/cache";
import { getPlanLimits } from "@/lib/subscription.server";


//import Book from "@/database/models/book.model";

export const getAllBooks = async (search?: string) => {
    try {
        await connectToDatabase();

        let query = {};

        if (search) {
            const escapedSearch = escapeRegex(search);
            const regex = new RegExp(escapedSearch, 'i');
            query = {
                $or: [
                    { title: { $regex: regex } },
                    { author: { $regex: regex } },
                ]
            };
        }

        const books = await Book.find(query).sort({ createdAt: -1 }).lean();

        return {
            success: true,
            data: serializeData(books)
        }
    } catch (e) {
        console.error('Error connecting to database', e);
        return {
            success: false, error: e
        }
    }
}

export const checkBookExists=async(title:string)=>{
    try{
        await connectToDatabase();
        const slug=generateSlug(title);
        const existingBook=await Book.findOne({slug}).lean();
        return{
            exists:!!existingBook,
            data:existingBook? serializeData(existingBook):null
        }
    } catch(e){
        console.error("error checking book exists",e);
        return{
            exists:false,
            error:e
        }
    }
}

const getBookLimitError = async (userId: string) => {
  const { maxBooks } = await getPlanLimits();
  const bookCount = await Book.countDocuments({ clerkId: userId });
  return bookCount >= maxBooks
    ? `You've reached your limit of ${maxBooks} books. Delete one to upload another.`
    : null;
};

// Lets the upload form stop before it uploads any files. createBook checks again.
export const checkBookLimit = async () => {
  try {
    const { userId } = await auth();
    if (!userId) {
      return { allowed: false, error: "Please sign in to upload a book." };
    }
    await connectToDatabase();
    const error = await getBookLimitError(userId);
    return { allowed: !error, error };
  } catch (e) {
    console.error("Error checking book limit:", e);
    return { allowed: false, error: "Couldn't check your book limit. Please try again." };
  }
};

export const createBook = async (bookData: CreateBook) => {
  try {
    // The owner comes from the session, so the limit can't be avoided with another ID.
    const { userId } = await auth();
    if (!userId) {
      return { success: false, error: "Please sign in to upload a book." };
    }
    await connectToDatabase();
    const slug = generateSlug(bookData.title);
    const existingBook = await Book.findOne({ slug });
    if (existingBook) {
      return {
        success: false,
        data: serializeData(existingBook),
        error:
          "A book with this title already exists. Please choose a different title.",
        alreadyExists: true,
      };
    }
    const limitError = await getBookLimitError(userId);
    if (limitError) {
      return { success: false, error: limitError };
    }
    const book = await Book.create({ ...bookData, clerkId: userId, slug, totalSegments: 0 });
    return { success: true, data: serializeData(book) };
    // const response = await fetch("/api/books", {
    //     method: "POST",
    //     headers: {
    //         "Content-Type": "application/json"
    //     },
    //     body: JSON.stringify(bookData)
    // });
    // const result = await response.json();
    // return { success: true, data: result };
  } catch (e) {
    console.error("Error creating book:", e);
    // throw e;
    return {
      success: false,
      error: e instanceof Error ? e.message : "Unknown error",
    };
  }
};

// Called once per batch, so totalSegments is incremented rather than overwritten.
export const saveBookSegments = async (
  bookId: string,
  clerkId: string,
  segments: TextSegment[],
) => {
  try {
    await connectToDatabase();
    const segmentstoInsert = segments.map(
      ({ text, segmentIndex, pageNumber, wordCount }) => ({
        clerkId,
        bookId,
        content: text,
        segmentIndex,
        pageNumber,
        wordCount,
      }),
    );
    await BookSegment.insertMany(segmentstoInsert);
    await Book.findByIdAndUpdate(bookId, { $inc: { totalSegments: segments.length } });
    console.log(`Saved ${segments.length} segments for book ${bookId}`);
    return {
      success: true,
      data: {
        segmentsCreated: segments.length,
      },
    };
   
  } catch (e) {
    console.error("Error saving book segments:", e);
    await BookSegment.deleteMany({ bookId });
    await Book.findByIdAndDelete(bookId);
    console.log(
      "Deleted book segments and books due to failure of saving segments",
    );
    return {
      success: false,
      error: e instanceof Error ? e.message : "Unknown error",
    };
  }
};

// Permanently removes a book, its text, its chats and its files. Also used to clean up
// after a failed upload. Server Actions can be called directly, so the owner is taken
// from the session rather than from an argument.
export const deleteBook = async (bookId: string) => {
  try {
    const { userId } = await auth();
    if (!userId) {
      return { success: false, error: "Unauthorized" };
    }

    await connectToDatabase();
    const book = await Book.findOne({ _id: bookId, clerkId: userId });
    if (!book) {
      return { success: false, error: "Book not found" };
    }

    // The book record goes last, so a failure here can be retried.
    await BookSegment.deleteMany({ bookId });
    await Chat.deleteMany({ bookId });
    await Book.findByIdAndDelete(bookId);

    // The book is already gone at this point, so a storage failure shouldn't report
    // the delete as failed. The worst case is a leftover file.
    const files = [book.fileURL, book.coverURL].filter(Boolean);
    if (files.length > 0) {
      await del(files, { token: process.env.bookmind_READ_WRITE_TOKEN }).catch((e) =>
        console.error("Error deleting book files:", e),
      );
    }

    // Clears cached pages, so the library stops listing this book.
    revalidatePath("/");
    return { success: true };
  } catch (e) {
    console.error("Error deleting book:", e);
    return {
      success: false,
      error: e instanceof Error ? e.message : "Unknown error",
    };
  }
};

export const getBooks = async (clerkId: string) => {
  try {
    await connectToDatabase();
    const books = await Book.find({ clerkId });
    return { success: true, data: books.map(serializeData) };
  } catch (e) {
    console.error("Error fetching books:", e);
    return {
      success: false,
      error: e instanceof Error ? e.message : "Unknown error",
    };
  }
};

export const getBookBySlug = async (slug: string) => {
    try {
        await connectToDatabase();

        const book = await Book.findOne({ slug }).lean();
        console.log("searching slug:",slug)
        console.log("found book",book)

        if (!book) {
            return { success: false, error: 'Book not found' };
        }

        return {
            success: true,
            data: serializeData(book)
        }
    } catch (e) {
        console.error('Error fetching book by slug', e);
        return {
            success: false, error: e
        }
    }
}

// Searches book segments using MongoDB text search with regex fallback
export const searchBookSegments = async (bookId: string, query: string, limit: number = 5) => {
    try {
        await connectToDatabase();

        console.log(`Searching for: "${query}" in book ${bookId}`);

        const bookObjectId = new mongoose.Types.ObjectId(bookId);

        // Try MongoDB text search first (requires text index)
        let segments: Record<string, unknown>[] = [];
        try {
            segments = await BookSegment.find({
                bookId: bookObjectId,
                $text: { $search: query },
            })
                .select('_id bookId content segmentIndex pageNumber wordCount')
                .sort({ score: { $meta: 'textScore' } })
                .limit(limit)
                .lean();
        } catch {
            // Text index may not exist — fall through to regex fallback
            segments = [];
        }

        // Fallback: regex search matching ANY keyword
        if (segments.length === 0) {
            const keywords = query.split(/\s+/).filter((k) => k.length > 2);
            const pattern = keywords.map(escapeRegex).join('|');

            segments = await BookSegment.find({
                bookId: bookObjectId,
                content: { $regex: pattern, $options: 'i' },
            })
                .select('_id bookId content segmentIndex pageNumber wordCount')
                .sort({ segmentIndex: 1 })
                .limit(limit)
                .lean();
        }

        console.log(`Search complete. Found ${segments.length} results`);

        return {
            success: true,
            data: serializeData(segments),
        };
    } catch (error) {
        console.error('Error searching segments:', error);
        return {
            success: false,
            error: (error as Error).message,
            data: [],
        };
    }
};