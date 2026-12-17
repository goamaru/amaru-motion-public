"use client";

import { useEffect, useRef } from "react";

export function GoogleReauthSubmit() {
  const submitRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    submitRef.current?.click();
  }, []);

  return (
    <button
      ref={submitRef}
      type="submit"
      className="hidden"
      tabIndex={-1}
      aria-hidden="true"
    >
      Continue
    </button>
  );
}
