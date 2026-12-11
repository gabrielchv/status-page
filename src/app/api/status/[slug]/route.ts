import { getStatusBySlug } from "@/lib/status";
import { publicStatus } from "@/lib/public-cause";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const status = await getStatusBySlug(slug);

  if (!status) return Response.json({ error: "Not found" }, { status: 404 });

  // Unauthenticated: the raw check error names internal hosts and addresses.
  // The owner still sees it on /monitors/<id>, which is behind a session.
  return Response.json(publicStatus(status));
}
