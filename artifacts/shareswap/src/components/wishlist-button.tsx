import { BookmarkCheck, BookmarkPlus } from "lucide-react";
import { Button } from "@/components/ui/button";

/** "Add to Wishlist" on an item; once the item is on the person's wishlist it becomes a disabled "On your wishlist". */
export function WishlistButton({ onWishlist, pending, onAdd }: { onWishlist: boolean; pending: boolean; onAdd: () => void }) {
  if (onWishlist) {
    return (
      <Button disabled variant="outline" className="w-full border-teal-300 text-teal-700" data-testid="on-wishlist">
        <BookmarkCheck className="h-4 w-4 mr-2" />
        On your wishlist
      </Button>
    );
  }
  return (
    <Button onClick={onAdd} disabled={pending} variant="outline" className="w-full border-teal-300 text-teal-700 hover:bg-teal-50" data-testid="add-to-wishlist">
      <BookmarkPlus className="h-4 w-4 mr-2" />
      Add to Wishlist
    </Button>
  );
}
