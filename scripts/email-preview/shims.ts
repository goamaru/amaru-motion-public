export const useRouter = () => ({ refresh() {}, push() {} });
export const useSession = () => ({ data: { user: { email: "reader@example.test", name: "Reader Person" } } });
export const signIn = () => Promise.resolve();
export const useOptionalCrm = () => null;
export const useCrm = () => null;
export const useCrmResource = () => ({ data: null, error: null });
export const ResourceError = () => null;
export const CrmAddress = ({ name, email }: { name?: string; email?: string }) => name || email || "";
