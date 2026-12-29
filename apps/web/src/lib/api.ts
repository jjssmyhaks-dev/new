export function getAuthToken(): string {
  if (typeof window === "undefined") return "demo-token";
  return localStorage.getItem("kp_token") || "demo-token";
}

export function setAuthToken(token: string) {
  if (typeof window !== "undefined") {
    localStorage.setItem("kp_token", token);
  }
}

export function formatInr(paise: number): string {
  const rupees = Math.round(paise / 100);
  return `₹${rupees.toLocaleString("en-IN")}`;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${getAuthToken()}`);
  }
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    let errBody: { code?: string; message?: string; details?: unknown } = {};
    try {
      errBody = await res.json();
    } catch {
      // ignore
    }
    const err = new Error(errBody.message || `API Error ${res.status}`) as Error & {
      status?: number;
      code?: string;
      details?: unknown;
    };
    err.status = res.status;
    err.code = errBody.code;
    err.details = errBody.details;
    throw err;
  }

  return (await res.json()) as T;
}
