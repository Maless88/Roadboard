import { getToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

const CORE_API = process.env.CORE_API_URL ?? "http://localhost:3001";


/** Approve / deny a pending tool approval. core-api accepts it only from a web session. */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {

  if (process.env.AGENTS_ENABLED !== "true") return new Response("agents disabled", { status: 403 });

  const token = await getToken();

  if (!token) return new Response("unauthorized", { status: 401 });

  const { id } = await context.params;
  const body = await req.text();
  const r = await fetch(`${CORE_API}/tool-approvals/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body || "{}",
  });

  return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
}
