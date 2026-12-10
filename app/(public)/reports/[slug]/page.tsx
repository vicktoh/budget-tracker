import { notFound, redirect } from "next/navigation";

/** A quarter's address, as used by the WhatsApp "quarter report" alert: 2026-Q3. */
const QUARTER_SLUG = /^\d{4}-Q[1-4]$/;

/**
 * /reports/2026-Q3: a quarter's page, as linked from the WhatsApp quarter
 * alert. Opens Explore at that quarter; the PDF itself stays at
 * /reports/2026-Q3/pdf.
 *
 * Any quarter-shaped address redirects without checking the site's list of
 * reports: that list is cached for up to an hour, while the alert reads the
 * database, so a just-published quarter may not be in it yet. Explore opens
 * the quarter when it has it and the latest quarter otherwise, so a link
 * from an alert never lands on a 404.
 */
export default async function ReportPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!QUARTER_SLUG.test(slug)) notFound();
  redirect(`/explore?period=${encodeURIComponent(slug)}`);
}
