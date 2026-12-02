import { useQuery } from "@tanstack/react-query";
import { apiUrl } from "@/lib/api-base";
import { getNativeSessionHeaders } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { useIsOwner } from "@/lib/owner";

/**
 * GTA 6 tab (early access). Visible to the owner and to Discord accounts the
 * admin unlocked. The server decides; any error keeps the tab hidden.
 */
export function useGta6Access(): boolean {
  const isOwner = useIsOwner();
  const { isAuthenticated, user } = useAuth();
  const { data } = useQuery<boolean>({
    queryKey: ["/api/gta6/access", user?.discordId ?? null],
    enabled: !isOwner && isAuthenticated,
    staleTime: 0,
    refetchInterval: 5000,
    retry: 1,
    queryFn: async () => {
      const res = await fetch(apiUrl("/api/gta6/access"), { headers: getNativeSessionHeaders() });
      if (!res.ok) return false;
      return ((await res.json()) as { allowed?: unknown }).allowed === true;
    },
  });
  return isOwner || data === true;
}
