// Preview-only substitutes for app navigation and the CRM context.
export const useRouter = () => ({ push: () => {}, refresh: () => {} });
export const useCrm = () => ({ open: () => {} });
export const useOptionalCrm = useCrm;
export const CrmAddress = ({ email, name }: { email: string; name?: string }) => name || email;
