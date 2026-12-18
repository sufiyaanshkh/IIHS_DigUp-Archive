import { PersonGalleryShell } from "@/components/archive/person-gallery-shell";
import { requirePageSession } from "@/lib/server-session";

export default async function PersonGalleryPage({ params }: { params: Promise<{ personId: string }> }) {
  const [user, { personId }] = await Promise.all([
    requirePageSession(["SUPER_ADMIN", "ADMIN", "REVIEWER"]),
    params,
  ]);
  return <PersonGalleryShell user={user} personId={personId} />;
}
