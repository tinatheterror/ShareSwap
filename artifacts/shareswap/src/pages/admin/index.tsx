import { useQuery } from "@tanstack/react-query";
import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Users, Package, ArrowLeftRight, AlertTriangle, ShieldBan, Flag } from "lucide-react";
import { Link } from "wouter";

interface Stats {
  totalUsers: number;
  totalItems: number;
  totalTransactions: number;
  openDisputes: number;
  bannedUsers: number;
  openReports?: number;
  oldestOpenReportAgeHours?: number | null;
}

const STAT_CARDS = [
  { key: "totalUsers" as const, label: "Total Users", icon: Users, color: "text-blue-600", bg: "bg-blue-50", href: "/admin/users" },
  { key: "totalItems" as const, label: "Total Items", icon: Package, color: "text-teal-600", bg: "bg-teal-50", href: "/admin/items" },
  { key: "totalTransactions" as const, label: "Transactions", icon: ArrowLeftRight, color: "text-purple-600", bg: "bg-purple-50", href: "/admin/transactions" },
  { key: "openDisputes" as const, label: "Open Disputes", icon: AlertTriangle, color: "text-amber-600", bg: "bg-amber-50", href: "/admin/disputes" },
  { key: "openReports" as const, label: "Open Reports", icon: Flag, color: "text-red-600", bg: "bg-red-50", href: "/admin/reports" },
  { key: "bannedUsers" as const, label: "Banned Users", icon: ShieldBan, color: "text-red-600", bg: "bg-red-50", href: "/admin/users?status=banned" },
];

interface ConnectCleanupFailure {
  id: number;
  userId: number;
  connectedAccountId: string;
  reason: string;
  attempts: number;
  lastAttemptAt: string | null;
}

export default function AdminDashboardPage() {
  const { data: stats, isLoading } = useQuery<Stats>({ queryKey: ["/api/admin/stats"] });
  const { data: connectFailures = [] } = useQuery<ConnectCleanupFailure[]>({ queryKey: ["/api/admin/connect-cleanup-failures"] });

  return (
    <AdminLayout>
      <div className="max-w-5xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Platform overview at a glance</p>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
          {STAT_CARDS.map(({ key, label, icon: Icon, color, bg, href }) => (
            <Link key={key} href={href}>
              <a className="block">
                <Card
                  className={`hover:shadow-md transition-shadow cursor-pointer ${key === "openReports" && (stats?.openReports ?? 0) > 0 ? "border-red-300 ring-1 ring-red-200" : ""}`}
                  data-testid={`admin-stat-${key}`}
                >
                  <CardContent className="pt-5 pb-4">
                    <div className={`inline-flex p-2 rounded-lg ${bg} mb-3`}>
                      <Icon className={`h-5 w-5 ${color}`} />
                    </div>
                    <p className="text-2xl font-bold text-gray-900">
                      {isLoading ? "—" : (stats?.[key] ?? 0).toLocaleString()}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
                    {key === "openReports" && (stats?.openReports ?? 0) > 0 && stats?.oldestOpenReportAgeHours != null ? (
                      <p className="text-xs font-medium text-red-600 mt-0.5" data-testid="admin-oldest-report-age">
                        Oldest waiting {stats.oldestOpenReportAgeHours}h
                      </p>
                    ) : null}
                  </CardContent>
                </Card>
              </a>
            </Link>
          ))}
        </div>

        {connectFailures.length > 0 && (
          <Card className="mt-8 border-amber-200 bg-amber-50/40" data-testid="connect-cleanup-failures">
            <CardContent className="pt-5">
              <h2 className="font-semibold text-gray-800 mb-1">Stripe accounts that could not be deleted</h2>
              <p className="text-sm text-muted-foreground mb-3">
                These people's accounts were deleted, but Stripe refused to delete their Connect account (usually a balance is left). The deletion job retries each one on every run until Stripe lets go; settle the balance in the Stripe dashboard to clear it.
              </p>
              <ul className="space-y-2 text-sm">
                {connectFailures.map((f) => (
                  <li key={f.id} className="flex flex-wrap gap-x-4 gap-y-1">
                    <span className="font-mono">{f.connectedAccountId}</span>
                    <span className="text-muted-foreground">user #{f.userId}</span>
                    <span className="text-amber-900">{f.reason}</span>
                    <span className="text-muted-foreground">{f.attempts} {f.attempts === 1 ? "attempt" : "attempts"}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        <div className="mt-8 grid md:grid-cols-2 gap-6">
          <Card>
            <CardContent className="pt-5">
              <h2 className="font-semibold text-gray-800 mb-3">Quick actions</h2>
              <div className="space-y-2">
                {[
                  { href: "/admin/disputes", label: "Review open disputes", badge: stats?.openDisputes },
                  { href: "/admin/users", label: "Manage users" },
                  { href: "/admin/items", label: "Review items" },
                  { href: "/admin/transactions", label: "Transaction overrides" },
                ].map(({ href, label, badge }) => (
                  <Link key={href} href={href}>
                    <a className="flex items-center justify-between px-3 py-2 rounded-lg hover:bg-gray-50 text-sm text-gray-700 transition-colors">
                      <span>{label}</span>
                      {badge != null && badge > 0 && (
                        <span className="bg-amber-100 text-amber-800 text-xs font-semibold px-2 py-0.5 rounded-full">{badge}</span>
                      )}
                    </a>
                  </Link>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-5">
              <h2 className="font-semibold text-gray-800 mb-3">Admin notes</h2>
              <ul className="text-sm text-muted-foreground space-y-2 list-disc list-inside">
                <li>Ban a user from the <Link href="/admin/users"><a className="text-teal-600 underline">Users</a></Link> page</li>
                <li>Remove listings from the <Link href="/admin/items"><a className="text-teal-600 underline">Items</a></Link> page</li>
                <li>Force-complete or release deposits from <Link href="/admin/transactions"><a className="text-teal-600 underline">Transactions</a></Link></li>
                <li>Resolve damage claims from <Link href="/admin/disputes"><a className="text-teal-600 underline">Disputes</a></Link></li>
                <li>Use the search bar on each page to find records by email, name, or ID</li>
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </AdminLayout>
  );
}
