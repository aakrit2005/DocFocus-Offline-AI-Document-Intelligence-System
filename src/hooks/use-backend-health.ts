import { useQuery } from "@tanstack/react-query";
import { checkHealth, getApiUrl, type HealthResponse } from "@/lib/api";

export function useBackendHealth() {
  return useQuery<HealthResponse>({
    queryKey: ["health", typeof window === "undefined" ? "ssr" : getApiUrl()],
    queryFn: () => checkHealth(),
    refetchInterval: 20000,
    retry: false,
    enabled: typeof window !== "undefined",
  });
}
