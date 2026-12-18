import { ExploreShell } from "@/components/catalog/explore-shell";
import { requirePageSession } from "@/lib/server-session";

export default async function ExplorePage() {
  const session = await requirePageSession();
  return <ExploreShell user={session} />;
}
