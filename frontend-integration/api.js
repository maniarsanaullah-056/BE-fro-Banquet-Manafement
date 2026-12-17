/**
 * Copy into src/services/api.js in the React project.
 * With the documented Vite proxy, all calls use the frontend origin.
 */
export async function api(path, { method = 'GET', data, signal } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    credentials: 'include',
    ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  const result = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok || !result) {
    const error = new Error(result?.error || 'The Banquet API is unavailable. Check the backend server and Vite proxy.');
    error.status = response.status;
    error.fields = result?.fields || [];
    throw error;
  }
  return result;
}
