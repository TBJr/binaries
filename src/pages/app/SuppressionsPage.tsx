import { useCallback, useEffect, useState } from "react";

import { RecipientsNav } from "@/components/recipients/RecipientsNav";
import { PageMeta } from "@/components/layout/PageMeta";
import { useAppNotice } from "@/components/notices/AppNotice";
import { AppPageContainer } from "@/components/shared/AppPageContainer";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAsyncAction } from "@/hooks/useAsyncAction";
import {
  createSuppression,
  fetchSuppressions,
  type Suppression,
  type SuppressionReason,
} from "@/lib/recipients-api";

const REASONS: SuppressionReason[] = ["unsubscribed", "hard_bounce", "complaint", "manual_block"];

export function SuppressionsPage() {
  const { notify } = useAppNotice();
  const saveAction = useAsyncAction("Could not add suppression");
  const [items, setItems] = useState<Suppression[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState<SuppressionReason>("manual_block");
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    fetchSuppressions({ q: q.trim() || undefined })
      .then((res) => {
        if (!cancelled) {
          setItems(res.suppressions);
          setLoadError(null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError("Suppressions could not be loaded.");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [q]);

  useEffect(() => load(), [load]);

  const handleSave = async () => {
    const result = await saveAction.run(() => createSuppression({ email, reason }));
    if (!result.ok) return;
    setDialogOpen(false);
    setEmail("");
    notify({ tone: "success", message: "Suppression added." });
    load();
  };

  return (
    <>
      <PageMeta title="Suppressions | Binaries.nl" description="Suppression list." canonicalPath="/app/recipients/suppressions/" />
      <AppPageContainer>
        <PageHeader
          title="Suppressions"
          description="Emails blocked from future marketing sends."
          actions={<Button onClick={() => setDialogOpen(true)}>Add suppression</Button>}
        />
        <RecipientsNav />
        <div className="max-w-md space-y-1.5">
          <Label htmlFor="sup-search">Search email</Label>
          <Input
            id="sup-search"
            value={q}
            onChange={(e) => {
              setLoading(true);
              setQ(e.target.value);
            }}
            placeholder="name@example.com"
          />
        </div>
        <Card>
          <CardContent className="py-5">
            {loading ? (
              <Skeleton className="h-40 w-full" />
            ) : loadError ? (
              <p className="text-sm text-destructive" role="alert">
                {loadError}
              </p>
            ) : items.length === 0 ? (
              <EmptyState title="No suppressions" description="Manual blocks and unsubscribe events appear here." />
            ) : (
              <>
                <ul className="divide-y md:hidden">
                  {items.map((item) => (
                    <li key={item.id} className="space-y-1 py-3">
                      <p className="break-all font-medium">{item.email}</p>
                      <Badge variant="secondary">{item.reason}</Badge>
                      <p className="text-sm text-muted-foreground">{new Date(item.createdAt).toLocaleDateString()}</p>
                    </li>
                  ))}
                </ul>
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Email</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead>Date</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell className="max-w-xs truncate" title={item.email}>
                            {item.email}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">{item.reason}</Badge>
                          </TableCell>
                          <TableCell>{new Date(item.createdAt).toLocaleDateString()}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </AppPageContainer>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) saveAction.clearError();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add suppression</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="suppression-email">Email</Label>
              <Input
                id="suppression-email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={saveAction.pending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="suppression-reason">Reason</Label>
              <select
                id="suppression-reason"
                className="flex h-9 w-full rounded-md border border-input px-2 text-sm"
                value={reason}
                disabled={saveAction.pending}
                onChange={(e) => setReason(e.target.value as SuppressionReason)}
              >
                {REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {saveAction.error ? (
            <p className="text-sm text-destructive" role="alert">
              {saveAction.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => void handleSave()}
              disabled={!email.trim()}
              pending={saveAction.pending}
              pendingLabel="Saving…"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
