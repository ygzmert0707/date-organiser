const redirectStatuses = new Set([301, 302, 303, 307, 308]);

/** Sites Workers support manual redirects. Never forward credentials to a redirect target. */
export async function fetchWithoutRedirect(
  input: RequestInfo | URL,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const response = await fetcher(input, { ...init, redirect: 'manual' });
  if (response.type === 'opaqueredirect' || redirectStatuses.has(response.status)) {
    void response.body?.cancel().catch(() => undefined);
    throw new TypeError('Unexpected upstream redirect');
  }
  return response;
}
