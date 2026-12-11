"use client";

// [fork] SPEC 12.50: what keeps the signed-in user's account from being deleted.
import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import type { RemovalBlockers } from "@/lib/people/removal-types";

async function fetchRemovalBlockers(): Promise<RemovalBlockers> {
  const response = await fetch("/api/user/removal-blockers");
  if (!response.ok) throw new Error(`Failed to load removal blockers (${response.status})`);
  return response.json();
}

export function useRemovalBlockers(userId: string) {
  return useQuery({
    queryKey: queryKeys.people.removalBlockers(userId),
    queryFn: fetchRemovalBlockers,
    enabled: userId.length > 0,
  });
}
