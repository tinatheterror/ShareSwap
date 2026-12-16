import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { Switch, Route, Redirect, useLocation, Router as WouterRouter } from "wouter";
import { queryClient } from "./lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { AuthProvider } from "./hooks/use-auth";
import { ChatWidget } from "@/components/chat-widget";
import NotFound from "@/pages/not-found";
import { Loader2 } from "lucide-react";
import AuthPage from "@/pages/auth-page";
import LandingPage from "@/pages/landing-page";
import SupportPage from "@/pages/support-page";
import RegisterLandingPage from "@/pages/register-landing-page";

/**
 * There is no Requests page: requests are managed in the inbox panel. An old /requests link lands on the home
 * page with that panel open.
 */
function RequestsRedirect() {
  useEffect(() => {
    // Let the inbox panel finish mounting and start listening first.
    const timer = setTimeout(() => window.dispatchEvent(new Event("open-chat-requests")), 0);
    return () => clearTimeout(timer);
  }, []);
  return <Redirect to="/" />;
}

import HomePage from "@/pages/home-page";
import VerificationPage from "@/pages/verification-page";
import ShareOptionsPage from "@/pages/share-options";
import BorrowPage from "@/pages/borrow-page";
import LendPage from "@/pages/lend-page";
import { AdminRoute } from "@/components/admin/admin-route";
import AdminDisputesPage from "@/pages/admin/disputes";
import AdminReportsPage from "@/pages/admin/reports";
import CommunityGuidelinesPage from "@/pages/community-guidelines-page";
import ChargebacksPage from "@/pages/chargebacks-page";
import DisputeEvidencePage from "@/pages/dispute-evidence-page";
import { TermsGate } from "@/components/terms-gate";
import { EmailNotVerifiedSheet } from "@/components/email-not-verified-sheet";
import { AiConsentProvider } from "@/components/ai-consent";
import AdminDashboardPage from "@/pages/admin/index";
import AdminUsersPage from "@/pages/admin/users";
import AdminItemsPage from "@/pages/admin/items";
import AdminTransactionsPage from "@/pages/admin/transactions";
import WalletPage from "@/pages/wallet-page";
import { ProtectedRoute } from "./lib/protected-route";
import { useAuth } from "./hooks/use-auth";
import ChallengesPage from "@/pages/challenges-page";

import ItemDetailsPage from "@/pages/item-details-page";
import DeliveryArrangementsPage from "@/pages/delivery-arrangements";
import { COURIER_AVAILABLE } from "@/lib/courier";
import GamesPage from "@/pages/games-page";
import SwapPage from "@/pages/swap-page";
import ProfilePage from "@/pages/profile-page";
import AchievementsPage from "@/pages/achievements-page";
import ScoreHistoryPage from "@/pages/score-history-page";
import WishlistsPage from "@/pages/wishlists-page";
import CommunityWishlistsPage from "@/pages/community-wishlists-page";
import FAQPage from "@/pages/faq-page";
import PrivacyPage from "@/pages/privacy-page";
import TermsPage from "@/pages/terms-page";
import LicencesPage from "@/pages/licences-page";
import ReferralsPage from "@/pages/referrals-page";
import MyItemsPage from "@/pages/my-items-page";
import ShareCoinsInfoPage from "@/pages/sharecoins-info-page";
import NotificationsPage from "@/pages/notifications-page";
import ActivityPage from "@/pages/activity-page";
import TransactionDetailPage from "@/pages/transaction-detail-page";
import DiscoverNeighboursPage from "@/pages/discover-neighbours-page";
import SettingsPage from "@/pages/settings-page";
import PaymentMethodsPage from "@/pages/payment-methods-page";
import MyBalancePage from "@/pages/my-balance-page";
import SubscriptionPage from "@/pages/subscription-page";
import ResetPasswordPage from "@/pages/reset-password-page";
import DeleteAccountPage from "@/pages/delete-account-page";
import { DeletionPendingBanner } from "@/components/deletion-pending-banner";
import { takeReturnTo } from "@/lib/return-to";
import { VerificationNudge } from "@/components/verification-nudge";
import { BackgroundPolling } from "@/components/background-polling";
import { LocationSetupWrapper } from "@/components/location-setup-wrapper";
import { ErrorBoundary } from "@/components/error-boundary";
import { ShareCoinAnimation } from "@/components/sharecoin-animation";

// After signing in (by password, or by Google, which leaves the site and comes back), go to the page the person was
// sent from, if it was one of ours: the deletion page asks for a sign-in and then needs them back on it.
function ReturnAfterSignIn() {
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  useEffect(() => {
    if (!user) return;
    const path = takeReturnTo();
    if (path && path !== location) navigate(path);
  }, [user, location, navigate]);
  return null;
}

