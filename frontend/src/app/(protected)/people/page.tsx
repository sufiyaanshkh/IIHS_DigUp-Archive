import { PeopleDirectoryShell } from "@/components/faces/people-directory-shell";
import { requirePageSession } from "@/lib/server-session";

export default async function PeopleDirectoryPage() {
  const user = await requirePageSession(["SUPER_ADMIN", "ADMIN", "REVIEWER"]);
  return <PeopleDirectoryShell user={user} />;
}
