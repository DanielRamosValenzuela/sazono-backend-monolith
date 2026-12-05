export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

export const EMPTY_REQUEST_META: RequestMeta = { ip: null, userAgent: null };
