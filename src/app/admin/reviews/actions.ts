"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAdmin } from "@/lib/admin-guard";
import { notifyUser } from "@/lib/notify-user";
import { escapeHtml } from "@/lib/html";
import {
  groundAllowed,
  moderationBodySuffix,
  moderationStatementHtml,
  withPeriod,
} from "@/lib/moderation-statement";
import { existingContentReportId, recordModerationDecision } from "@/lib/moderation-log";

// reviews has no update/delete RLS policy at all (not even for the author),
// so this always goes through the service-role client. Soft-delete only —
// a review can be real evidence in a dispute, so it's hidden, not destroyed.
//
// Hiding a review is a moderation decision (DSA art. 17): its author gets the
// statement of reasons — even with e-mail notifications turned off — and the
// decision goes to the register.
export async function deleteReview(
  reviewId: string,
  reason: string,
  ground: string = "illegal_content",
  contentReportId: string | null = null
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };

  const hideReason = reason.trim();
  if (!hideReason) {
    return { error: "Napisz powód — autor opinii dostanie go w e-mailu." };
  }
  if (!groundAllowed("review_hidden", ground)) {
    return { error: "Wybierz podstawę decyzji." };
  }

  const admin = createAdminClient();
  const { data: review, error } = await admin
    .from("reviews")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", reviewId)
    // Only a visible one: a double click must not mail the author twice.
    .is("deleted_at", null)
    .select("id, reviewer_id, rating, comment, car_id, cars(brand, model)")
    .maybeSingle();
  if (error) {
    console.error("[reviews] could not hide a review", { reviewId, code: error.code, message: error.message });
    return { error: "Nie udało się ukryć opinii. Spróbuj ponownie." };
  }
  if (!review) {
    revalidatePath("/admin/reviews");
    return { error: "Ta opinia jest już ukryta — odśwież stronę." };
  }

  const car = review.cars as unknown as { brand: string; model: string } | null;
  const carName = car ? `${car.brand} ${car.model}` : null;
  const reportId = await existingContentReportId(contentReportId);
  await notifyUser({
    userId: review.reviewer_id,
    type: "review_hidden",
    alwaysEmail: true,
    subject: "Ukryliśmy Twoją opinię w GoMambo",
    body: `Ukryliśmy Twoją opinię (ocena ${review.rating}/5) o wynajmie ${carName ?? "auta"}. Powód: ${withPeriod(hideReason)}${moderationBodySuffix(ground)}`,
    emailHtml: `
      <p>Ukryliśmy Twoją opinię opublikowaną w GoMambo.</p>
      <ul>
        <li><strong>Opinia:</strong> ocena ${review.rating}/5${review.comment ? ` — „${escapeHtml(review.comment)}”` : ""}</li>
        <li><strong>Wynajem:</strong> ${escapeHtml(carName ?? "—")}</li>
      </ul>
      ${moderationStatementHtml({
        kind: "review_hidden",
        facts: hideReason,
        ground,
        automation: { kind: "human" },
        afterNotice: !!reportId,
      })}
    `,
    link: "/dashboard",
  });
  await recordModerationDecision({
    kind: "review_hidden",
    targetId: review.id,
    targetLabel: `Opinia ${review.rating}/5${carName ? ` o ${carName}` : ""}`,
    affectedUserId: review.reviewer_id,
    ground,
    facts: hideReason,
    automation: "human",
    contentReportId: reportId,
    decidedBy: guard.user.id,
  });

  revalidatePath("/admin/reviews");
  revalidatePath(`/auta/${review.car_id}`);
  revalidatePath("/admin/naruszenia");
  return { error: null };
}
