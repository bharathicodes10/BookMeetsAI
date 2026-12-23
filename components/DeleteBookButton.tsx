"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteBook } from "@/lib/actions/book.action";

type Props = {
  bookId: string;
  title: string;
  disabled?: boolean;
};

const DeleteBookButton = ({ bookId, title, disabled }: Props) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const router = useRouter();

  const handleDelete = async () => {
    const confirmed = window.confirm(
      `Delete "${title}"?\n\nThis permanently removes the book, its file and all saved chats about it. This can't be undone.`,
    );
    if (!confirmed) return;

    setIsDeleting(true);
    try {
      const result = await deleteBook(bookId);
      if (!result.success) {
        throw new Error(result.error ?? "Failed to delete book.");
      }
      toast.success(`Deleted "${title}".`);
      // Replace, so the browser's Back button can't return to the deleted book.
      router.replace("/");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to delete book.",
      );
      setIsDeleting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={disabled || isDeleting}
      title={disabled ? "End the conversation to delete this book" : undefined}
      className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Trash2 size={16} />
      {isDeleting ? "Deleting..." : "Delete book"}
    </button>
  );
};

export default DeleteBookButton;
