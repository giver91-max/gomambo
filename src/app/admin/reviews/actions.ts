"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAdmin } from "@/lib/admin-guard";

// reviews has no update/delete RLS policy at all (not even for the author),
// so this always goes through the service-role client. Soft-delete only —
// a review can be real evidence in a dispute, so it's hidden, not destroyed.
export async function deleteReview(reviewId: string): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };

  const admin = createAdminClient();
  const { error } = await admin
    .from("reviews")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", reviewId);
  if (error) {
    return { error: error.message };
  }

  revalidatePath("/admin/reviews");
  return { error: null };
}
