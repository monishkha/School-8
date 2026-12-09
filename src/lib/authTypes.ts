export interface AuthUser {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  isPlatformOwner: boolean;
  token: string;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

export type User = AuthUser;

export function createAuthUserSession(raw: {
  uid: string;
  email: string;
  displayName?: string;
  emailVerified?: boolean;
  isPlatformOwner?: boolean;
  token: string;
}): AuthUser {
  const token = raw.token;
  return {
    uid: raw.uid,
    email: String(raw.email || '').trim().toLowerCase(),
    displayName: raw.displayName || String(raw.email || '').split('@')[0] || 'User',
    emailVerified: raw.emailVerified !== false,
    isPlatformOwner: Boolean(raw.isPlatformOwner),
    token,
    getIdToken: async () => token,
  };
}
