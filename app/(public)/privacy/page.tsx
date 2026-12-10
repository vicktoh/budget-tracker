import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHero } from "@/components/public/page-hero";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What personal information kanohealthbudget.org collects, why, who processes it and how to ask for it to be corrected or deleted.",
};

const CONTACT = "privacy@kanohealthbudget.org";
const UPDATED = "10 December 2026";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24 space-y-4">
      <h2 id={`${id}-title`} className="font-display text-2xl font-semibold text-[var(--pub-ink)]">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Mail() {
  return (
    <a className="font-medium text-[var(--pub-ink)] underline underline-offset-2" href={`mailto:${CONTACT}`}>
      {CONTACT}
    </a>
  );
}

export default function PrivacyPage() {
  return (
    <>
      <PageHero eyebrow="Privacy" title="Privacy policy">
        What personal information this website collects, why, and what you can ask us to do with it.
      </PageHero>

      <div className="mx-auto max-w-3xl space-y-12 px-4 pb-14 pt-10 leading-relaxed text-[var(--pub-ink-2)] sm:px-6">
        <p className="text-sm text-[var(--pub-muted)]">Last updated {UPDATED}</p>

        <Section id="who" title="Who we are">
          <p>
            kanohealthbudget.org is run by the <strong>Kano State Ministry of Health</strong>. It has two parts: the public site, which
            shows the State&apos;s official health budget figures, and a staff workspace, where finance officers in the State&apos;s
            health ministries, departments and agencies (MDAs) record and review funding and spending.
          </p>
          <p>
            The Ministry is responsible for the personal information described here. Questions or requests about it go to <Mail />.
          </p>
        </Section>

        <Section id="public" title="If you use the public site">
          <p>You do not need an account, and we do not ask who you are.</p>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong>Visitor statistics.</strong> We count page visits with Cloudflare Web Analytics, which does not use cookies and
              does not identify individual visitors.
            </li>
            <li>
              <strong>Downloads.</strong> We count downloads of reports and data files. These counts hold no information about the
              person downloading.
            </li>
            <li>
              <strong>Ask AI.</strong> When you ask a question, we keep the question and the answer, with a code made from a one-way
              scrambled form of your internet address. We do not store the address itself. We use this to limit how many questions
              one visitor can ask in an hour and to improve the answers. Your question is sent to OpenAI to write the answer. Please
              do not type personal information into it.
            </li>
          </ul>
        </Section>

        <Section id="staff" title="If you have a staff account">
          <p>Accounts are created by the platform&apos;s administrators for government staff. For each account we hold:</p>
          <ul className="list-disc space-y-2 pl-5">
            <li>your name, work email address, role, and the MDA or MDAs you work for;</li>
            <li>when you signed in;</li>
            <li>
              the funding and expenditure entries you record, the files you upload with them, comments and review decisions, and a
              record of who changed what and when. This record is how the State checks its financial figures, so it cannot be
              edited;
            </li>
            <li>your notification choices.</li>
          </ul>
          <p>
            The workspace sets cookies that keep you signed in. They are needed for the workspace to work, and are not used for
            advertising or tracking. The workspace&apos;s AI assistant sends your question, and the figures it needs to answer it,
            to OpenAI.
          </p>
        </Section>

        <Section id="messages" title="Email and WhatsApp messages">
          <p>
            Staff receive emails about the platform, such as invitations, reminders to record entries and monthly summaries. You
            can turn optional emails off under Settings → Notifications.
          </p>
          <p>
            We send WhatsApp messages only to people who have agreed to receive them: staff who add their own number and tick the
            consent box, and officials who have agreed to be added to the list kept by the platform&apos;s administrators. We store the
            number, when and how consent was given, and whether each message was delivered. Reply <strong>STOP</strong> to any
            message to stop all of them, or remove your number in your settings. Reply <strong>START</strong> to turn them back on.
          </p>
        </Section>

        <Section id="use" title="How we use this information">
          <ul className="list-disc space-y-2 pl-5">
            <li>to run the workspace and let staff record, review and publish budget figures;</li>
            <li>to keep a reliable record of public financial information and who entered it;</li>
            <li>to send the messages described above;</li>
            <li>to keep the platform secure and prevent misuse.</li>
          </ul>
          <p>
            We do not sell personal information or use it for advertising. The budget figures on the public site are published
            data. Staff names, email addresses and phone numbers are not published.
          </p>
        </Section>

        <Section id="processors" title="Companies that process data for us">
          <p>These service providers handle data only to provide their service to the platform:</p>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong>Supabase</strong>: the database, file storage and sign-in;
            </li>
            <li>
              <strong>Google Cloud (Firebase App Hosting)</strong>: runs the website;
            </li>
            <li>
              <strong>Cloudflare</strong>: visitor statistics;
            </li>
            <li>
              <strong>Resend</strong>: sends emails;
            </li>
            <li>
              <strong>Meta (WhatsApp Business Platform)</strong>: sends WhatsApp messages;
            </li>
            <li>
              <strong>OpenAI</strong>: writes the answers of the AI assistants.
            </li>
          </ul>
          <p>Some of these providers store or process data outside Nigeria.</p>
        </Section>

        <Section id="keeping" title="How long we keep it">
          <p>
            We keep account details while the account is active. Entries, review decisions and their change history are part of
            the State&apos;s financial records and are kept with those records. You can ask us to delete anything else, such as your
            phone number or account details, at any time.
          </p>
        </Section>

        <Section id="security" title="Security">
          <p>
            All connections to the site are encrypted. Staff see only the MDAs and functions their role allows, and changes to
            entries are recorded.
          </p>
        </Section>

        <Section id="rights" title="Your rights">
          <p>
            Under the Nigeria Data Protection Act 2023 you can ask to see the personal information we hold about you, have it
            corrected or deleted, or object to how it is used. Email <Mail /> and we will reply. If you are not satisfied with our
            answer, you can complain to the Nigeria Data Protection Commission.
          </p>
        </Section>

        <Section id="changes" title="Changes to this policy">
          <p>
            When we change this policy we update the date at the top of this page. See also the{" "}
            <Link className="underline underline-offset-2" href="/data#method">
              notes on how the figures are checked
            </Link>
            .
          </p>
        </Section>
      </div>
    </>
  );
}
