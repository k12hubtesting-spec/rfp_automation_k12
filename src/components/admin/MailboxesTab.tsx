"use client";

import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { PasswordInput } from "@/components/PasswordInput";
import { formatIstDate } from "@/lib/formatDate";
import {
  type AdminTabActionHelpers,
  type ConnectionRow,
  type EmailSourceRow,
  readApiJson,
} from "./types";

interface MailboxesTabProps extends AdminTabActionHelpers {
  emailSources: EmailSourceRow[];
  connections: ConnectionRow[];
}

export function MailboxesTab({
  emailSources,
  connections,
  isActionBusy,
  runAction,
  setMessage,
  reload,
}: MailboxesTabProps) {
  const [emConnId, setEmConnId] = useState("");
  const [emName, setEmName] = useState("");
  const [emHost, setEmHost] = useState("");
  const [emPort, setEmPort] = useState("993");
  const [emUser, setEmUser] = useState("");
  const [emPass, setEmPass] = useState("");
  const [emFolder, setEmFolder] = useState("INBOX");
  const [emDsSenders, setEmDsSenders] = useState("alerts@demandstar.com");
  const [emBnSenders, setEmBnSenders] = useState("noreply@bidnetdirect.com");

  return (
    <div className="space-y-5">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runAction("add_mailbox", async () => {
            setMessage("");
            const res = await fetch("/api/admin/email-sources", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                connectionId: Number(emConnId || connections[0]?.id),
                sourceKey: "multi",
                name: emName,
                imapHost: emHost,
                imapPort: Number(emPort) || 993,
                imapTls: true,
                username: emUser,
                password: emPass,
                folder: emFolder || "INBOX",
                senderRules: {
                  demandstar: emDsSenders
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                  bidnet: emBnSenders
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                },
              }),
            });
            const json = await readApiJson(res);
            if (!res.ok) {
              throw new Error(
                typeof json.error === "string"
                  ? json.error
                  : JSON.stringify(json.error || `HTTP ${res.status}`)
              );
            }
            setEmName("");
            setEmHost("");
            setEmUser("");
            setEmPass("");
            setMessage(
              `Added mailbox ${(json.emailSource as { name?: string } | undefined)?.name ?? ""}`
            );
            reload();
          });
        }}
        className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 space-y-3"
      >
        <div className="font-semibold text-slate-900">Add IMAP Alert Mailbox (Read-Only)</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <select
            value={emConnId}
            onChange={(e) => setEmConnId(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          >
            <option value="">Owner Connection (Default first)</option>
            {connections.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name} ({c.ownerEmail})
              </option>
            ))}
          </select>
          <input
            required
            placeholder="Mailbox Label (e.g. Alerts Inbox)"
            value={emName}
            onChange={(e) => setEmName(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
          <input
            required
            placeholder="IMAP Host (e.g. imap.gmail.com)"
            value={emHost}
            onChange={(e) => setEmHost(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
          <input
            required
            placeholder="Port (993)"
            value={emPort}
            onChange={(e) => setEmPort(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
          <input
            required
            placeholder="IMAP Username"
            value={emUser}
            onChange={(e) => setEmUser(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
          <PasswordInput
            required
            placeholder="App Password (stored encrypted)"
            autoComplete="new-password"
            value={emPass}
            onChange={(e) => setEmPass(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-md"
          />
          <input
            placeholder="Folder (INBOX)"
            value={emFolder}
            onChange={(e) => setEmFolder(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
          <input
            placeholder="DemandStar senders (comma-separated)"
            value={emDsSenders}
            onChange={(e) => setEmDsSenders(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
          <input
            placeholder="BidNet senders (comma-separated)"
            value={emBnSenders}
            onChange={(e) => setEmBnSenders(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-md"
          />
        </div>
        <button
          type="submit"
          disabled={isActionBusy("add_mailbox")}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-sky-600 text-white rounded-md disabled:opacity-50 cursor-pointer"
        >
          {isActionBusy("add_mailbox") ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Plus className="w-3.5 h-3.5" />
          )}{" "}
          {isActionBusy("add_mailbox") ? "Adding..." : "Add Mailbox"}
        </button>
      </form>

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden divide-y divide-slate-200/80">
        {emailSources.length === 0 ? (
          <div className="p-6 text-sm text-slate-500 text-center">
            No IMAP alert mailboxes configured yet.
          </div>
        ) : (
          emailSources.map((m) => (
            <div key={m.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-sm text-slate-900">
                  {m.name} ({m.imapHost}:{m.imapPort} / {m.folder})
                </div>
                <div className="text-slate-600">
                  Owner: {m.ownerEmail ?? "—"} · User: {m.username} · Password: {m.passwordMasked}
                </div>
                <div className="text-slate-600">
                  Last poll: {m.lastPollAt ? formatIstDate(m.lastPollAt) : "Never"} · Processed:{" "}
                  {m.emailsProcessed} · Last UID: {m.lastUid}
                </div>
                {m.lastError && <div className="text-red-700">Error: {m.lastError}</div>}
              </div>
              <div className="flex items-center gap-2">
                <button
                  disabled={isActionBusy(`test_mailbox_${m.id}`)}
                  onClick={() =>
                    void runAction(`test_mailbox_${m.id}`, async () => {
                      const res = await fetch(`/api/admin/email-sources/${m.id}/test`, {
                        method: "POST",
                      });
                      const j = await readApiJson(res);
                      if (!res.ok) {
                        throw new Error(
                          String(j.error || `Mailbox test failed (HTTP ${res.status})`)
                        );
                      }
                      setMessage(JSON.stringify(j));
                    })
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md cursor-pointer"
                >
                  {isActionBusy(`test_mailbox_${m.id}`) && (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  )}
                  {isActionBusy(`test_mailbox_${m.id}`) ? "Testing..." : "Test connection"}
                </button>
                <button
                  disabled={isActionBusy(`poll_mailbox_${m.id}`)}
                  onClick={() =>
                    void runAction(`poll_mailbox_${m.id}`, async () => {
                      const res = await fetch(`/api/admin/email-sources/${m.id}/test?action=poll`, {
                        method: "POST",
                      });
                      const j = await readApiJson(res);
                      if (!res.ok) {
                        throw new Error(
                          String(j.error || `Mailbox poll failed (HTTP ${res.status})`)
                        );
                      }
                      setMessage(JSON.stringify(j));
                      reload();
                    })
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-sky-600 text-white disabled:opacity-50 rounded-md cursor-pointer"
                >
                  {isActionBusy(`poll_mailbox_${m.id}`) && (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  )}
                  {isActionBusy(`poll_mailbox_${m.id}`) ? "Polling..." : "Poll now"}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
