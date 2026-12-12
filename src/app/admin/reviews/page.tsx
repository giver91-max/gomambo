import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent } from "@/components/ui/card";
import { BackButton } from "@/components/back-button";
import { formatDateTimePl } from "@/lib/calendar";
import { isUuid } from "@/lib/content-report-rules";
import { DeleteReviewButton } from "./delete-review-button";

// The admin's session reads every review (is_admin() in
// reviews_select_visible_or_author, 0054) and every profile; only the
// moderation write needs the service-role client. ?id= and ?zgloszenie= come
// from a report in /admin/naruszenia: the one review, and the report the
// decision follows.
export default async function AdminReviewsPage({
  searchParams,
}: {
  searchParams: { id?: string; zgloszenie?: string };
}) {
  const reviewIdFilter = searchParams.id && isUuid(searchParams.id) ? searchParams.id : null;
  const reportId = searchParams.zgloszenie && isUuid(searchParams.zgloszenie) ? searchParams.zgloszenie : null;
  const supabase = await createClient();

  let query = supabase
    .from("reviews")
    .select(
      `id, rating, comment, created_at,
       cars(brand, model),
       reviewer:profiles!reviews_reviewer_id_fkey(full_name),
       reviewee:profiles!reviews_reviewee_id_fkey(full_name)`
    )
    .is("deleted_at", null);
  if (reviewIdFilter) query = query.eq("id", reviewIdFilter);
  const { data: rawReviews } = await query.order("created_at", { ascending: false }).limit(200);

  const reviews = (rawReviews ?? []) as unknown as {
    id: string;
    rating: number;
    comment: string | null;
    created_at: string;
    cars: { brand: string; model: string } | null;
    reviewer: { full_name: string } | null;
    reviewee: { full_name: string } | null;
  }[];

  return (
    <div className="space-y-6">
      <BackButton />
      <h1 className="text-2xl font-bold">Recenzje</h1>

      {reviewIdFilter && (
        <p className="text-sm text-muted-foreground">
          Opinia ze zgłoszenia naruszenia ·{" "}
          <Link href="/admin/reviews" className="text-primary hover:underline">
            ← wszystkie opinie
          </Link>
        </p>
      )}

      {reviews.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">
            {reviewIdFilter ? "Ta opinia jest już ukryta albo nie istnieje." : "Brak recenzji."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {reviews.map((review) => (
            <Card key={review.id}>
              <CardContent className="space-y-2 py-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">
                    {"★".repeat(review.rating)}
                    {"☆".repeat(5 - review.rating)} — {review.reviewer?.full_name ?? "?"} →{" "}
                    {review.reviewee?.full_name ?? "?"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTimePl(review.created_at)}
                  </p>
                </div>
                {review.cars && (
                  <p className="text-xs text-muted-foreground">
                    {review.cars.brand} {review.cars.model}
                  </p>
                )}
                {review.comment && <p className="text-sm">{review.comment}</p>}
                <DeleteReviewButton reviewId={review.id} contentReportId={reportId} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
