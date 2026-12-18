// Private prototypes (DESIGN §18) on proto.gametronyx.com, served by gametronyx's own server (server/src/proto).
// Admin → Prototypes uses the admin's normal Gametronyx token; that server asks the accounts API who it is.
import { request } from './api';

const configured = import.meta.env.VITE_PROTO_BASE as string | undefined;
export const PROTO_BASE = (configured || 'https://proto.gametronyx.com').replace(/\/$/, '');

export interface ProtoVersion {
  version: number;
  sha: string | null;
  ref: string | null;
  files: number;
  bytes: number;
  uploaded_at: string;
}

export interface Proto {
  slug: string;
  title: string;
  repo: string;
  version: number;
  isolated: boolean;
  hidden: boolean;
  created_at: string;
  updated_at: string;
  versions: ProtoVersion[];
}

export interface UploadKey {
  id: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

export interface ProtoAdmin {
  password_set: boolean;
  password_set_at: string | null;
  /** Signed-in browsers. */
  sessions: number;
  /** Live upload keys (the key itself is shown only when made). */
  keys: UploadKey[];
  /** Matches with someone in them right now. */
  rooms: { key: string; players: { seat: number; name: string; connected: boolean }[] }[];
  protos: Proto[];
}

const base = PROTO_BASE;
export const protoAdmin = {
  get: (token: string) => request<ProtoAdmin>('/admin/protos', { token, base }),
  setPassword: (token: string, password: string) => request('/admin/password', { method: 'PUT', json: { password }, token, base }),
  makeKey: (token: string, label: string) => request<{ id: number; key: string }>('/admin/keys', { method: 'POST', json: { label }, token, base }),
  revokeKey: (token: string, id: number) => request(`/admin/keys/${id}`, { method: 'DELETE', token, base }),
  signOutEveryone: (token: string) => request<{ signed_out: number }>('/admin/sign-out-everyone', { method: 'POST', token, base }),
  setHidden: (token: string, slug: string, hidden: boolean) =>
    request(`/admin/protos/${encodeURIComponent(slug)}/${hidden ? 'hide' : 'show'}`, { method: 'POST', token, base }),
  remove: (token: string, slug: string) => request(`/admin/protos/${encodeURIComponent(slug)}`, { method: 'DELETE', token, base }),
};
