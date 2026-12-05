import { Plus, Upload, ListPlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ContactDialog } from "@/components/recipients/ContactDialog";
import { ContactStats } from "@/components/recipients/ContactStats";
import { ContactsTable } from "@/components/recipients/ContactsTable";
import { RecipientsNav } from "@/components/recipients/RecipientsNav";
import { PageMeta } from "@/components/layout/PageMeta";
import { AppPageContainer } from "@/components/shared/AppPageContainer";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuthorization } from "@/lib/authorization";
import { useAsyncAction } from "@/hooks/useAsyncAction";
import { useAppNotice } from "@/components/notices/AppNotice";
import { Skeleton } from "@/components/ui/skeleton";
import {
  addContactsToList,
  bulkDeleteContacts,
  bulkSubscribeContacts,
  bulkUnsubscribeContacts,
  createContact,
  createContactList,
  deleteContact,
  fetchContactLists,
  fetchContactStats,
  fetchContacts,
  RecipientsApiError,
  subscribeContact,
  type BulkContactTarget,
  type BulkMatchFilters,
  type Contact,
  type ContactInput,
  type ContactList,
  unsubscribeContact,
  updateContact,
} from "@/lib/recipients-api";

const PAGE_SIZE = 25;

type SelectionState =
  | { mode: "ids"; ids: Set<string> }
  | { mode: "matching"; total: number; filters: BulkMatchFilters };

