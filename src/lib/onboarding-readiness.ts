export interface OnboardingReadinessFields {
  clientName: string;
  clientEmail: string;
  scope: string;
  fee: string;
  invoiceLink: string;
  calendarLink: string;
}

function hasValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function getOnboardingReadiness(fields: OnboardingReadinessFields) {
  const missingIdentity: string[] = [];
  if (!fields.clientName.trim()) missingIdentity.push("client name");
  if (!hasValidEmail(fields.clientEmail)) missingIdentity.push("valid client email");

  const missingAgreement = [...missingIdentity];
  if (!fields.scope.trim()) missingAgreement.push("scope of work");
  if (!fields.fee.trim()) missingAgreement.push("fee");

  const missingEmail = [...missingAgreement];
  if (!fields.invoiceLink.trim()) missingEmail.push("invoice link");
  if (!fields.calendarLink.trim()) missingEmail.push("calendar link");

  return {
    identityReady: missingIdentity.length === 0,
    agreementReady: missingAgreement.length === 0,
    emailReady: missingEmail.length === 0,
    missingIdentity,
    missingAgreement,
    missingEmail,
  };
}
