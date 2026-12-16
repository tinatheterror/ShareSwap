import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

export const SUPPORT_EMAIL = "support@shareswap.app";

const FAQ: { q: string; a: React.ReactNode }[] = [
  { q: "I can't log in or need help with my account", a: <>On the log-in screen choose "Forgot password" to get a reset link by email. If that doesn't work, use the form below or email us from the address on your account.</> },
  { q: "How do I delete my account?", a: <>Open Settings in the app or website and choose Delete account, or go to <Link href="/delete-account" className="underline text-teal-700">shareswap.app/delete-account</Link>. You'll need to finish any open borrows, rentals and payouts first. We'll tell you what is left if something blocks it.</> },
  { q: "How do I report a problem?", a: <>To report a person or a listing, use the Report option on their profile or the item page. For anything else, such as a payment or a bug, send us a message below with what happened and the item or request if you can.</> },
  { q: "Where can I find answers about borrowing, renting and fees?", a: <>See the <Link href="/faq" className="underline text-teal-700">full FAQ</Link>.</> },
];

export default function SupportPage() {
  const [form, setForm] = useState({ name: "", email: "", message: "", website: "" });
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setStatus("sending");
    try {
      const res = await fetch("/api/support/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "We couldn't send your message. Please try again.");
      setStatus("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't send your message. Please try again.");
      setStatus("idle");
    }
  }
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="min-h-screen bg-gray-50 px-4 py-10" data-testid="page-support">
      <div className="mx-auto max-w-2xl space-y-6">
        <section className="rounded-xl bg-white p-6 shadow-sm sm:p-10">
          <h1 className="text-2xl font-bold text-gray-900">ShareSwap Support</h1>
          <p className="mt-2 text-gray-600">ShareSwap lets neighbours borrow, rent, swap and give away everyday items. We're happy to help with anything about your account or the app.</p>
          <p className="mt-4 text-gray-800">Email us at <a href={`mailto:${SUPPORT_EMAIL}`} className="text-teal-700 underline" data-testid="link-support-email">{SUPPORT_EMAIL}</a></p>
        </section>

        <section className="rounded-xl bg-white p-6 shadow-sm sm:p-10">
          <h2 className="text-xl font-semibold text-gray-900">Send us a message</h2>
          {status === "sent" ? (
            <p className="mt-4 rounded-lg bg-teal-50 p-4 text-teal-900" data-testid="text-support-sent">Thanks. We got your message and will reply to {form.email}.</p>
          ) : (
            <form onSubmit={submit} className="mt-4 space-y-4" data-testid="form-support">
              <div className="space-y-1.5"><Label htmlFor="support-name">Name</Label><Input id="support-name" required maxLength={100} value={form.name} onChange={set("name")} data-testid="input-support-name" /></div>
              <div className="space-y-1.5"><Label htmlFor="support-email">Email</Label><Input id="support-email" type="email" required maxLength={200} value={form.email} onChange={set("email")} data-testid="input-support-email" /></div>
              <div className="space-y-1.5"><Label htmlFor="support-message">Message</Label><Textarea id="support-message" required minLength={5} maxLength={5000} rows={6} value={form.message} onChange={set("message")} data-testid="input-support-message" /></div>
              {/* Bots fill every field; people never see this one. */}
              <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden"><label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} /></label></div>
              {error && <p className="text-sm text-red-600" role="alert" data-testid="text-support-error">{error}</p>}
              <Button type="submit" disabled={status === "sending"} className="w-full sm:w-auto bg-teal-600 hover:bg-teal-700" data-testid="button-support-send">{status === "sending" ? "Sending…" : "Send message"}</Button>
            </form>
          )}
        </section>

        <section className="rounded-xl bg-white p-6 shadow-sm sm:p-10">
          <h2 className="text-xl font-semibold text-gray-900">Common questions</h2>
          <dl className="mt-4 space-y-5">
            {FAQ.map(({ q, a }) => (<div key={q}><dt className="font-medium text-gray-900">{q}</dt><dd className="mt-1 text-gray-600">{a}</dd></div>))}
          </dl>
        </section>

        <p className="text-center text-sm text-gray-600">
          <Link href="/privacy" className="underline text-teal-700" data-testid="link-support-privacy">Privacy Policy</Link>
          <span className="mx-2">·</span>
          <Link href="/" className="underline text-teal-700">Back to ShareSwap</Link>
        </p>
      </div>
    </div>
  );
}
