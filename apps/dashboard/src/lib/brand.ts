/** Nom affiché dans le tableau de bord : à définir par client (variable de build VITE_BRAND_NAME), sinon « Mon assistant ». */
export const BRAND: string = ((import.meta.env.VITE_BRAND_NAME as string | undefined) ?? "").trim() || "Mon assistant";
export const BRAND_INITIAL: string = BRAND.charAt(0).toUpperCase();
