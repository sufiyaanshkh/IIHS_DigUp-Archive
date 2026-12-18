import { DrivesShell } from "@/components/catalog/drives-shell";
import { requirePageSession } from "@/lib/server-session";

export default async function DrivesPage() {
  const session = await requirePageSession();
  return <DrivesShell user={session} />;
}
