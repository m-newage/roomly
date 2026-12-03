const API_BASE = '/api';

// Microsoft sign-in uses an HttpOnly session cookie the page cannot read. The API also sets a readable
// `roomly_csrf` cookie, and every state-changing request must echo it in X-CSRF-Token.
function csrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  const m = document.cookie.match(/(?:^|;\s*)roomly_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function clearCsrfCookie() {
  if (typeof document !== 'undefined') document.cookie = 'roomly_csrf=; Max-Age=0; path=/';
}

function isStateChanging(method?: string): boolean {
  return !['GET', 'HEAD', 'OPTIONS'].includes((method || 'GET').toUpperCase());
}

function getAuthHeaders(method?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = sessionStorage.getItem('smartbook_token');
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const csrf = csrfToken();
  if (csrf && isStateChanging(method)) headers['X-CSRF-Token'] = csrf;
  return headers;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = getAuthHeaders(options?.method);
  // Either a bearer token (password login) or a cookie session (Microsoft login) counts as "was signed in".
  const hadToken = 'Authorization' in headers || csrfToken() !== null;
  const res = await fetch(`${API_BASE}${path}`, {
    headers,
    credentials: 'same-origin',
    ...options,
  });
  if (res.status === 401 && hadToken) {
    // Only clear stored token if this request actually sent one
    // (prevents wiping a freshly stored token from unrelated 401 responses)
    sessionStorage.removeItem('smartbook_token');
    sessionStorage.removeItem('smartbook_auth');
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('roomly:unauthorized'));
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `Request failed: ${res.status}`);
  }
  if (res.status === 204) return null as T;
  const text = await res.text();
  if (!text) return null as T;
  return JSON.parse(text) as T;
}

function notifyUnauthorized(status: number, hadToken: boolean) {
  if (status === 401 && hadToken) {
    sessionStorage.removeItem('smartbook_token');
    sessionStorage.removeItem('smartbook_auth');
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('roomly:unauthorized'));
  }
}

// ─── Auth ────────────────────────────────────────────────
export const authApi = {
  login: (domainId: string, password: string) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ domainId, password }) }),
  me: () =>
    request('/auth/me'),
  providers: () => request<{ microsoft: boolean; password: boolean }>('/auth/providers'),
  // Plain fetch, not request(): a 401 here (session already gone) must not trigger another sign-out.
  logout: async () => {
    const csrf = csrfToken();
    await fetch(`${API_BASE}/auth/logout`, {
      method: 'POST', credentials: 'same-origin', headers: csrf ? { 'X-CSRF-Token': csrf } : {},
    });
  },
  forgotPassword: (identifier: string) =>
    request('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ identifier }) }),
  resetPassword: (token: string, newPassword: string) =>
    request('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword }) }),
  updateProfile: (data: Partial<{ companyId: string; departmentId: string; designationId: string }>) =>
    request('/auth/profile', { method: 'PUT', body: JSON.stringify(data) }),
  updateEmail: (email: string) =>
    request('/auth/email', { method: 'PUT', body: JSON.stringify({ email }) }),
};

// ─── Rooms ───────────────────────────────────────────────
export const roomsApi = {
  getAll: () => request<any[]>('/rooms'),
  getById: (id: string) => request<any>(`/rooms/${encodeURIComponent(id)}`),
  create: (room: any) =>
    request('/rooms', { method: 'POST', body: JSON.stringify(room) }),
  update: (id: string, room: any) =>
    request(`/rooms/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(room) }),
  delete: (id: string) =>
    request(`/rooms/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Bookings ────────────────────────────────────────────
export const bookingsApi = {
  getAll: (params?: { userId?: string; roomId?: string; date?: string }) => {
    const qs = new URLSearchParams();
    if (params?.userId) qs.set('userId', params.userId);
    if (params?.roomId) qs.set('roomId', params.roomId);
    if (params?.date) qs.set('date', params.date);
    const q = qs.toString();
    return request<any[]>(`/bookings${q ? `?${q}` : ''}`);
  },
  getById: (id: string) => request<any>(`/bookings/${encodeURIComponent(id)}`),
  create: (booking: any, deferEmail?: boolean) => {
    const url = deferEmail ? '/bookings?deferEmail=1' : '/bookings';
    return request(url, { method: 'POST', body: JSON.stringify(booking) });
  },
  sendConfirmation: (id: string, series?: boolean) =>
    request(`/bookings/${encodeURIComponent(id)}/send-confirmation${series ? '?series=true' : ''}`, { method: 'POST' }),
  update: (id: string, updates: any) =>
    request(`/bookings/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(updates) }),
  updateStatus: (id: string, status: string, cancellationReason?: string) =>
    request(`/bookings/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status, cancellationReason }) }),
  updateITStatus: (id: string, status: string, generatedLink: string | undefined, meetingNumber: string | undefined, meetingPassword: string | undefined) =>
    request(`/bookings/${encodeURIComponent(id)}/it-status`, { method: 'PATCH', body: JSON.stringify({ status, generatedLink, meetingNumber, meetingPassword }) }),
  archiveIT: (id: string, archived: boolean) =>
    request(`/bookings/${encodeURIComponent(id)}/it-archive`, { method: 'PATCH', body: JSON.stringify({ archived }) }),
  cancelSeries: (recurrenceId: string, fromNow?: boolean, cancellationReason?: string) =>
    request<{ cancelled: number; ids: string[] }>(`/bookings/series/${encodeURIComponent(recurrenceId)}/cancel`, { method: 'PATCH', body: JSON.stringify({ fromNow: fromNow ?? false, cancellationReason }) }),
  checkConflict: (roomId: string, startTime: string, endTime: string, excludeBookingId?: string) => {
    const qs = new URLSearchParams({ roomId, startTime, endTime });
    if (excludeBookingId) qs.set('excludeBookingId', excludeBookingId);
    return request<{ hasConflict: boolean }>(`/bookings/conflicts/check?${qs.toString()}`);
  },
};

