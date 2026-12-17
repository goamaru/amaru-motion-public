"use client";

import {parseAddressHeader} from "@/lib/email-addresses";
import {CrmAddress} from "@/components/crm/CrmProvider";
import { useMemo, useState } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { messageParticipantEmails } from "@/lib/email-thread-stack";

interface MessageRecipientDetailsProps {
  summary: string;
  senderName: string;
  senderEmail: string;
  fromHeader?: string;
  toHeader: string;
  ccHeader?: string;
  time: string;
}

/** Gmail-style disclosure for the real From/To/Cc header fields. */
export function MessageRecipientDetails({
  summary,
  senderName,
  senderEmail,
  fromHeader,
  toHeader,
  ccHeader,
  time,
}: MessageRecipientDetailsProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const participantEmails = useMemo(
    () => messageParticipantEmails({ senderEmail, toHeader, ccHeader }),
    [ccHeader, senderEmail, toHeader]
  );
  const resolvedFrom =
    fromHeader?.trim() || `${senderName} <${senderEmail}>`;

  return (
    <div className="message-recipient-details">
      <button
        type="button"
        className="message-recipient-trigger"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} recipient details`}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{summary}</span>
        <ChevronDown
          size={12}
          aria-hidden
          style={{ transform: open ? "rotate(180deg)" : undefined }}
        />
      </button>

      {open && (
        <div
          className="message-recipient-popover"
          role="region"
          aria-label="Message recipient details"
        >
          <dl>
            <div>
              <dt>from:</dt>
              <dd><CrmAddress email={senderEmail} name={resolvedFrom}/></dd>
            </div>
            <div>
              <dt>to:</dt>
              <dd><AddressList header={toHeader}/></dd>
            </div>
            {ccHeader && (
              <div>
                <dt>cc:</dt>
                <dd><AddressList header={ccHeader}/></dd>
              </div>
            )}
            <div>
              <dt>date:</dt>
              <dd>{time}</dd>
            </div>
          </dl>

          {participantEmails.length > 0 && (
            <button
              type="button"
              className="message-recipient-copy-all"
              onClick={() => {
                if (!navigator.clipboard) return;
                void navigator.clipboard
                  .writeText(participantEmails.join(", "))
                  .then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1800);
                  })
                  .catch(() => setCopied(false));
              }}
            >
              {copied ? (
                <Check size={13} aria-hidden />
              ) : (
                <Copy size={13} aria-hidden />
              )}
              {copied
                ? `${participantEmails.length} addresses copied`
                : `Copy all ${participantEmails.length} participant emails`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AddressList({header}:{header:string}){const addresses=parseAddressHeader(header);return addresses.length?<>{addresses.map((part,i)=><span key={`${part.email}:${i}`}>{i?", ":""}<CrmAddress email={part.email} name={part.raw}/></span>)}</>:<>{header||"—"}</>;}