export function RecipientsPage() {
  const { can, allowListCreation } = useAuthorization();
  const { notify } = useAppNotice();
  const bulkAction = useAsyncAction("Bulk action failed");
  const deleteAction = useAsyncAction("Could not delete contact");
  const createListAction = useAsyncAction("Could not create list");
  const addToListAction = useAsyncAction("Could not add to list");
  const rowAction = useAsyncAction("Subscribe failed");
  const [stats, setStats] = useState<Awaited<ReturnType<typeof fetchContactStats>>["stats"] | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [lists, setLists] = useState<ContactList[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchKey, setFetchKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 });
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [status, setStatus] = useState<"subscribed" | "unsubscribed" | "">("");
  const [listId, setListId] = useState("");
  const [selection, setSelection] = useState<SelectionState>({ mode: "ids", ids: new Set() });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Contact | null>(null);
  const [listDialogOpen, setListDialogOpen] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [addToListOpen, setAddToListOpen] = useState(false);
  const [targetListId, setTargetListId] = useState("");
  const [addToListTarget, setAddToListTarget] = useState<BulkContactTarget | null>(null);
  const [addToListCount, setAddToListCount] = useState(0);
  const [bulkPendingLabel, setBulkPendingLabel] = useState("Working…");
  const actionsBusy =
    bulkAction.pending || deleteAction.pending || createListAction.pending || addToListAction.pending || rowAction.pending;

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    setSelection({ mode: "ids", ids: new Set() });
  }, [debouncedQ, status, listId]);

  const fetchData = useCallback(() => {
    return Promise.all([
      fetchContactStats("all"),
      fetchContacts({
        page,
        limit: PAGE_SIZE,
        q: debouncedQ.trim() || undefined,
        status: status || undefined,
        listId: listId || undefined,
        scope: "all",
      }),
      fetchContactLists(),
    ]).then(([statsRes, contactsRes, listsRes]) => {
      setStats(statsRes.stats);
      setContacts(contactsRes.contacts);
      setPagination(contactsRes.pagination);
      setLists(listsRes.lists);
      setError(null);
    });
  }, [page, debouncedQ, status, listId]);

  const reload = useCallback(() => {
    setFetchKey((key) => key + 1);
    setLoading(true);
    fetchData()
      .catch((err) => {
        setError(err instanceof RecipientsApiError ? err.message : "Failed to load contacts");
      })
      .finally(() => setLoading(false));
  }, [fetchData]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchData()
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof RecipientsApiError ? err.message : "Failed to load contacts");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchData, fetchKey]);

  const manageableOnPage = useMemo(
    () => contacts.filter((contact) => contact.canManage),
    [contacts],
  );

  const currentFilters = useMemo((): BulkMatchFilters => {
    const filters: BulkMatchFilters = { matchAll: true, scope: "all" };
    if (debouncedQ.trim()) filters.q = debouncedQ.trim();
    if (status) filters.status = status;
    if (listId) filters.listId = listId;
    return filters;
  }, [debouncedQ, status, listId]);

  const selectedIds = selection.mode === "ids" ? selection.ids : new Set<string>();
  const selectedCount = selection.mode === "matching" ? selection.total : selection.ids.size;
  const matchingMode = selection.mode === "matching";

  const allSelected = useMemo(
    () =>
      matchingMode
        ? manageableOnPage.length > 0
        : manageableOnPage.length > 0 && manageableOnPage.every((contact) => selectedIds.has(contact.id)),
    [manageableOnPage, matchingMode, selectedIds],
  );

  const showSelectAllMatching =
    !matchingMode &&
    allSelected &&
    pagination.total > manageableOnPage.length &&
    selectedIds.size < pagination.total;

  const bulkTarget = (): BulkContactTarget | null => {
    if (selection.mode === "matching") return selection.filters;
    if (selection.ids.size === 0) return null;
    return { contactIds: Array.from(selection.ids) };
  };

  const clearSelection = () => setSelection({ mode: "ids", ids: new Set() });

  const handleSave = async (input: ContactInput) => {
    if (editing) {
      await updateContact(editing.id, input);
    } else {
      await createContact(input);
    }
    reload();
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const result = await deleteAction.run(() => deleteContact(pendingDelete.id));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    setPendingDelete(null);
    notify({ tone: "success", message: "Contact deleted." });
    reload();
  };

  const handleCreateList = async () => {
    const result = await createListAction.run(() => createContactList({ name: newListName }));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    setListDialogOpen(false);
    setNewListName("");
    notify({ tone: "success", message: "List created." });
    reload();
  };

  const openAddToListDialog = (target: BulkContactTarget, count: number) => {
    if (count === 0) return;
    setAddToListTarget(target);
    setAddToListCount(count);
    setTargetListId("");
    addToListAction.clearError();
    setAddToListOpen(true);
  };

  const handleBulkAddToList = async () => {
    if (!targetListId || !addToListTarget) return;
    const result = await addToListAction.run(() => addContactsToList(targetListId, addToListTarget));
    if (!result.ok) return;
    setAddToListOpen(false);
    setAddToListTarget(null);
    setAddToListCount(0);
    clearSelection();
    const added = result.value.added;
    const skipped = typeof result.value.skipped === "number" ? result.value.skipped : 0;
    const message =
      `Added ${added} contact${added === 1 ? "" : "s"} to the list` +
      (skipped > 0 ? ` (${skipped} already members).` : ".");
    setActionMessage(message);
    notify({ tone: "success", message });
    reload();
  };

  const selectAllMatching = () => {
    setActionMessage(null);
    setSelection({ mode: "matching", total: pagination.total, filters: currentFilters });
  };

  const handleBulkSubscribe = async () => {
    const target = bulkTarget();
    if (!target) return;
    setActionMessage(null);
    setBulkPendingLabel("Subscribing…");
    const result = await bulkAction.run(() => bulkSubscribeContacts(target));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    const skipped = Array.isArray(result.value.skipped)
      ? result.value.skipped.length
      : (result.value.skipped ?? 0);
    const message =
      skipped > 0
        ? `Subscribed ${result.value.updated}. Skipped ${skipped} suppressed contact${skipped === 1 ? "" : "s"}.`
        : `Subscribed ${result.value.updated} contact${result.value.updated === 1 ? "" : "s"}.`;
    setActionMessage(message);
    notify({ tone: "success", message });
    clearSelection();
    reload();
  };

  const handleBulkUnsubscribe = async () => {
    const target = bulkTarget();
    if (!target) return;
    setActionMessage(null);
    setBulkPendingLabel("Unsubscribing…");
    const result = await bulkAction.run(() => bulkUnsubscribeContacts(target));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    const message = `Unsubscribed ${result.value.updated} contact${result.value.updated === 1 ? "" : "s"}.`;
    setActionMessage(message);
    notify({ tone: "success", message });
    clearSelection();
    reload();
  };

  const handleBulkDelete = async () => {
    const target = bulkTarget();
    if (!target) return;
    setActionMessage(null);
    setBulkPendingLabel("Deleting…");
    const result = await bulkAction.run(() => bulkDeleteContacts(target));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    const message = `Deleted ${result.value.deleted} contact${result.value.deleted === 1 ? "" : "s"}.`;
    setActionMessage(message);
    notify({ tone: "success", message });
    clearSelection();
    reload();
  };

  const handleSubscribeOne = async (contact: Contact) => {
    setActionMessage(null);
    const result = await rowAction.run(() => subscribeContact(contact.id));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    reload();
  };

  const handleUnsubscribeOne = async (contact: Contact) => {
    setActionMessage(null);
    const result = await rowAction.run(() => unsubscribeContact(contact.id));
    if (!result.ok) {
      if (!result.skipped) setActionMessage(result.error);
      return;
    }
    reload();
  };

  const canBulkManage = matchingMode || selectedIds.size > 0;

  return (
    <>
      <PageMeta title="Recipients | Binaries.nl" description="Manage contacts and lists." canonicalPath="/app/recipients/" />
      <AppPageContainer>
        <PageHeader
          title="Recipients"
          description="Manage your contacts and recipient lists."
          actions={
            <>
              {can("contacts.create") ? (
                <Button
                  onClick={() => {
                    setEditing(null);
                    setDialogOpen(true);
                  }}
                >
                  <Plus /> Add contact
                </Button>
              ) : null}
              {can("contacts.import") ? (
                <Button variant="outline" asChild>
                  <Link to="/app/recipients/import/">
                    <Upload /> Import CSV
                  </Link>
                </Button>
              ) : null}
              {can("lists.create") && allowListCreation ? (
                <Button variant="outline" onClick={() => setListDialogOpen(true)}>
                  <ListPlus /> Create list
                </Button>
              ) : null}
            </>
          }
        />

        <RecipientsNav />
        <ContactStats stats={stats} loading={loading && !stats} />

        <Card>
          <CardContent className="space-y-4 py-5">
            <div className="flex flex-col gap-3 md:flex-row md:items-end">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="contact-search">Search</Label>
                <Input
                  id="contact-search"
                  value={q}
                  onChange={(e) => {
                    setPage(1);
                    setQ(e.target.value);
                  }}
                  placeholder="Email, name, or company"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="status-filter">Status</Label>
                <select
                  id="status-filter"
                  className="flex h-9 w-full min-w-[10rem] rounded-md border border-input bg-transparent px-3 text-sm"
                  value={status}
                  onChange={(e) => {
                    setPage(1);
                    setStatus(e.target.value as "subscribed" | "unsubscribed" | "");
                  }}
                >
                  <option value="">All</option>
                  <option value="subscribed">Subscribed</option>
                  <option value="unsubscribed">Not subscribed</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="list-filter">List</Label>
                <select
                  id="list-filter"
                  className="flex h-9 w-full min-w-[10rem] rounded-md border border-input bg-transparent px-3 text-sm"
                  value={listId}
                  onChange={(e) => {
                    setPage(1);
                    setListId(e.target.value);
                  }}
                >
                  <option value="">All lists</option>
                  {lists.map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedCount > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
                <span>
                  {selectedCount} selected
                  {matchingMode ? " (all matching)" : ""}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actionsBusy}
                  onClick={() => {
                    const target = bulkTarget();
                    if (target) openAddToListDialog(target, selectedCount);
                  }}
                >
                  Add to list
                </Button>
                {canBulkManage ? (
                  <Button
                    size="sm"
                    variant="outline"
                    pending={bulkAction.pending && bulkPendingLabel === "Subscribing…"}
                    pendingLabel="Subscribing…"
                    disabled={actionsBusy}
                    onClick={() => void handleBulkSubscribe()}
                  >
                    Subscribe
                  </Button>
                ) : null}
                {canBulkManage ? (
                  <Button
                    size="sm"
                    variant="outline"
                    pending={bulkAction.pending && bulkPendingLabel === "Unsubscribing…"}
                    pendingLabel="Unsubscribing…"
                    disabled={actionsBusy}
                    onClick={() => void handleBulkUnsubscribe()}
                  >
                    Unsubscribe
                  </Button>
                ) : null}
                {canBulkManage ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    pending={bulkAction.pending && bulkPendingLabel === "Deleting…"}
                    pendingLabel="Deleting…"
                    disabled={actionsBusy}
                    onClick={() => void handleBulkDelete()}
                  >
                    Delete
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" disabled={actionsBusy} onClick={clearSelection}>
                  Clear selection
                </Button>
              </div>
            ) : null}

            {showSelectAllMatching ? (
              <div className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
                All {manageableOnPage.length} contacts on this page are selected.{" "}
                <button type="button" className="font-medium text-foreground underline" onClick={selectAllMatching}>
                  Select all {pagination.total} matching contacts
                </button>
              </div>
            ) : null}

            {actionMessage ? <p className="text-sm text-muted-foreground">{actionMessage}</p> : null}

            {loading ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : error ? (
              <p className="text-sm text-destructive">{error}</p>
            ) : contacts.length === 0 ? (
              <EmptyState
                title={q || status || listId ? "No matching recipients" : "No recipients yet"}
                description={
                  q || status || listId
                    ? "Try changing or clearing your filters."
                    : "Add a contact or import a CSV to get started."
                }
                action={
                  q || status || listId ? (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setQ("");
                        setDebouncedQ("");
                        setStatus("");
                        setListId("");
                        setPage(1);
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <ContactsTable
                contacts={contacts}
                selectedIds={
                  matchingMode ? new Set(manageableOnPage.map((c) => c.id)) : selectedIds
                }
                selectable={(contact) => contact.canManage}
                onToggleSelect={(id) => {
                  setSelection((prev) => {
                    const base =
                      prev.mode === "ids" ? new Set(prev.ids) : new Set(manageableOnPage.map((c) => c.id));
                    if (base.has(id)) base.delete(id);
                    else base.add(id);
                    return { mode: "ids", ids: base };
                  });
                }}
                onToggleSelectAll={() => {
                  if (allSelected) {
                    clearSelection();
                  } else {
                    setSelection({ mode: "ids", ids: new Set(manageableOnPage.map((c) => c.id)) });
                  }
                }}
                allSelected={allSelected}
                onEdit={(contact) => {
                  setEditing(contact);
                  setDialogOpen(true);
                }}
                onDelete={setPendingDelete}
                onSubscribe={(contact) => void handleSubscribeOne(contact)}
                onUnsubscribe={(contact) => void handleUnsubscribeOne(contact)}
                onAddToList={(contact) => openAddToListDialog({ contactIds: [contact.id] }, 1)}
              />
            )}

            {pagination.total > 0 ? (
              <div className="flex items-center justify-between gap-3 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">
                  Page {pagination.page} of {pagination.totalPages} · {pagination.total} contacts
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pagination.totalPages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </AppPageContainer>

      <ContactDialog open={dialogOpen} onOpenChange={setDialogOpen} contact={editing} onSave={handleSave} />

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete contact?</AlertDialogTitle>
            <AlertDialogDescription>
              This contact will be removed from your contact database. Suppression records for compliance are retained
              separately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteAction.pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              pending={deleteAction.pending}
              pendingLabel="Deleting…"
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              Delete contact
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={listDialogOpen} onOpenChange={setListDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create list</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="new-list-name">List name</Label>
            <Input id="new-list-name" value={newListName} onChange={(e) => setNewListName(e.target.value)} />
          </div>
          {createListAction.error ? (
            <p className="text-sm text-destructive" role="alert">
              {createListAction.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => void handleCreateList()}
              disabled={!newListName.trim()}
              pending={createListAction.pending}
              pendingLabel="Creating…"
            >
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={addToListOpen}
        onOpenChange={(open) => {
          setAddToListOpen(open);
          if (!open) {
            setAddToListTarget(null);
            setAddToListCount(0);
            addToListAction.clearError();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add to list</DialogTitle>
            <DialogDescription>
              {addToListCount === 1
                ? "Choose a list for this contact."
                : `Choose a list for ${addToListCount} contacts.`}
            </DialogDescription>
          </DialogHeader>
          <select
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            value={targetListId}
            onChange={(e) => setTargetListId(e.target.value)}
            aria-label="Select list"
            disabled={addToListAction.pending}
          >
            <option value="">Select a list</option>
            {lists
              .filter((list) => list.canAddContacts)
              .map((list) => (
                <option key={list.id} value={list.id}>
                  {list.name}
                </option>
              ))}
          </select>
          {addToListAction.error ? (
            <p className="text-sm text-destructive" role="alert">
              {addToListAction.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => void handleBulkAddToList()}
              disabled={!targetListId || !addToListTarget}
              pending={addToListAction.pending}
              pendingLabel="Adding…"
            >
              Add to list
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
