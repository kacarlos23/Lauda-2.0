const NETWORK_ERROR_CODES = new Set([
  "ERR_NETWORK",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ERR_INTERNET_DISCONNECTED",
]);

export function readNavigatorOnline(): boolean {
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine;
  }
  return true;
}

export function isNetworkError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    isAxiosError?: unknown;
    response?: { status?: number };
    request?: unknown;
  };

  if (candidate.response && typeof candidate.response.status === "number") {
    return candidate.response.status >= 502 && candidate.response.status <= 504;
  }

  if (typeof candidate.code === "string" && NETWORK_ERROR_CODES.has(candidate.code)) {
    return true;
  }

  if (candidate.isAxiosError && !candidate.response) {
    return true;
  }

  const message = typeof candidate.message === "string" ? candidate.message.toLowerCase() : "";
  if (
    message.includes("network error") ||
    message.includes("failed to fetch") ||
    message.includes("network request failed") ||
    message.includes("timeout") ||
    message.includes("offline")
  ) {
    return true;
  }

  return false;
}

export function isTransientSyncError(error: unknown): boolean {
  if (isNetworkError(error)) return true;
  if (!error || typeof error !== "object") return false;
  const status = (error as { response?: { status?: number } }).response?.status;
  return typeof status === "number" && (status >= 500 || status === 429 || status === 408);
}

export function isDefinitiveAuthError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { response?: { status?: number } }).response?.status;
  return status === 401 || status === 403;
}

export function subscribeConnectivity(onChange: (online: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {};
  }

  const handleOnline = () => onChange(true);
  const handleOffline = () => onChange(false);

  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);

  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
  };
}
