import { CalendarDays, CircleHelp, CreditCard, LayoutDashboard, LogOut, MessageCircle, MoreHorizontal, Package, Settings, ShieldCheck, ShoppingBag } from "lucide-react";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { SummaryProvider, useSummary } from "./SummaryContext";
import { BRAND, BRAND_INITIAL } from "../lib/brand";

const mainTabs = [
  { to: "/", label: "Accueil", icon: LayoutDashboard, end: true },
  { to: "/commandes", label: "Commandes", icon: ShoppingBag },
  { to: "/conversations", label: "Messages", icon: MessageCircle },
  { to: "/catalogue", label: "Catalogue", icon: Package },
  { to: "/plus", label: "Plus", icon: MoreHorizontal }
];
const sideExtra = [
  { to: "/rendez-vous", label: "Rendez-vous", icon: CalendarDays },
  { to: "/faq", label: "Questions (FAQ)", icon: CircleHelp },
  { to: "/parametres", label: "Paramètres", icon: Settings }
];

function Dot({ n }: { n: number }) {
  return n > 0 ? <span aria-label={`${n} à traiter`} className="absolute -right-2 -top-1 grid h-5 min-w-[20px] place-items-center rounded-full bg-red-600 px-1 text-xs font-bold text-white">{n > 9 ? "9+" : n}</span> : null;
}

function Shell() {
  const { me, signOut } = useAuth();
  const { summary } = useSummary();
  const badge = (to: string) => (to === "/conversations" ? summary?.handover_waiting ?? 0 : to === "/commandes" ? summary?.orders_awaiting_payment ?? 0 : 0);
  const side = [...mainTabs.filter((t) => t.to !== "/plus"), ...sideExtra];

  return (
    <div className="min-h-screen md:flex">
      {/* Menu latéral : ordinateur et tablette — marine du pied de page du site */}
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col bg-navy p-4 text-[#B7C2DD] md:flex">
        <div className="mb-5 flex items-center gap-2.5 px-2"><span className="grid h-9 w-9 place-items-center rounded-[10px] bg-brand-700 text-lg font-extrabold text-white">{BRAND_INITIAL}</span><span className="truncate text-xl font-extrabold tracking-tight text-white">{BRAND}</span></div>
        <div className="mb-4 rounded-xl bg-white/10 px-3 py-2"><b className="block truncate text-white">{me?.business?.business_name}</b><span className="flex items-center gap-1.5 text-sm"><i className={`h-2 w-2 rounded-full ${me?.bot?.is_enabled ? "bg-emerald-400" : "bg-slate-400"}`} />{me?.bot?.is_enabled ? "Assistant actif" : "Assistant en pause"}</span></div>
        <nav className="grid gap-1" aria-label="Navigation principale">
          {side.map(({ to, label, icon: Icon, ...r }) => (
            <NavLink key={to} to={to} end={"end" in r} className={({ isActive }) => `flex min-h-[48px] items-center gap-3 rounded-xl px-3 font-semibold transition ${isActive ? "bg-brand-700 text-white shadow-[0_8px_20px_rgba(31,91,255,.35)]" : "hover:bg-white/10 hover:text-white"}`}>
              <span className="relative"><Icon size={20} /><Dot n={badge(to)} /></span>{label}
            </NavLink>
          ))}
        </nav>
        <button onClick={signOut} className="btn mt-auto border-[1.5px] border-white/20 text-white hover:bg-white/10"><LogOut size={18} /> Me déconnecter</button>
      </aside>

      <div className="min-w-0 flex-1 md:ml-64">
        {/* En-tête collant (téléphone) : même esprit que header.hd du site */}
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2.5 border-b border-slate-200 bg-white/90 px-4 backdrop-blur md:hidden">
          <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-brand-700 font-extrabold text-white">{BRAND_INITIAL}</span>
          <span className="truncate text-lg font-extrabold tracking-tight">{BRAND}</span>
        </header>
        <main className="mx-auto w-full max-w-3xl px-4 pb-28 pt-5 md:px-8 md:pb-10"><Outlet /></main>
      </div>

      {/* Barre du bas : téléphone (pouce) */}
      <nav aria-label="Navigation principale" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {mainTabs.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `flex min-h-[64px] flex-col items-center justify-center gap-0.5 text-xs font-semibold ${isActive ? "text-brand-700" : "text-slate-600"}`}>
            <span className="relative"><Icon size={24} /><Dot n={badge(to)} /></span>{label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export default function Layout() {
  return <SummaryProvider><Shell /></SummaryProvider>;
}
