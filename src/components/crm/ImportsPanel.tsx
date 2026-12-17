"use client";
import { useState } from "react";
import { readImportFile } from "@/lib/crm/imports/browser";
import type { ImportRow, ImportSource } from "@/lib/crm/imports/types";
import { crmApi } from "./api";
import { useCrm, ResourceError } from "./CrmProvider";
import { buttonClass, inputClass } from "./ui/Field";
const sources: Record<ImportSource, string> = {
  tracker: "Tracker + Outreach Playbook (.xlsx or CSV)",
  linkedin_connections: "LinkedIn Connections.csv",
  linkedin_messages: "LinkedIn messages.csv",
  linkedin_invitations: "LinkedIn Invitations.csv",
  attio_people: "Attio people CSV",
  attio_companies: "Attio companies CSV",
  attio_deals: "Attio deals CSV",
};
export function ImportsPanel() {
  const crm = useCrm(),
    [source, setSource] = useState<ImportSource>("tracker"),
    [rows, setRows] = useState<ImportRow[]>([]),
    [fileName, setFileName] = useState(""),
    [ownName, setOwnName] = useState(""),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(0),
    [results, setResults] = useState<
      Array<{ key: string; status: string; error?: string }>
    >([]),
    [error, setError] = useState("");
  async function importAll() {
    setBusy(true);
    setError("");
    setResults([]);
    setDone(0);
    try {
      for (let i = 0; i < rows.length; ) {
        let batch = rows.slice(i, i + 100);
        while (
          new Blob([JSON.stringify({ source, rows: batch })]).size >
            3_500_000 &&
          batch.length > 1
        )
          batch = batch.slice(0, Math.ceil(batch.length / 2));
        const result = await crmApi<{
          results: Array<{ key: string; status: string; error?: string }>;
        }>("imports", { source, rows: batch });
        setResults((all) => [...all, ...result.results]);
        i += batch.length;
        setDone(i);
      }
      crm.invalidate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="crm-settings-section">
      <h2>Bring in your relationships</h2>
      <p>
        Your file is parsed in this browser. Review the rows before importing.
        Reusing the same source rows updates their mapped records.
      </p>
      <label>
        Source
        <select
          className={inputClass}
          value={source}
          disabled={busy}
          onChange={(e) => {
            setSource(e.target.value as ImportSource);
            setRows([]);
            setResults([]);
          }}
        >
          {Object.entries(sources).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {["linkedin_messages", "linkedin_invitations"].includes(source) && (
        <label>
          Your LinkedIn display name
          <input
            className={inputClass}
            value={ownName}
            disabled={busy}
            onChange={(e) => {
              setOwnName(e.target.value);
              setRows([]);
            }}
            placeholder="Exactly as shown in the export"
          />
        </label>
      )}
      <input
        key={source + ownName}
        aria-label="Choose import file"
        type="file"
        accept={source === "tracker" ? ".xlsx,.csv" : ".csv"}
        disabled={busy}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setError("");
          setResults([]);
          try {
            setRows(await readImportFile(file, source, ownName));
            setFileName(file.name);
          } catch (error) {
            setRows([]);
            setError((error as Error).message);
          }
        }}
      />
      {rows.length > 0 && (
        <>
          <p>
            <strong>{fileName}</strong> · {rows.length} rows · First 10 shown
          </p>
          <div className="crm-table-scroll">
            <table className="crm-table">
              <thead>
                <tr>
                  <th>Person / deal</th>
                  <th>Company</th>
                  <th>Identity</th>
                  <th>Direction</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 10).map((row, i) => (
                  <tr key={i}>
                    <td>{row.name || "Company only"}</td>
                    <td>{row.company || "—"}</td>
                    <td>
                      {row.email ||
                        row.linkedin ||
                        row.phone ||
                        "Name only: may need review"}
                    </td>
                    <td>
                      {source.startsWith("linkedin_")
                        ? row.direction === "out"
                          ? "Sent by you"
                          : "Received"
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className={buttonClass("primary")}
            disabled={busy}
            onClick={() => void importAll()}
          >
            {busy
              ? `Importing ${done} / ${rows.length}…`
              : `Import ${rows.length} rows`}
          </button>
        </>
      )}
      {source === "linkedin_connections" && (
        <p className="crm-muted">
          Connections enrich exact matches already in your CRM. Unmatched
          connections are skipped.
        </p>
      )}
      {results.length > 0 && (
        <div role="status">
          <p>
            {
              results.filter((r) => ["imported", "updated"].includes(r.status))
                .length
            }{" "}
            saved ·{" "}
            {
              results.filter((r) => !["imported", "updated"].includes(r.status))
                .length
            }{" "}
            skipped or need review
          </p>
          <details>
            <summary>Row results</summary>
            <ul>
              {results.map((r, i) => (
                <li key={i}>
                  Row {i + 1}: {r.error || r.status.replaceAll("_", " ")}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      <ResourceError message={error} />
    </section>
  );
}
