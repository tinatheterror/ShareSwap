import { Link } from "wouter";
import { Button } from "@/components/ui/button";

// What anyone sees at / before signing in. Signed-in members get the home page instead (see App.tsx).
export default function LandingPage() {
  return (
    <div className="min-h-screen bg-gray-50 flex flex-col" data-testid="page-landing">
      <main className="flex-1 flex flex-col items-center justify-center px-4 py-12 text-center">
        <img src="/shareswap-full-logo.png" alt="ShareSwap" className="h-16 w-auto mb-6" />
        <h1 className="text-3xl sm:text-4xl font-bold text-gray-900" data-testid="text-landing-title">ShareSwap</h1>
        <p className="mt-2 text-lg text-teal-700 font-medium">Share more, own less</p>
        <p className="mt-4 max-w-md text-gray-600" data-testid="text-landing-description">
          ShareSwap lets you borrow, rent, swap and give away everyday items with people in your neighbourhood, so you can use what you need without buying it.
        </p>
        <div className="mt-8 flex flex-col sm:flex-row gap-3 w-full max-w-xs sm:max-w-none sm:justify-center">
          <Link href="/auth"><Button className="w-full sm:w-auto bg-teal-600 hover:bg-teal-700" data-testid="link-landing-login">Log in</Button></Link>
          <Link href="/support"><Button variant="outline" className="w-full sm:w-auto" data-testid="link-landing-support">Support</Button></Link>
          <Link href="/privacy"><Button variant="outline" className="w-full sm:w-auto" data-testid="link-landing-privacy">Privacy</Button></Link>
        </div>
      </main>
      <footer className="py-6 text-center text-sm text-gray-500">
        <Link href="/terms" className="underline mx-2">Terms</Link>
        <Link href="/community-guidelines" className="underline mx-2">Community Guidelines</Link>
      </footer>
    </div>
  );
}
