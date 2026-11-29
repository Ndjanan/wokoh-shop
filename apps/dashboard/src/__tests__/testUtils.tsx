import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthContext, type AuthValue } from "../auth/AuthProvider";
import { ToastProvider } from "../components/toast";
import type { Me } from "../lib/types";

export const baseMe = (over: Partial<Me> = {}): Me => ({
  user_id: "u1", role: "member", is_staff: false, whatsapp: null, bot: { id: "b1", name: "Bot", welcome_message: "Bonjour", is_enabled: false, status: "draft", paused_reason: null },
  business: { id: "m1", business_name: "Boutique Élégance", business_type: null, phone: null, city: null, address: null, tone: "amical", momo_number: null, payment_link: null, payment_instructions: null, levels_enabled: { faq: true, catalog: true, ai: true } },
  onboarding: { steps: { business: true, payment: false, product: false, faq: false, whatsapp: false, activated: false }, completed: 1, total: 6, done: false }, ...over
});

export function renderApp(ui: ReactElement, opts: { path?: string; route?: string; auth?: Partial<AuthValue>; wrap?: (children: ReactNode) => ReactNode } = {}) {
  const auth: AuthValue = { session: { user: { id: "u1" } } as never, loading: false, me: baseMe(), meError: null, refreshMe: async () => null, signOut: async () => {}, ...opts.auth };
  const body = (
    <AuthContext.Provider value={auth}><ToastProvider>
      <MemoryRouter initialEntries={[opts.path ?? "/"]}>
        <Routes><Route path={opts.route ?? "*"} element={ui} /><Route path="*" element={<div>autre page</div>} /></Routes>
      </MemoryRouter>
    </ToastProvider></AuthContext.Provider>
  );
  return render(opts.wrap ? <>{opts.wrap(body)}</> : body);
}

