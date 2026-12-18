import { FaceReviewPanel } from "@/components/faces/face-review-panel";
import { requirePageSession } from "@/lib/server-session";

export default async function FaceReviewPage() {
  await requirePageSession(["SUPER_ADMIN", "ADMIN", "REVIEWER"]);
  return <FaceReviewPanel />;
}
