import { Navigate, useLocation } from "react-router-dom";

import { AuthLoadingScreen } from "@/components/auth/AuthLoadingScreen";
import { TwoFactorSetupRequired } from "@/components/auth/TwoFactorSetupRequired";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { AccessDeniedPage } from "@/pages/AccessDeniedPage";
import { useAccountGate } from "@/hooks/useAccountGate";
import { resolveAppRouteAccess } from "@/lib/app-route-access";
import { authClient } from "@/lib/auth-client";
import { useAuthorization } from "@/lib/authorization";

type ProtectedRouteProps = {
  children: React.ReactNode;
};

export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { pathname } = useLocation();
  const { data: session, isPending } = authClient.useSession();
  const gate = useAccountGate();
  const authorization = useAuthorization();

  if (isPending || gate.loading) {
    return <AuthLoadingScreen />;
  }

  if (!session?.user) {
    const redirect = encodeURIComponent(pathname);
    return <Navigate to={`/login/?redirect=${redirect}`} replace />;
  }

  if (!session.user.emailVerified) {
    return <Navigate to="/verify-email/" replace state={{ email: session.user.email }} />;
  }

  const access = resolveAppRouteAccess({
    pathname,
    mustChangePassword: gate.mustChangePassword,
    twoFactorEnforcementRequired: gate.twoFactorEnforcementRequired,
    permissionsLoaded: authorization.loaded,
    can: authorization.can,
    features: authorization.features,
  });

  if (access.kind === "password-change") {
    return <Navigate to="/app/change-password/" replace />;
  }

  if (access.kind === "two-factor-setup") {
    return (
      <DashboardLayout>
        <TwoFactorSetupRequired />
      </DashboardLayout>
    );
  }

  if (access.kind === "denied") {
    return (
      <DashboardLayout>
        <AccessDeniedPage />
      </DashboardLayout>
    );
  }

  return children;
}
