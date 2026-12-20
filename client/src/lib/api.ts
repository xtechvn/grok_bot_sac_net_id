export async function api<T>(
  url: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || "Có lỗi xảy ra.");
  }
  return data as T;
}

export function mediaSrc(path: string): string {
  if (!path) return "";
  if (path.startsWith("http")) return path;
  return path;
}
