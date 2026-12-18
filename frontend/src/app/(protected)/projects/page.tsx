import { ProjectsShell } from "@/components/catalog/projects-shell";
import { requirePageSession } from "@/lib/server-session";

export default async function ProjectsPage() {
  const session = await requirePageSession();
  return <ProjectsShell user={session} />;
}