/** Signed in: the home page. Signed out: a public landing page, so / never bounces a visitor to the login screen. */
function HomeOrLanding() {
  const { user, isLoading } = useAuth();
  if (isLoading) return <div className="flex items-center justify-center min-h-screen"><Loader2 className="h-8 w-8 animate-spin text-border" /></div>;
  return user ? <HomePage /> : <LandingPage />;
}

function Router() {
  return (
    <Switch>
      <Route path="/auth" component={AuthPage} />
      <Route path="/reset-password" component={ResetPasswordPage} />
      <Route path="/register" component={RegisterLandingPage} />
      <Route path="/join" component={RegisterLandingPage} />
      <Route path="/" component={HomeOrLanding} />
      <Route path="/support" component={SupportPage} />
      <ProtectedRoute path="/verification" component={VerificationPage} />
      <ProtectedRoute path="/share-options" component={ShareOptionsPage} />
      <ProtectedRoute path="/borrow" component={BorrowPage} />
      <ProtectedRoute path="/lend" component={LendPage} />
      <AdminRoute path="/admin" component={AdminDashboardPage} />
      <AdminRoute path="/admin/users" component={AdminUsersPage} />
      <AdminRoute path="/admin/items" component={AdminItemsPage} />
      <AdminRoute path="/admin/transactions" component={AdminTransactionsPage} />
      <AdminRoute path="/admin/disputes" component={AdminDisputesPage} />
      <AdminRoute path="/admin/reports" component={AdminReportsPage} />
      <ProtectedRoute path="/wallet" component={WalletPage} />
      <ProtectedRoute path="/games" component={GamesPage} />
      <ProtectedRoute path="/challenges" component={ChallengesPage} />

      <ProtectedRoute path="/items/:id" component={ItemDetailsPage} />
      {COURIER_AVAILABLE && <ProtectedRoute path="/delivery" component={DeliveryArrangementsPage} />}
      <ProtectedRoute path="/swap" component={SwapPage} />
      <ProtectedRoute path="/profile/:username" component={ProfilePage} />
      <ProtectedRoute path="/profile" component={ProfilePage} />
      <ProtectedRoute path="/achievements" component={AchievementsPage} />
      <ProtectedRoute path="/score-history" component={ScoreHistoryPage} />
      <ProtectedRoute path="/wishlists" component={WishlistsPage} />
      <ProtectedRoute path="/community-wishlists" component={CommunityWishlistsPage} />
      <Route path="/sharecoins-info" component={ShareCoinsInfoPage} />
      <Route path="/help/chargebacks" component={ChargebacksPage} />
      <ProtectedRoute path="/dispute-evidence" component={DisputeEvidencePage} />
      <Route path="/help" component={FAQPage} />
      <Route path="/faq" component={FAQPage} />
      <Route path="/privacy" component={PrivacyPage} />
      <Route path="/terms" component={TermsPage} />
      <Route path="/licences" component={LicencesPage} />
      <Route path="/community-guidelines" component={CommunityGuidelinesPage} />
      <Route path="/delete-account" component={DeleteAccountPage} />
      <ProtectedRoute path="/referrals" component={ReferralsPage} />
      <ProtectedRoute path="/my-items" component={MyItemsPage} />
      <ProtectedRoute path="/requests" component={RequestsRedirect} />
      <ProtectedRoute path="/notifications" component={ActivityPage} />
      <ProtectedRoute path="/activity" component={ActivityPage} />
      <ProtectedRoute path="/transactions/:id" component={TransactionDetailPage} />
      <ProtectedRoute path="/discover-neighbours" component={DiscoverNeighboursPage} />
      <ProtectedRoute path="/subscription" component={SubscriptionPage} />
      <ProtectedRoute path="/settings" component={SettingsPage} />
      <ProtectedRoute path="/payment-methods" component={PaymentMethodsPage} />
      <ProtectedRoute path="/my-balance" component={MyBalancePage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <AuthProvider>
            <AiConsentProvider>
            <ReturnAfterSignIn />
            <DeletionPendingBanner />
            <TermsGate />
            <EmailNotVerifiedSheet />
            <Router />
            <ChatWidget />
            <LocationSetupWrapper />
            <VerificationNudge />
            <BackgroundPolling />
            <ShareCoinAnimation />
            <Toaster />
            </AiConsentProvider>
          </AuthProvider>
        </WouterRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;