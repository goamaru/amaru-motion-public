"use client";

import { Minus, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { DEFAULT_EMAIL_TEXT_SIZE, MIN_EMAIL_TEXT_SIZE, MAX_EMAIL_TEXT_SIZE } from "@/lib/use-email-text-size";

export function EmailTextSize({ size, onChange }: { size: number; onChange: (size: number) => void }) {
  return <Popover>
    <PopoverTrigger className="email-text-size-trigger" aria-label="Email text size" title="Email text size">Aa</PopoverTrigger>
    <PopoverContent align="end" className="email-text-size-popover">
      <PopoverTitle>Email text size</PopoverTitle>
      <div className="email-text-size-controls">
        <button type="button" aria-label="Decrease email text size" disabled={size <= MIN_EMAIL_TEXT_SIZE} onClick={() => onChange(size - 1)}><Minus size={16} aria-hidden="true" /></button>
        <output aria-live="polite" aria-label="Current email text size">{size} px</output>
        <button type="button" aria-label="Increase email text size" disabled={size >= MAX_EMAIL_TEXT_SIZE} onClick={() => onChange(size + 1)}><Plus size={16} aria-hidden="true" /></button>
      </div>
      <PopoverDescription>For reading and writing on this device.</PopoverDescription>
      <button type="button" className="email-text-size-reset" disabled={size === DEFAULT_EMAIL_TEXT_SIZE} onClick={() => onChange(DEFAULT_EMAIL_TEXT_SIZE)}>Reset to default</button>
    </PopoverContent>
  </Popover>;
}