export interface BulkUserRow { name: string; domainId: string; email: string; role?: string; password?: string; company?: string; department?: string; designation?: string }
export interface BulkUserResult {
  created: { row: number; domainId: string; name: string; inviteSent: boolean; tempPassword: string | null }[];
  errors: { row: number; domainId: string; error: string }[];
}

// ─── Users ───────────────────────────────────────────────
export const usersApi = {
  getAll: () => request<any[]>('/users'),
  getById: (id: string) => request<any>(`/users/${encodeURIComponent(id)}`),
  create: (user: any) =>
    request('/users', { method: 'POST', body: JSON.stringify(user) }),
  bulkCreate: (users: BulkUserRow[], sendInvite = true) =>
    request<BulkUserResult>('/users/bulk', { method: 'POST', body: JSON.stringify({ users, sendInvite }) }),
  update: (id: string, user: any) =>
    request(`/users/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(user) }),
  delete: (id: string) =>
    request(`/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  resetPassword: (id: string, newPassword: string) =>
    request(`/users/${encodeURIComponent(id)}/reset-password`, { method: 'PUT', body: JSON.stringify({ newPassword }) }),
  updateEmail: (id: string, email: string) =>
    request(`/users/${encodeURIComponent(id)}/email`, { method: 'PATCH', body: JSON.stringify({ email }) }),
};

// ─── Companies ───────────────────────────────────────────
export const companiesApi = {
  getAll: () => request<any[]>('/companies'),
  create: (company: any) =>
    request('/companies', { method: 'POST', body: JSON.stringify(company) }),
  update: (id: string, company: any) =>
    request(`/companies/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(company) }),
  delete: (id: string) =>
    request(`/companies/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Departments ─────────────────────────────────────────
export const departmentsApi = {
  getAll: (companyId?: string) => {
    const q = companyId ? `?companyId=${encodeURIComponent(companyId)}` : '';
    return request<any[]>(`/departments${q}`);
  },
  create: (dept: any) =>
    request('/departments', { method: 'POST', body: JSON.stringify(dept) }),
  update: (id: string, dept: any) =>
    request(`/departments/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(dept) }),
  delete: (id: string) =>
    request(`/departments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Designations ────────────────────────────────────────
export const designationsApi = {
  getAll: (companyId?: string) => {
    const q = companyId ? `?companyId=${encodeURIComponent(companyId)}` : '';
    return request<any[]>(`/designations${q}`);
  },
  create: (desig: any) =>
    request('/designations', { method: 'POST', body: JSON.stringify(desig) }),
  update: (id: string, desig: any) =>
    request(`/designations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(desig) }),
  delete: (id: string) =>
    request(`/designations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Blocks ──────────────────────────────────────────────
export const blocksApi = {
  getAll: () => request<any[]>('/blocks'),
  create: (block: any) =>
    request('/blocks', { method: 'POST', body: JSON.stringify(block) }),
  update: (id: string, block: any) =>
    request(`/blocks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(block) }),
  delete: (id: string) =>
    request(`/blocks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Facilities ──────────────────────────────────────────
export const facilitiesApi = {
  getAll: () => request<any[]>('/facilities'),
  create: (facility: any) =>
    request('/facilities', { method: 'POST', body: JSON.stringify(facility) }),
  update: (id: string, facility: any) =>
    request(`/facilities/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(facility) }),
  delete: (id: string) =>
    request(`/facilities/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Blocked Slots ───────────────────────────────────────
export const blockedSlotsApi = {
  getAll: (roomId?: string) => {
    const q = roomId ? `?roomId=${encodeURIComponent(roomId)}` : '';
    return request<any[]>(`/blocked-slots${q}`);
  },
  create: (slot: any) =>
    request('/blocked-slots', { method: 'POST', body: JSON.stringify(slot) }),
  delete: (id: string) =>
    request(`/blocked-slots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ─── Audit ───────────────────────────────────────────────
export const auditApi = {
  getAll: (limit?: number, offset?: number) => {
    const qs = new URLSearchParams();
    if (limit) qs.set('limit', String(limit));
    if (offset) qs.set('offset', String(offset));
    const q = qs.toString();
    return request<any[]>(`/audit${q ? `?${q}` : ''}`);
  },
};

// ─── Settings ────────────────────────────────────────────
export const settingsApi = {
  getPortal: () => request<any>('/settings/portal'),
  updatePortal: (settings: any) =>
    request('/settings/portal', { method: 'PUT', body: JSON.stringify(settings) }),
  getSmtp: () => request<any>('/settings/smtp'),
  updateSmtp: (settings: any) =>
    request('/settings/smtp', { method: 'PUT', body: JSON.stringify(settings) }),
  testSmtp: (settings: any, recipientEmail: string) =>
    request<{ success: boolean; message: string }>('/settings/smtp/test', { method: 'POST', body: JSON.stringify({ ...settings, recipientEmail }) }),
  getDatabase: () => request<any>('/settings/database'),
};

// ─── Service Requests ────────────────────────────────────
export const serviceRequestsApi = {
  getAll: (params?: { status?: string; bookingId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.bookingId) qs.set('bookingId', params.bookingId);
    const q = qs.toString();
    return request<any[]>(`/service-requests${q ? `?${q}` : ''}`);
  },
  updateStatus: (id: string, status: string) =>
    request(`/service-requests/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
};

// ─── Attachments ─────────────────────────────────────────
export const attachmentsApi = {
  /**
   * Upload files for a booking. Returns the created attachment records.
   * Must be called after the booking is created (we need the booking id).
   */
  upload: async (bookingId: string, files: File[]): Promise<any[]> => {
    const token = sessionStorage.getItem('smartbook_token');
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }
    const res = await fetch(`${API_BASE}/bookings/${encodeURIComponent(bookingId)}/attachments`, {
      method: 'POST',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(csrfToken() ? { 'X-CSRF-Token': csrfToken()! } : {}) },
      credentials: 'same-origin',
      body: formData,
    });
    notifyUnauthorized(res.status, !!token || csrfToken() !== null);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || `Upload failed: ${res.status}`);
    }
    return res.json();
  },

  /** Delete an attachment by its id. Booking id required for authorization check. */
  delete: (bookingId: string, attachmentId: string) =>
    request(`/bookings/${encodeURIComponent(bookingId)}/attachments/${encodeURIComponent(attachmentId)}`, { method: 'DELETE' }),

  /**
   * Returns the URL that streams / downloads an attachment file.
   * The server requires a valid JWT token in the Authorization header,
   * so this URL is not directly usable as an <a href> without custom fetch.
   * Use downloadFile() instead for programmatic downloads.
   */
  downloadUrl: (attachmentId: string) => `${API_BASE}/attachments/${encodeURIComponent(attachmentId)}/download`,

  /** Programmatically download a file by triggering a browser download. */
  downloadFile: async (attachmentId: string, filename: string): Promise<void> => {
    const token = sessionStorage.getItem('smartbook_token');
    const res = await fetch(`${API_BASE}/attachments/${encodeURIComponent(attachmentId)}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    notifyUnauthorized(res.status, !!token || csrfToken() !== null);
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },
};
