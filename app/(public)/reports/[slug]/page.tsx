import { notFound, redirect } from "next/navigation";
import { loadPublicDataset } from "@/lib/public/dataset";

/**
 * /reports/2026-Q3: a quarter's page, as linked from the WhatsApp
 * "quarter report" alert. Opens Explore at that quarter; the PDF itself
 * stays at /reports/2026-Q3/pdf.
 */
export default async function ReportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ds = await loadPublicDataset();
  if (!ds.reports.some((r) => r.slug === slug)) notFound();
  redirect(`/explore?period=${encodeURIComponent(slug)}`);
}
