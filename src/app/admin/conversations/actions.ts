"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAdmin } from "@/lib/admin-guard";

// messages has no delete RLS at all (only select/insert/update, all
// participant-scoped) — soft-delete via the service-role client, same
// reasoning as reviews and admin_chat_messages.
export async function deleteConversationMessage(
  conversationId: string,
  messageId: string
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };

  const admin = createAdminClient();
  const { error } = await admin
    .from("messages")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", messageId);
  if (error) {
    return { error: error.message };
  }

  revalidatePath(`/admin/conversations/${conversationId}`);
  revalidatePath("/admin/conversations");
  return { error: null };
}
