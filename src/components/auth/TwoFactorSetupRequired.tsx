import { Link } from "react-router-dom";

import { PageMeta } from "@/components/layout/PageMeta";
import { AppPageContainer } from "@/components/shared/AppPageContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { Button } from "@/components/ui/button";

export function TwoFactorSetupRequired() {
  return (
    <AppPageContainer>
      <PageMeta
        title="Two-factor authentication required | Binaries.nl"
        description="Set up two-factor authentication before opening the rest of the workspace."
        canonicalPath="/app/settings/security/"
      />
      <PageHeader
        title="Two-factor authentication required"
        description="Set up two-factor authentication before opening the rest of the workspace. Security settings stay available so you can enroll an authenticator."
      />
      <Button asChild>
        <Link to="/app/settings/security/">Open security settings</Link>
      </Button>
    </AppPageContainer>
  );
}
