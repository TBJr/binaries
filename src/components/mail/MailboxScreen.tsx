import { Inbox, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";

import { FolderNav } from "@/components/mail/FolderNav";
import { MessageList } from "@/components/mail/MessageList";
import { PageMeta } from "@/components/layout/PageMeta";
import { AppPageContainer } from "@/components/shared/AppPageContainer";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { listInbox, listMailbox, listSent, MailApiError, type MailMessageList } from "@/lib/mail-api";
import { readSentRefreshToken } from "@/lib/test-send-follow-up";

function isIncomingNotConfigured(error: unknown) {
  if (!(error instanceof MailApiError)) return false;
  if (error.status === 503) return true;
  return /incoming mailbox credentials are not configured/i.test(error.message);
}

export function MailboxScreen({ mode }: { mode: "inbox" | "sent" }) {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const folderQuery = searchParams.get("folder");
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const [listing, setListing] = useState<MailMessageList | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsImap, setNeedsImap] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const refreshSent = mode === "sent" ? readSentRefreshToken(location.state) : "";
  const requestKey = `${mode}:${folderQuery ?? ""}:${page}:${refreshSent}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let cancelled = false;
    const messages =
      mode === "sent"
        ? listSent(page)
        : folderQuery
          ? listMailbox(folderQuery, page)
          : listInbox(page);

    messages
      .then((messageResult) => {
        if (cancelled) return;
        setListing(messageResult);
        setError(null);
        setNeedsImap(false);
        setRestricted(false);
        setLoadedKey(requestKey);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof MailApiError && err.status === 403) {
          setRestricted(true);
          setNeedsImap(false);
          setError(null);
        } else if (isIncomingNotConfigured(err)) {
          setRestricted(false);
          setNeedsImap(true);
          setError(null);
          setListing(null);
        } else {
          setRestricted(false);
          setNeedsImap(false);
          setError(err instanceof MailApiError ? err.message : "Could not load mailbox.");
        }
        setLoadedKey(requestKey);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, folderQuery, page, requestKey]);

  const viewingOtherFolder = mode === "inbox" && Boolean(folderQuery);
  const inboxAddress = listing?.inboxAddress?.trim() || null;
  const isResendInbox = mode === "inbox" && !folderQuery && Boolean(inboxAddress);
  const title = mode === "sent" ? "Sent" : viewingOtherFolder ? (listing?.folder.name ?? "Mailbox") : "Inbox";
  const description =
    mode === "sent"
      ? "Messages in the IMAP sent folder when Spacemail inbox access is configured."
      : viewingOtherFolder
        ? "Messages in this folder."
        : inboxAddress
          ? `Received messages for ${inboxAddress}.`
          : "Your received messages when Resend inbound or Spacemail IMAP is configured.";

  function changePage(next: number) {
    const params = new URLSearchParams(searchParams);
    params.set("page", String(next));
    setSearchParams(params);
  }

  return (
    <>
      <PageMeta
        title={`${title} | Binaries.nl`}
        description={description}
        canonicalPath={mode === "sent" ? "/app/sent/" : "/app/inbox/"}
      />
      <AppPageContainer width="wide">
        <PageHeader title={title} description={description} />

        {restricted ? (
          <Card>
            <CardContent className="text-sm text-muted-foreground">
              Mailbox access is limited to the super admin.
            </CardContent>
          </Card>
        ) : (
          <div className="flex w-full min-w-0 flex-col gap-4 lg:flex-row lg:items-start">
            {loading && !listing ? (
              <Skeleton className="h-9 w-full lg:h-40 lg:w-44" />
            ) : listing && !isResendInbox ? (
              <FolderNav folders={listing.folders.filter((folder) => folder.selectable)} activePath={listing.folder.path} />
            ) : null}

            <div className="min-w-0 flex-1">
              {loading ? (
                <div className="space-y-3">
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </div>
              ) : needsImap ? (
                <EmptyState
                  icon={mode === "sent" ? Send : Inbox}
                  title={mode === "sent" ? "Sent folder needs IMAP" : "Inbox is not configured"}
                  description={
                    mode === "sent"
                      ? "The Sent folder uses Spacemail IMAP when configured. Outbound messages you send through the app are listed under Sending history."
                      : "Configure RESEND_INBOUND_EMAIL (with a Resend API key that can receive mail) for the sales inbox, or SPACEMAIL_* for Spacemail IMAP."
                  }
                  action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Button asChild>
                        <Link to="/app/settings/">Open Mailbox settings</Link>
                      </Button>
                      {mode === "sent" ? (
                        <Button asChild variant="outline">
                          <Link to="/app/history/">View Sending history</Link>
                        </Button>
                      ) : null}
                    </div>
                  }
                />
              ) : error ? (
                <Card>
                  <CardContent className="text-sm text-destructive">{error}</CardContent>
                </Card>
              ) : listing && listing.messages.length === 0 ? (
                <EmptyState
                  icon={mode === "sent" ? Send : Inbox}
                  title={mode === "sent" ? "No sent messages" : "No messages"}
                  description={
                    mode === "sent"
                      ? "Messages copied to the IMAP sent folder will appear here."
                      : inboxAddress
                        ? `No messages have arrived for ${inboxAddress} yet.`
                        : "This folder is empty."
                  }
                />
              ) : listing ? (
                <MessageList
                  mode={mode}
                  folderPath={listing.folder.path}
                  messages={listing.messages}
                  pagination={listing.pagination}
                  onPage={changePage}
                />
              ) : null}
            </div>
          </div>
        )}
      </AppPageContainer>
    </>
  );
}
