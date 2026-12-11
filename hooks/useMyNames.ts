"use client";

// [fork] SPEC 12.49: the signed-in user's names, shown read-only in the profile.
import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import type { PersonNames } from "@/lib/people/names";

async function fetchMyNames(): Promise<PersonNames> {
  const response = await fetch("/api/user/names");
  if (!response.ok) throw new Error(`Failed to load names (${response.status})`);
  return response.json();
}

export function useMyNames(userId: string) {
  return useQuery({ queryKey: queryKeys.people.mine(userId), queryFn: fetchMyNames });
}
