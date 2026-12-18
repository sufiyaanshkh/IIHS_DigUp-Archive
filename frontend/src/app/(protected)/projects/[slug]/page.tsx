import { ProjectDetailShell } from "@/components/catalog/project-detail-shell";
import { requirePageSession } from "@/lib/server-session";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const session = await requirePageSession();
  const { slug } = await params;
  return <ProjectDetailShell user={session} slug={decodeURIComponent(slug)} />;
}
