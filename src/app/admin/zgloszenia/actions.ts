"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAdmin } from "@/lib/admin-guard";

export async function resolveDamageReport(
  reportId: string,
  note: string
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };

  const admin = createAdminClient();
  const trimmed = note.trim();

  const { error } = await admin
    .from("damage_reports")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("id", reportId)
    .eq("status", "open");

  if (error) {
    return { error: error.message };
  }

  // Separate table so the people the note is about can't read it (0039).
  if (trimmed) {
    const { error: noteError } = await admin
      .from("damage_report_notes")
      .upsert({ report_id: reportId, note: trimmed });
    if (noteError) {
      return { error: noteError.message };
    }
  }

  revalidatePath("/admin/zgloszenia");
  return { error: null };
}
