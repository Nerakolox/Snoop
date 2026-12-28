import { invoke } from "@tauri-apps/api/core";

export const scopes = [
  "apps:read", "timeline:read", "input:read", "keys:read", "websites:read", "reports:read", "reports:narrative",
] as const;
export type Scope = typeof scopes[number];
export interface Policy {
  enabled: boolean;
  port: number;
  global_scopes: Scope[];
  remote: { enabled: boolean; allowed_hosts: string[]; rate_limit_rpm: number };
}

export interface Client {
  id: string;
  name: string;
  token_prefix: string;
  scopes: Scope[];
  enabled: boolean;
  created_at_ms: number;
  expires_at_ms: number | null;
  revoked_at_ms: number | null;
  last_used_at_ms: number | null;
  last_tool: string | null;
  request_count: number;
}
export interface Status {
  policy: Policy;
  running: boolean;
  error: "conflict" | "bind" | "config" | "save" | null;
  clients: Client[];
  audit: { at_ms: number; client: string; method: string; range: string | null; status: number }[];
  bridge: string | null;
}
export type Lifetime = 30 | 90 | null;
export type Change =
  | { action: "configure"; policy: Policy }
  | { action: "create"; name: string; scopes: Scope[]; days: Lifetime }
  | { action: "rotate"; id: string; days: Lifetime }
  | { action: "edit"; id: string; enabled: boolean; scopes: Scope[] }
  | { action: "revoke"; id: string };

export const status = () => invoke<Status>("mcp_status");
export const update = (change: Change) => invoke<string | null>("mcp_change", { change });
export const clearAudit = () => invoke<void>("mcp_clear_audit");
export const endpoint = (port: number) => `http://127.0.0.1:${port}/mcp`;

export function snippets({ policy, bridge }: Status, token: string) {
  const url = endpoint(policy.port);
  const json = (snoop: object) => JSON.stringify({ mcpServers: { snoop } }, null, 2);
  return {
    "Codex CLI": `[mcp_servers.snoop]\nurl = "${url}"\nbearer_token_env_var = "SNOOP_MCP_TOKEN"`,
    Cursor: json({ url, headers: { Authorization: "Bearer ${env:SNOOP_MCP_TOKEN}" } }),
    "Claude Code": json({ type: "http", url, headers: { Authorization: "Bearer ${SNOOP_MCP_TOKEN}" } }),
    "Claude Desktop": json({
      command: bridge ?? "snoop-mcp", args: ["--url", url], env: { SNOOP_MCP_TOKEN: token },
    }),
    HTTP: JSON.stringify({ url, headers: { Authorization: "Bearer ${SNOOP_MCP_TOKEN}" } }, null, 2),
  };
}
