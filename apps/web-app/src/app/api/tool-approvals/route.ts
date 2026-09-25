import { getToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

const CORE_API = process.env.CORE_API_URL ?? "http://localhost:3001";


/** Pending tool approvals of the session user (masked summary only, never the full tool input). */
export async function GET(): Promise<Response> {

  const empty = JSON.stringify([]);
  const json = { "Content-Type": "application/json" };

  // Accepted limit: without AGENTS_ENABLED=true nobody can approve here; agents wait until timeout.
  if (process.env.AGENTS_ENABLED !== "true") return new Response(empty, { status: 200, headers: json });

  const token = await getToken();

  if (!token) return new Response(empty, { status: 200, headers: json });

  const r = await fetch(`${CORE_API}/tool-approvals?status=pending`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });

  return new Response(await r.text(), { status: r.status, headers: json });
}
