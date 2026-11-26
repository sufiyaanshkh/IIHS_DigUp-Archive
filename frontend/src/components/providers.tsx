"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { registerAuthQueryClient } from "@/lib/auth-api";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  if (typeof window !== "undefined") registerAuthQueryClient(queryClient);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
