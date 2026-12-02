/** @type {import('tailwindcss').Config} */
// Identité visuelle = celle du site vitrine (apps/site/src/styles/global.css) :
// bleu #1F5BFF (survol #1648D6), marine #0B1736, fond #F4F7FE, bordures #E3E9F6, police Plus Jakarta Sans.
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // « brand » = couleur principale du site (--p). 700 = boutons (texte blanc dessus : contraste 5,3:1).
        brand: { 50: "#EAF0FF", 100: "#DCE6FF", 200: "#CFDCFF", 500: "#4D7DFF", 600: "#2F68FF", 700: "#1F5BFF", 800: "#1648D6", 900: "#0F3FCC" },
        navy: { DEFAULT: "#0B1736", 800: "#16337F" },
        // On recale les gris sur ceux du site (texte #0F172A, secondaire #64708A, traits #E3E9F6) : toutes les pages suivent.
        slate: { 50: "#F4F7FE", 100: "#EEF2FB", 200: "#E3E9F6", 300: "#CBD6EE", 400: "#8B96AD", 500: "#64708A", 600: "#4E5B78", 700: "#25304A", 800: "#162038", 900: "#0F172A" }
      },
      fontFamily: { sans: ["Plus Jakarta Sans Variable", "system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"] },
      boxShadow: { soft: "0 8px 28px rgba(31,91,255,.09)", card: "0 4px 16px rgba(31,91,255,.05)" }
    }
  },
  plugins: []
};
